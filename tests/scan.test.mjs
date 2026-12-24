import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BATCH, plain, reason, songsOf } from '../scripts/dupes-scan.mjs';

const many = (n) => Array.from({ length: n }, (_, i) => ({ id: `s${i}` }));

test('scans after a major batch, weekly, and the first time; not otherwise', () => {
  const now = 1e12;
  const last = { at: now - 1000, ids: many(500).map((v) => v.id) };
  assert.equal(reason(null, many(5), now), 'first scan');
  assert.equal(reason(last, many(500 + BATCH - 1), now), null);
  assert.equal(reason(last, many(500 + BATCH), now), `${BATCH} new songs`);
  assert.equal(reason(last, many(300), now), null); // deleting songs is no reason
  assert.equal(reason({ ...last, at: now - 8 * 864e5 }, many(500), now), 'weekly');
});

test('compares the living library and the songs to review, each once', () => {
  const chunks = [{ a: { t: 'A', a: 'X', d: 1, s: 5 }, dead: { t: 'D', z: { at: 1 } } }, { gone: { t: 'G', del: 1 } }];
  const meta = { stage: { batch: { items: [{ id: 'w', t: 'W', a: 'Y', d: 2 }, { id: 'a', t: 'A' }, { id: 'gone', t: 'G' }] }, rep: { items: [{ id: 'w', t: 'W' }] } } };
  assert.deepEqual(songsOf(meta, chunks).map((v) => v.id), ['a', 'w']);
});

test('Firestore values', () => {
  assert.deepEqual(plain({ mapValue: { fields: { n: { integerValue: '7' }, l: { arrayValue: { values: [{ stringValue: 'x' }] } }, z: { nullValue: null }, e: { arrayValue: {} } } } }),
    { n: 7, l: ['x'], z: null, e: [] });
});
