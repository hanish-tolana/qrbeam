// Writes the list of files the app keeps offline (sw.js) from what the pages really load, with a version that
// changes whenever any of those files change. Nobody has to remember to update it.
//   node scripts/offline.mjs            write it
//   node scripts/offline.mjs --check    only check (used by the quality check); exit code 1 when out of date
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function refs(file, text) {
  const out = [];
  const add = (re) => { for (const m of text.matchAll(re)) out.push(m[1]); };
  if (file.endsWith('.html')) add(/\b(?:src|href|poster)\s*=\s*"([^"]+)"/g);
  else if (file.endsWith('.css')) add(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g);
  else if (/\.m?js$/.test(file)) {
    add(/\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g);
    add(/\bimport\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g);
    add(/new\s+Worker\(\s*(?:new\s+URL\(\s*)?['"]([^'"]+)['"]/g);
    add(/importScripts\(\s*['"]([^'"]+)['"]/g);
  } else if (file.endsWith('.webmanifest')) for (const i of JSON.parse(text).icons || []) out.push(i.src);
  return out.filter((r) => !/^([a-z][a-z0-9+.-]*:|\/\/|#|%23)/i.test(r)).map((r) => r.split(/[#?]/)[0]).filter(Boolean);
}

/** Every file the pages in `web` load, relative to that folder. */
export function loadedFiles(web) {
  const seen = new Set();
  const queue = fs.readdirSync(path.join(ROOT, web)).filter((f) => f.endsWith('.html'));
  while (queue.length) {
    const rel = queue.pop();
    const full = path.join(ROOT, web, rel);
    if (seen.has(rel) || rel.startsWith('..') || !fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    if (/\.(mp4|webm|gif)$/.test(rel) || rel === 'sw.js') continue; // large media is fetched on demand
    seen.add(rel);
    if (!/\.(html|css|m?js|webmanifest)$/.test(rel)) continue;
    // A worker's importScripts() paths are relative to the worker, which sits at the top of the folder.
    for (const r of refs(rel, fs.readFileSync(full, 'utf8'))) queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), r)));
  }
  return [...seen].sort();
}

let bad = 0;
for (const web of ['app', 'site'].filter((d) => fs.existsSync(path.join(ROOT, d, 'sw.js')))) {
  const file = path.join(ROOT, web, 'sw.js');
  const old = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const files = loadedFiles(web);
  const at = old.indexOf('// ---- end of the generated part');
  const body = old.slice(at);
  const hash = createHash('sha256');
  for (const f of files) {
    const buf = fs.readFileSync(path.join(ROOT, web, f));
    // Line endings differ between computers; the published text does not.
    hash.update(f).update(buf.includes(0) ? buf : buf.toString('utf8').replace(/\r\n/g, '\n'));
  }
  hash.update(body);
  const version = `${pkg.name}-v${pkg.version}-${hash.digest('hex').slice(0, 8)}`;
  const next = `// Offline support: keeps a copy of the app so it opens without internet.
// Written by scripts/offline.mjs from the files the pages load. Run it after changing the app.
const VERSION = '${version}';
const SHELL = [
  './',
${files.map((f) => `  '${f}',`).join('\n')}
];
${body}`;
  if (at < 0) {
    console.error(`${web}/sw.js: the marker line is missing`);
    bad += 1;
  } else if (next !== old) {
    if (CHECK) {
      console.error(`${web}/sw.js is out of date. Run: node scripts/offline.mjs`);
      bad += 1;
    } else {
      fs.writeFileSync(file, next);
      console.log(`${web}/sw.js: ${files.length} files, ${version}`);
    }
  }
}
process.exitCode = bad ? 1 : 0;
