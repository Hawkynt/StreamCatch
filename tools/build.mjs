// Builds dist/chromium and dist/firefox from extension/, then the release artifacts (spec §10):
//   streamcatch-chromium-<v>.crx / .zip, streamcatch-firefox-<v>.xpi, streamcatch-companion-<v>.py
import { readFileSync, writeFileSync, rmSync, mkdirSync, readdirSync, statSync, copyFileSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { manifest } from './manifest.mjs';
import { createZip } from './zip.mjs';
import { packCrx3, parseCrx3 } from './crx3.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const out = resolve(root, arg('--out') || 'dist');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const [base, build] = version.split('+');
const extVersion = /^\d+$/.test(build ?? '') ? `${base.split('-')[0]}.${build}` : base.split('-')[0];

function files(dir) {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

const source = files(join(root, 'extension')).filter((f) => !f.endsWith('.svg'));
rmSync(out, { recursive: true, force: true });

const archives = {};
for (const target of ['chromium', 'firefox']) {
  const dir = join(out, target);
  const entries = [{ name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest(target, extVersion), null, 2)}\n`) }];
  for (const f of source) entries.push({ name: relative(join(root, 'extension'), f).replaceAll('\\', '/'), data: readFileSync(f) });
  for (const e of entries) { mkdirSync(dirname(join(dir, e.name)), { recursive: true }); writeFileSync(join(dir, e.name), e.data); }
  archives[target] = createZip(entries);
}

const pem = process.env.CRX_PRIVATE_KEY || (arg('--key') && readFileSync(arg('--key'), 'utf8'));
const key = pem ? crypto.createPrivateKey(pem) : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
if (!pem) console.warn('no CRX_PRIVATE_KEY/--key: signing with a throwaway key, the extension id changes every build');
const crx = packCrx3(archives.chromium, key);
const { id, verified } = parseCrx3(crx);
if (!verified) throw new Error('the packed CRX does not verify');

const name = (s) => join(out, `streamcatch-${s}`);
writeFileSync(name(`chromium-${extVersion}.crx`), crx);
writeFileSync(name(`chromium-${extVersion}.zip`), archives.chromium);
writeFileSync(name(`firefox-${extVersion}.xpi`), archives.firefox);
copyFileSync(join(root, 'companion', 'streamcatch.py'), name(`companion-${extVersion}.py`));
console.log(`built ${extVersion}: chromium id ${id}, firefox id ${manifest('firefox', extVersion).browser_specific_settings.gecko.id}`);
