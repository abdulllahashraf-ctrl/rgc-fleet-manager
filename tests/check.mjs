// Fast checks: every script parses, and the inline app scripts parse.
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const dir = mkdtempSync(path.join(tmpdir(), 'chk-'));
let n = 0;
for (const f of ['app/index.html', 'app/m/index.html']) {
  const html = readFileSync(f, 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  scripts.forEach((s, i) => { const p = path.join(dir, `${path.basename(path.dirname(f))}-${i}.js`); writeFileSync(p, s); execFileSync(process.execPath, ['--check', p]); n++; });
  if (/sb_secret_|service_role/.test(html)) throw new Error(`${f} contains a secret key`);
}
for (const f of [...readdirSync('scripts').map(x => 'scripts/' + x), 'app/m/sw.js', 'app/repair-sync.js']) { execFileSync(process.execPath, ['--check', f]); n++; }
JSON.parse(readFileSync('app/m/manifest.webmanifest', 'utf8'));
console.log(`Syntax checks passed (${n} files).`);
