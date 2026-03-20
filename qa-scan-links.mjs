import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = process.cwd();

const LOCAL_URL_PREFIXES_TO_IGNORE = [
  'http://',
  'https://',
  '//',
  'mailto:',
  'tel:',
  'data:',
  'javascript:',
];

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

function listHtmlFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listHtmlFiles(fullPath));
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) files.push(fullPath);
  }
  return files;
}

function normalizeLocalUrl(rawUrl) {
  if (!rawUrl) return null;

  const url = rawUrl.trim();
  if (!url) return null;

  if (url.startsWith('#')) return null;
  if (LOCAL_URL_PREFIXES_TO_IGNORE.some(prefix => url.toLowerCase().startsWith(prefix))) return null;

  const withoutHash = url.split('#')[0];
  const withoutQuery = withoutHash.split('?')[0];
  if (!withoutQuery) return null;

  return withoutQuery;
}

function resolveToFsPath(fromFile, urlPath) {
  const normalized = urlPath.startsWith('/') ? urlPath.slice(1) : urlPath;
  return path.resolve(path.dirname(fromFile), normalized);
}

function extractAttributeValues(html, attributeName) {
  const re = new RegExp(`\\s${attributeName}=(\"([^\"]*)\"|'([^']*)')`, 'gi');
  const values = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    values.push(m[2] ?? m[3] ?? '');
  }
  return values;
}

function hasLangAttribute(html) {
  const htmlTagMatch = html.match(/<html\\b[^>]*>/i);
  if (!htmlTagMatch) return false;
  return /\\slang=(\"[^\"]+\"|'[^']+')/i.test(htmlTagMatch[0]);
}

function checkBasicTagBalance(html) {
  // Very lightweight sanity check: ensure common wrappers exist and a basic tag stack doesn't underflow.
  // This is not a full HTML validator.
  const issues = [];

  for (const requiredClose of ['</head>', '</body>', '</html>']) {
    if (!html.toLowerCase().includes(requiredClose)) issues.push(`missing ${requiredClose}`);
  }

  const tagRe = /<\\/?([a-zA-Z][a-zA-Z0-9:-]*)\\b[^>]*>/g;
  const stack = [];
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    const raw = m[0];
    const name = m[1].toLowerCase();
    const isClosing = raw.startsWith('</');
    const isSelfClosing = raw.endsWith('/>') || VOID_ELEMENTS.has(name);

    if (isSelfClosing) continue;

    if (!isClosing) {
      stack.push(name);
      continue;
    }

    const last = stack.pop();
    if (last !== name) {
      issues.push(`tag mismatch: expected </${last ?? '(none)'}> but found </${name}>`);
      break;
    }
  }

  if (stack.length > 0) issues.push(`unclosed tag: <${stack[stack.length - 1]}>`);

  return issues;
}

function relPath(p) {
  return path.relative(ROOT_DIR, p) || '.';
}

const htmlFiles = listHtmlFiles(ROOT_DIR);
if (htmlFiles.length === 0) {
  console.error('No .html files found.');
  process.exit(1);
}

let hasIssues = false;

for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');

  const missingMeta = [];
  if (!hasLangAttribute(html)) missingMeta.push('html[lang]');
  if (!/<meta\\s+charset=/i.test(html)) missingMeta.push('meta[charset]');
  if (!/<meta\\s+name=(\"viewport\"|'viewport')/i.test(html)) missingMeta.push('meta[name=viewport]');
  if (!/<title>[^<]*<\\/title>/i.test(html)) missingMeta.push('<title>');

  const ids = extractAttributeValues(html, 'id');
  const idCounts = new Map();
  for (const id of ids) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  const duplicateIds = [...idCounts.entries()].filter(([, count]) => count > 1).map(([id]) => id);

  const hrefs = extractAttributeValues(html, 'href');
  const srcs = extractAttributeValues(html, 'src');

  const localUrls = [...hrefs, ...srcs]
    .map(normalizeLocalUrl)
    .filter(Boolean);

  const missingFiles = [];
  for (const urlPath of localUrls) {
    const fsPath = resolveToFsPath(file, urlPath);
    if (!fs.existsSync(fsPath)) missingFiles.push(urlPath);
  }

  const tagIssues = checkBasicTagBalance(html);

  if (missingMeta.length || duplicateIds.length || missingFiles.length || tagIssues.length) {
    hasIssues = true;
    console.log(`\\n[${relPath(file)}]`);
    if (missingMeta.length) console.log(`- missing: ${missingMeta.join(', ')}`);
    if (duplicateIds.length) console.log(`- duplicate id: ${duplicateIds.join(', ')}`);
    if (missingFiles.length) {
      console.log('- missing local paths:');
      for (const m of missingFiles) console.log(`  - ${m}`);
    }
    if (tagIssues.length) {
      console.log('- html sanity:');
      for (const issue of tagIssues) console.log(`  - ${issue}`);
    }
  }
}

if (hasIssues) {
  process.exitCode = 1;
} else {
  console.log('OK: no issues found');
}
