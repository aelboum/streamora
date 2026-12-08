// EliteStream Lite for weak Android boxes (owner 2026-12-08): flat stylesheet (scripts/lib/lite-css.mjs),
// small TMDB posters (src/content/lite-images.ts) and its own update channel (scripts/update.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liteCss } from '../../scripts/lib/lite-css.mjs';
import { LITE, smallImage } from '../../src/content/lite-images.ts';
import { APPS } from '../../scripts/update.mjs';
import { parseRelease } from '../../src/services/update-check.ts';
import { RELEASE } from '../../relay/src/release.js';

test('lite stylesheet: blurred shadows go, sharp rings (focus) stay', () => {
  assert.equal(liteCss('a{box-shadow:0 0 0 4px #4FA8FF, 0 14px 30px rgba(0, 0, 0, 0.45)}'), 'a{box-shadow: 0 0 0 4px #4FA8FF}');
  assert.equal(liteCss('a{box-shadow: 0 30px 60px rgba(0, 0, 0, 0.55)}'), 'a{box-shadow: none}');
  assert.equal(liteCss('a{-webkit-box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.1)}'), 'a{-webkit-box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.1)}');
  assert.equal(liteCss('a{text-shadow: 0 2px 6px rgba(0,0,0,.6) !important}'), 'a{text-shadow: none !important}');
  assert.equal(liteCss('a{box-shadow: none}'), 'a{box-shadow: none}');
});

test('lite stylesheet: a gradient becomes its middle colour; images stay', () => {
  assert.equal(liteCss('a{background: linear-gradient(90deg, #2E9BFF, #D94BF2)}'), 'a{background: #2E9BFF}');
  assert.equal(liteCss('a{background: linear-gradient(0deg, rgba(4, 6, 12, 0.95) 0%, rgba(4, 6, 12, 0.7) 55%, rgba(4, 6, 12, 0) 100%)}'),
    'a{background: rgba(4, 6, 12, 0.7)}');
  // Several layers: the last (the base) decides.
  assert.equal(liteCss('a{background: radial-gradient(120% 90% at 85% 0%, #2A2A5C 0%, rgba(42, 42, 92, 0) 55%), linear-gradient(150deg, #1E2A48 0%, #0B1020 100%)}'),
    'a{background: #1E2A48}');
  assert.equal(liteCss('a{background: url("x.png") center / cover, linear-gradient(#000, #111)}'), 'a{background: url("x.png") center / cover}');
  assert.equal(liteCss('a{background-image: linear-gradient(#000, #222)}'), 'a{background-image: none; background-color: #000}');
  assert.equal(liteCss('a{background: #123}'), 'a{background: #123}');
});

test('lite posters: TMDB originals and large sizes become small; other addresses unchanged', () => {
  assert.equal(LITE, false, 'tests and the normal builds are not Lite');
  assert.equal(smallImage('https://image.tmdb.org/t/p/original/abc.jpg', 342), 'https://image.tmdb.org/t/p/w342/abc.jpg');
  assert.equal(smallImage('http://image.tmdb.org/t/p/w1280/abc.jpg', 342), 'http://image.tmdb.org/t/p/w342/abc.jpg');
  assert.equal(smallImage('https://image.tmdb.org/t/p/w185/abc.jpg', 342), 'https://image.tmdb.org/t/p/w185/abc.jpg', 'already small');
  assert.equal(smallImage('http://panel.example.test/images/abc.jpg', 342), 'http://panel.example.test/images/abc.jpg');
  assert.equal(smallImage('', 342), '');
});

test('lite update channel: signed as its own app; nothing offered until it is published', () => {
  assert.ok(APPS.indexOf('lite') >= 0);
  assert.equal(parseRelease(RELEASE, 'lite', 'en'), null);
});
