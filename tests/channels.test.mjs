import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packItems, unpackItems, applyOps, sortedOps, channelName, artistKey, channelUrl } from '../js/channels.js';

const A = { title: '(2) Artist A - YouTube', url: 'https://www.youtube.com/@a', folder: 'Done' };
const B = { title: 'B\twith tab', url: 'https://www.youtube.com/channel/UCb', folder: 'Done/Final' };
const plain = (list) => list.map(({ title, url, folder }) => ({ title, url, folder }));

test('the private copy round-trips, and tabs in names cannot break it', () => {
  assert.deepEqual(unpackItems(packItems([A, B])), [A, { ...B, title: 'B with tab' }]);
  assert.deepEqual(unpackItems(undefined), []);
});

test('waiting changes show in order, and ones that no longer fit are ignored', () => {
  const ops = sortedOps({
    z: { do: 'del', url: A.url, from: 'Done/Final', at: 3 },
    a: { do: 'move', url: A.url, from: 'Done', to: 'Done/Final', at: 2 },
    m: { do: 'add', title: 'C', url: 'https://www.youtube.com/@c', to: 'Done', at: 1 },
    q: { do: 'move', url: 'https://www.youtube.com/@gone', from: 'Done', to: '', at: 4 },
  }).map(([, op]) => op);
  assert.deepEqual(plain(applyOps([A, B], ops)), [B, { title: 'C', url: 'https://www.youtube.com/@c', folder: 'Done' }]);
  assert.equal(applyOps([A], [{ do: 'add', title: 'again', url: A.url, to: 'done' }]).length, 1);
});

test('names: notification counts, Topic and Official', () => {
  assert.equal(channelName(A.title), 'Artist A');
  assert.equal(artistKey('(3) Amber Run - Topic - YouTube'), 'amberrun');
  assert.equal(artistKey('AmberRunVEVO'), 'amberrun');
  assert.equal(artistKey('ヨルシカ / n-buna Official'), 'ヨルシカnbuna');
});

test('channel links in any form', () => {
  assert.equal(channelUrl('@some.one'), 'https://www.youtube.com/@some.one');
  assert.equal(channelUrl('https://m.youtube.com/@x/videos?view=0'), 'https://www.youtube.com/@x');
  assert.equal(channelUrl('youtube.com/c/Name'), 'https://www.youtube.com/c/Name');
  assert.equal(channelUrl(`UC${'a'.repeat(22)}`), `https://www.youtube.com/channel/UC${'a'.repeat(22)}`);
  for (const bad of ['', 'hello', 'https://evil.com/@x', 'https://www.youtube.com/watch?v=abc', 'javascript:alert(1)']) assert.equal(channelUrl(bad), null);
});
