// Run: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bucketKey, bucketName, parseBucketKey, withAutoFlairs, normFlairs, normTags, chunkOf, CHUNKS,
  matches, shuffle, shuffleUnheard, filtersToHash, hashToFilters, formatDuration, cutPairs, normCuts, flatCuts,
  makeSorts, unpackViews,
} from '../js/model.js';

const DAY = 86400000;

test('bucket keys combine stars, category and sorted flairs', () => {
  assert.equal(bucketKey({ s: 4, c: 'song', f: '' }), '4-song');
  assert.equal(bucketKey({ s: 3, c: 'song', f: 'SL' }), '3-song-LS');
  assert.deepEqual(parseBucketKey('3-relax-L'), { s: 3, c: 'relax', f: 'L' });
  assert.equal(bucketName('3-song-LS'), '3★ Song · Long · Secondary');
  assert.equal(bucketName('5-hololive'), '5★ Hololive');
  assert.equal(bucketName('4-acoustic'), '4★ Acoustic');
});

test('reviewed filter splits approved songs from the rest and survives a link', () => {
  const done = { c: 'song', s: 4, f: '', d: 200, r: 1 };
  const todo = { c: 'song', s: 4, f: '', d: 200 };
  const only = hashToFilters('#' + filtersToHash({ ...hashToFilters('').filters, reviewed: 'only' })).filters;
  const no = hashToFilters('#rev=no').filters;
  assert.equal(only.reviewed, 'only');
  assert.deepEqual([matches(done, only), matches(todo, only)], [true, false]);
  assert.deepEqual([matches(done, no), matches(todo, no)], [false, true]);
  assert.equal(hashToFilters('').filters.reviewed, 'any');
});

test('dead songs only show in the dead view, which survives a shared link', () => {
  const alive = { c: 'song', s: 4, f: '', d: 200, t: 'a' };
  const dead = { ...alive, z: { at: 1, why: 'deleted' } };
  const { filters } = hashToFilters('');
  assert.equal(matches(alive, filters), true);
  assert.equal(matches(dead, filters), false);
  const deadView = hashToFilters('#' + filtersToHash({ ...filters, dead: 'only' })).filters;
  assert.equal(deadView.dead, 'only');
  assert.equal(matches(dead, deadView), true);
  assert.equal(matches(alive, deadView), false);
});

test('sorting: both directions, songs without the value last', () => {
  const songs = [
    { id: 'a', t: 'Beta', a: 'Zed', s: 3, d: 100, x: 1 },
    { id: 'b', t: 'alpha', a: 'Yan', s: 5, d: 300, x: 3 },
    { id: 'c', t: 'Gamma', a: 'Yan', s: 3, d: 200, x: 2 },
    { id: 'd', t: 'Delta', a: 'Xi', s: 4, d: 50, x: 4 },
  ];
  const sorts = makeSorts({
    heard: { a: 50, c: 90 },
    views: new Map([['a', 0], ['b', 1000], ['c', 1000]]),
    random: new Map([['a', 0.3], ['b', 0.1], ['c', 0.4], ['d', 0.2]]),
  });
  const order = (mode) => songs.slice().sort(sorts[mode]).map((v) => v.id).join('');
  assert.deepEqual(Object.fromEntries(Object.keys(sorts).map((m) => [m, order(m)])), {
    added: 'dbca', 'added-old': 'acbd',
    heard: 'cadb', 'heard-old': 'acdb', // d and b were never heard
    views: 'bcad', 'views-low': 'abcd', // 0 views counts, d has no count
    stars: 'bdca', 'stars-low': 'cadb',
    title: 'badc', 'title-za': 'cdab',
    channel: 'dbca', 'channel-za': 'abcd',
    long: 'bcad', short: 'dacb', random: 'bdac',
  });
});

test('view counts unpack from one text per playlist, the higher count winning', () => {
  const views = unpackViews({ PL1: 'aaaaaaaaaaa:1200,bbbb-bb_bbb:0', PL2: 'aaaaaaaaaaa:900,ccccccccccc:5' });
  assert.deepEqual([...views], [['aaaaaaaaaaa', 1200], ['bbbb-bb_bbb', 0], ['ccccccccccc', 5]]);
  assert.equal(unpackViews(undefined).size, 0);
});

test('long flair is added past 15 minutes and never removed', () => {
  assert.equal(withAutoFlairs('', 900), '');
  assert.equal(withAutoFlairs('', 901), 'L');
  assert.equal(withAutoFlairs('S', 2000), 'LS');
  assert.equal(withAutoFlairs('L', 60), 'L');
  assert.equal(normFlairs('XSLS'), 'LS');
});

test('chunkOf is stable and in range', () => {
  for (const id of ['dQw4w9WgXcQ', '-abc_123XYZ', 'zzzzzzzzzzz']) {
    const c = chunkOf(id);
    assert.ok(c >= 0 && c < CHUNKS);
    assert.equal(chunkOf(id), c);
  }
});

test('filters', () => {
  const v = { t: 'Blue Bird', a: 'Ikimonogakari', d: 1000, c: 'song', s: 4, f: 'L' };
  const base = { cats: new Set(), stars: new Set(), long: 'any', secondary: 'any', minMin: null, maxMin: null, q: '' };
  assert.ok(matches(v, base));
  assert.ok(matches(v, { ...base, cats: new Set(['song', 'soft']) }));
  assert.ok(!matches(v, { ...base, cats: new Set(['soft']) }));
  assert.ok(!matches(v, { ...base, pop: 'only' }));
  assert.ok(matches({ ...v, g: ['pop'] }, { ...base, pop: 'only' }));
  assert.ok(!matches({ ...v, g: ['pop'] }, { ...base, pop: 'no' }));
  assert.ok(!matches(v, { ...base, stars: new Set([5]) }));
  assert.ok(!matches(v, { ...base, long: 'no' }));
  assert.ok(matches(v, { ...base, long: 'only' }));
  assert.ok(!matches(v, { ...base, secondary: 'only' }));
  assert.ok(matches(v, { ...base, q: 'bird ikimono' }));
  assert.ok(!matches(v, { ...base, q: 'red' }));
  assert.ok(!matches(v, { ...base, maxMin: 10 }));
});

test('normTags keeps known tags in order, once', () => {
  assert.deepEqual(normTags(['pop', 'nope', 'pop']), ['pop']);
  assert.deepEqual(normTags(undefined), []);
});

test('plain shuffle keeps every id', () => {
  const ids = Array.from({ length: 50 }, (_, i) => 'v' + i);
  assert.deepEqual(shuffle(ids).slice().sort(), ids.slice().sort());
});

test('shuffle unheard: cooling songs go last, oldest first', () => {
  const now = 100 * DAY;
  const heard = { a: now - 1 * DAY, b: now - 3 * DAY, c: now - 60 * DAY };
  const { order, fresh } = shuffleUnheard(['a', 'b', 'c', 'd'], heard, { now, cooldownDays: 7 });
  assert.equal(fresh, 2); // c (long cooled) and d (never heard)
  assert.deepEqual(new Set(order.slice(0, 2)), new Set(['c', 'd']));
  assert.deepEqual(order.slice(2), ['b', 'a']);
});

test('shuffle unheard: a batch heard together comes back spread out', () => {
  const now = 100 * DAY;
  const at = now - 8 * DAY; // just past a 7-day cool-down
  const ids = Array.from({ length: 200 }, (_, i) => 'song' + i);
  const heard = Object.fromEntries(ids.map((id) => [id, at]));
  const { fresh } = shuffleUnheard(ids, heard, { now, cooldownDays: 7 });
  // Per-song jitter stretches cool-downs to 7–10.5 days, so only part of
  // the batch is back after 8 days.
  assert.ok(fresh > 20 && fresh < 180, `fresh=${fresh}`);
});

test('shuffle unheard prefers never-heard songs over recently cooled ones', () => {
  const now = 1000 * DAY;
  const ids = [];
  const heard = {};
  for (let i = 0; i < 300; i++) ids.push('new' + i);
  for (let i = 0; i < 300; i++) { ids.push('old' + i); heard['old' + i] = now - 11 * DAY; }
  const { order } = shuffleUnheard(ids, heard, { now, cooldownDays: 7, rng: Math.random });
  const firstHundred = order.slice(0, 100);
  const newCount = firstHundred.filter((id) => id.startsWith('new')).length;
  assert.ok(newCount > 65, `newCount=${newCount}`);
});

test('share hash round-trips', () => {
  const flt = { cats: new Set(['song', 'vocaloid']), pop: 'only', stars: new Set([4, 5]), long: 'no', secondary: 'any', minMin: 2, maxMin: null, q: 'blue' };
  const back = hashToFilters('#' + filtersToHash(flt, { mode: 'unheard' }));
  assert.deepEqual([...back.filters.cats], ['song', 'vocaloid']);
  assert.equal(back.filters.pop, 'only');
  assert.deepEqual([...back.filters.stars], [4, 5]);
  assert.equal(back.filters.long, 'no');
  assert.equal(back.filters.minMin, 2);
  assert.equal(back.filters.maxMin, null);
  assert.equal(back.filters.q, 'blue');
  assert.equal(back.params.get('mode'), 'unheard');
});

test('formatDuration', () => {
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3725), '1:02:05');
});

test('songs deleted on the website never show, not even among the dead', () => {
  const { filters } = hashToFilters('');
  const gone = { c: 'song', s: 4, f: '', d: 200, del: 1 };
  assert.equal(matches(gone, filters), false);
  assert.equal(matches({ ...gone, z: { at: 1 } }, { ...filters, dead: 'only' }), false);
});

test('cut parts: stored flat, read back as pairs, junk ignored', () => {
  assert.deepEqual(cutPairs([0, 12, 60.5, 70]), [[0, 12], [60.5, 70]]);
  assert.deepEqual(cutPairs(undefined), []);
  assert.deepEqual(cutPairs([5, 'x', 7]), []);
  assert.deepEqual(flatCuts([[0, 12], [60.5, 70]]), [0, 12, 60.5, 70]);
});

test('cut parts: sorted, merged, snapped to the ends, slivers dropped', () => {
  // Dragged backwards, overlapping, out of order.
  assert.deepEqual(normCuts([[80, 60], [10, 20], [65, 90]], 200), [[10, 20], [60, 90]]);
  // Within a second of either end runs to it; clamped to the length.
  assert.deepEqual(normCuts([[0.6, 12.34], [199.2, 260]], 200), [[0, 12.3], [199.2, 200]]);
  assert.deepEqual(normCuts([[150, 199.5]], 200), [[150, 200]]);
  // Touching cuts become one; a click without a drag is no cut.
  assert.deepEqual(normCuts([[10, 20], [20, 30], [50, 50.2]], 200), [[10, 30]]);
  // Length unknown: no end snapping or clamping.
  assert.deepEqual(normCuts([[150, 999]]), [[150, 999]]);
});
