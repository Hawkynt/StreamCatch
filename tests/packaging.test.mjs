// Packaging tests (spec §10): deterministic ZIP, CRX3 packing/verification, per-target manifests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createZip } from '../tools/zip.mjs';
import { packCrx3, parseCrx3, extensionId } from '../tools/crx3.mjs';
import { manifest } from '../tools/manifest.mjs';

test('ZIP writer is deterministic and produces valid PKZIP headers', () => {
  const entries = [
    { name: 'manifest.json', data: Buffer.from('{"manifest_version":3}') },
    { name: 'src/a.js', data: Buffer.from('export const x = 1;\n'.repeat(20)) },
  ];
  const z1 = createZip(entries);
  const z2 = createZip(entries);
  assert.deepEqual(z1, z2);
  assert.equal(z1.readUInt32LE(0), 0x04034b50);
});

test('extensionId maps 16-byte key hash onto a-p', () => {
  assert.equal(extensionId(Buffer.alloc(16, 0)), 'a'.repeat(32));
  assert.equal(extensionId(Buffer.from('0123456789abcdef0123456789abcdef', 'hex')), 'abcdefghijklmnopabcdefghijklmnop');
});

test('CRX3 packer signs and verifies archive against its derived extension id', () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const zip = createZip([{ name: 'manifest.json', data: Buffer.from('{}') }]);
  const crx = packCrx3(zip, privateKey);
  const parsed = parseCrx3(crx);
  assert.equal(parsed.verified, true);
  assert.deepEqual(parsed.archive, zip);
  const spki = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  assert.equal(parsed.id, extensionId(crypto.createHash('sha256').update(spki).digest().subarray(0, 16)));
});

test('manifest targets Chromium service worker and Firefox background scripts with gecko id', () => {
  const c = manifest('chromium', '0.1.0.5');
  const f = manifest('firefox', '0.1.0.5');
  for (const m of [c, f]) {
    assert.equal(m.manifest_version, 3);
    assert.equal(m.version, '0.1.0.5');
    assert.ok(m.permissions.includes('webRequest'));
    assert.ok(m.permissions.includes('nativeMessaging'));
    assert.ok(m.host_permissions.includes('<all_urls>'));
    assert.equal(m.action.default_popup, 'src/ui/popup.html');
  }
  assert.deepEqual(c.background, { service_worker: 'src/background/main.js', type: 'module' });
  assert.deepEqual(c.sandbox, { pages: ['src/ui/plugin-sandbox.html'] });
  assert.ok(c.content_security_policy?.sandbox?.includes("'unsafe-eval'"));
  assert.equal(c.browser_specific_settings, undefined);
  assert.deepEqual(f.background, { scripts: ['src/background/main.js'], type: 'module' });
  assert.equal(f.sandbox, undefined);
  assert.equal(f.browser_specific_settings.gecko.id, 'streamcatch@hawkynt.github.io');
});

test('manifest rejects invalid versions and unknown targets', () => {
  assert.throws(() => manifest('chromium', '1.0.0+5'), /version/);
  assert.throws(() => manifest('safari', '1.0.0'), /target/);
});
