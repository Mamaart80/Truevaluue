// Generate production assets from the readable sources in site/.
// Usage: npm run build:assets
//
// The source files (site/app.js, site/style.css) stay readable; only the
// generated *.min.* variants are meant to be served in production.
/* global console, Buffer */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { minify } from 'terser';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const site = path.join(root, 'site');

/**
 * A deliberately conservative CSS minifier: it strips comments and collapses
 * runs of whitespace, but tracks quoted strings so content inside strings
 * (including urls and `content:` values) is never altered.
 */
function minifyCss(source) {
  let out = '';
  let quote = null;
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i];

    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < len) {
        out += source[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }

    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < len && /\s/.test(source[j])) j += 1;
      const prev = out.slice(-1);
      const next = source[j] ?? '';
      // Safe to drop whitespace next to block punctuation / list separators.
      const dropBefore = '{};,'.includes(prev);
      const dropAfter = '{};'.includes(next);
      if (!dropBefore && !dropAfter) out += ' ';
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out.trim() + '\n';
}

const jsSource = await readFile(path.join(site, 'app.js'), 'utf8');
const cssSource = await readFile(path.join(site, 'style.css'), 'utf8');

const result = await minify(jsSource, {
  // app.js is an ES module: terser needs this to parse import/export syntax
  // and to know that top-level names are not global names.
  module: true,
  compress: true,
  mangle: true,
  format: { comments: false },
});

if (result.error) throw result.error;
if (!result.code) throw new Error('terser returned no output for site/app.js');

await writeFile(path.join(site, 'app.min.js'), result.code + '\n', 'utf8');
await writeFile(path.join(site, 'style.min.css'), minifyCss(cssSource), 'utf8');

console.log(
  `site/app.js: ${Buffer.byteLength(jsSource)} -> ${Buffer.byteLength(result.code)} bytes\n` +
    `site/style.css: ${Buffer.byteLength(cssSource)} -> ${Buffer.byteLength(minifyCss(cssSource))} bytes`,
);
