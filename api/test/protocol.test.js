// The browser and server must agree byte-for-byte on what gets signed (Docs/SYSTEM_DESIGN.md §4.1).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as clientEncoding from '../../client/src/lib/whispr/encoding.js';
import {
  exportSpki, generatePrekey, generateSigningKeyPair, pairingCode, safetyNumber, signPrekeyBundle, signStatement,
} from '../../client/src/lib/whispr/keys.js';
import { assertPrekey, canonical, prekeyStatement, verifyStatement } from '../src/protocol.js';

const vectors = JSON.parse(await readFile(new URL('./vectors/canonical.json', import.meta.url), 'utf8'));

test('client and server canonical encoders match the shared vectors', () => {
  for (const vector of vectors) {
    for (const encode of [canonical, clientEncoding.canonical]) {
      if (vector.error) assert.throws(() => encode(vector.input), { code: vector.error });
      else assert.equal(encode(vector.input), vector.canonical);
    }
  }
});

test('server verifies client signatures and rejects any modified field', async () => {
  const { privateKey, publicKey } = await generateSigningKeyPair();
  const spki = await exportSpki(publicKey);
  const prekey = await generatePrekey(1);
  const bundle = await signPrekeyBundle(privateKey, { account: crypto.randomUUID(), device: crypto.randomUUID(),
    prekeyId: 1, prekey: prekey.prekey, revision: 1, expiresAt: 2_000_000_000 });
  const { signature, ...fields } = bundle;
  await assertPrekey(fields.prekey);
  assert.equal(await verifyStatement(spki, prekeyStatement(fields), signature), true);
  for (const [key, value] of [['revision', 2], ['prekeyId', 9], ['expiresAt', 2_000_000_001],
    ['device', crypto.randomUUID()]]) {
    assert.equal(await verifyStatement(spki, prekeyStatement({ ...fields, [key]: value }), signature), false, key);
  }
  const other = await generateSigningKeyPair();
  assert.equal(await verifyStatement(await exportSpki(other.publicKey), prekeyStatement(fields), signature), false);
  const sig = await signStatement(privateKey, { t: 'x', a: 1 });
  assert.equal(await verifyStatement(spki, { a: 1, t: 'x' }, sig), true, 'key order is irrelevant');
});

test('safety numbers are symmetric and change with either identity key', async () => {
  const keys = await Promise.all([1, 2, 3].map(async () => exportSpki((await generateSigningKeyPair()).publicKey)));
  const a = { accountId: '00000000-0000-4000-8000-000000000001', identityKey: keys[0] };
  const b = { accountId: '00000000-0000-4000-8000-000000000002', identityKey: keys[1] };
  const ab = await safetyNumber(a, b);
  assert.match(ab, /^(\d{5} ){11}\d{5}$/);
  assert.equal(ab, await safetyNumber(b, a));
  assert.notEqual(ab, await safetyNumber(a, { ...b, identityKey: keys[2] }));
  assert.match(await pairingCode(keys[0]), /^\d{4} \d{4} \d{4} \d{4}$/);
});

test('padding hides length within 256-byte buckets and round-trips', () => {
  for (const length of [0, 1, 254, 255, 256, 1000]) {
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    const padded = clientEncoding.pad(bytes);
    assert.equal(padded.length % 256, 0);
    assert.deepEqual(clientEncoding.unpad(padded), bytes);
  }
  assert.throws(() => clientEncoding.unpad(new Uint8Array(256)), { code: 'bad_padding' });
});
