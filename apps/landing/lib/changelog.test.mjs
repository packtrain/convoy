import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { changelog, pageCount, pageEntries, pageNumbers } from './changelog.ts';

const entries = Array.from({ length: 25 }, (_, i) => ({ date: `d${i}` }));

test('entries split into pages of 10, newest first', () => {
  assert.equal(pageCount(entries), 3);
  assert.deepEqual(pageEntries(1, entries).map(e => e.date), entries.slice(0, 10).map(e => e.date));
  assert.deepEqual(pageEntries(3, entries).map(e => e.date), ['d20', 'd21', 'd22', 'd23', 'd24']);
  assert.equal(pageCount([]), 1, 'an empty changelog still has its first page');
});

test('page links show first, last and the neighbours, with gaps between', () => {
  assert.deepEqual(pageNumbers(1, 1), [1]);
  assert.deepEqual(pageNumbers(1, 22), [1, 2, 'gap', 22]);
  assert.deepEqual(pageNumbers(2, 22), [1, 2, 3, 'gap', 22]);
  assert.deepEqual(pageNumbers(11, 22), [1, 'gap', 10, 11, 12, 'gap', 22]);
  assert.deepEqual(pageNumbers(22, 22), [1, 'gap', 21, 22]);
  assert.deepEqual(pageNumbers(4, 6), [1, 2, 3, 4, 5, 6], 'a gap of one page shows the page instead');
});

test('entry dates are unique ISO days, newest first', () => {
  const dates = changelog.map(e => e.date);
  for (const date of dates) assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(new Set(dates).size, dates.length);
  assert.deepEqual(dates, [...dates].sort().reverse());
});

test('entry and feature screenshots are 2x PNGs or 1x GIFs under public/images/changelog with alt text', () => {
  // The headline shot is at least 800 CSS px wide. A feature's is a tight crop, so it can be narrower.
  const shots = changelog.flatMap(({ date, image, features = [] }) => [
    ...(image ? [{ date, image, min: 800 }] : []),
    ...features.map(feature => ({ date, image: feature.image, min: 240 })),
  ]);
  assert.equal(new Set(shots.map(s => s.image.src)).size, shots.length, 'each shot has its own file');
  for (const { date, image, min } of shots) {
    assert.match(image.src, new RegExp(`^/images/changelog/${date}-[a-z0-9]+(-[a-z0-9]+)*\\.(png|gif)$`), `${date}: name it <date>-<slug>.png or .gif`);
    const file = new URL(`../public${image.src}`, import.meta.url);
    assert.ok(existsSync(file), `${image.src} is missing`);
    const bytes = readFileSync(file);
    assert.ok(image.alt.trim(), `${date} needs alt text`);
    if (image.src.endsWith('.gif')) {
      const [width, height] = [bytes.readUInt16LE(6), bytes.readUInt16LE(8)]; // logical screen size
      assert.ok(width >= min && width <= 1440 && height <= 900, `${image.src} is ${width}x${height}: record at 1x, ${min} to 1440px wide`);
      continue;
    }
    const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]; // IHDR
    assert.ok(width >= min * 2 && width <= 2880 && height <= 1800, `${image.src} is ${width}x${height}: capture at 2x from a 1440px-wide viewport, at least ${min}px wide`);
    assert.ok(width % 2 === 0 && height % 2 === 0, `${image.src} is ${width}x${height}: a 2x capture has even sides`);
  }
});
