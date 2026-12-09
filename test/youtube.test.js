import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstVideo, watchUrl, searchUrl, makeYouTubeTools } from '../src/youtube.js';

// A trimmed-down YouTube results page: an ad first, then real videos.
const PAGE = 'var ytInitialData = {"contents":[{"adSlotRenderer":{"videoId":"AAAAAAAAAAA"}},'
  + '{"videoRenderer":{"videoId":"BddP6PYo2gs","thumbnail":{},"title":{"runs":[{"text":"Kesariya \\u2013 Arijit Singh \\"Official\\""}]}}},'
  + '{"videoRenderer":{"videoId":"Umqb9KENgmk","title":{"runs":[{"text":"Tum Hi Ho"}]}}}]};';

test('the first real video and its title are found, skipping ads', () => {
  assert.deepEqual(firstVideo(PAGE), { id: 'BddP6PYo2gs', title: 'Kesariya – Arijit Singh "Official"' });
  assert.equal(firstVideo('<html>no results</html>'), null);
});

test('links are built safely', () => {
  assert.equal(searchUrl('arijit & co'), 'https://www.youtube.com/results?search_query=arijit%20%26%20co');
  assert.equal(watchUrl('BddP6PYo2gs'), 'https://www.youtube.com/watch?v=BddP6PYo2gs&list=RDBddP6PYo2gs');
  assert.equal(watchUrl('BddP6PYo2gs', false), 'https://www.youtube.com/watch?v=BddP6PYo2gs');
});

test('play_youtube opens the top video as a mix and reports its title', async () => {
  const opened = [];
  const t = makeYouTubeTools({
    ps: async (s, env) => { opened.push(env.ULTRON_ARG_URL); return { ok: true, stdout: 'opened' }; },
    fetchImpl: async url => { assert.match(url, /search_query=arijit%20singh%20songs/); return { ok: true, text: async () => PAGE }; },
  }).play_youtube;
  assert.match(t.describe({ query: 'arijit singh songs' }), /play the top video, then similar songs/);
  const r = await t.run({ query: 'arijit singh songs' });
  assert.deepEqual(opened, ['https://www.youtube.com/watch?v=BddP6PYo2gs&list=RDBddP6PYo2gs']);
  assert.match(r.playing, /Kesariya/);
});

test('if YouTube cannot be read, the search page opens instead', async () => {
  const opened = [];
  const r = await makeYouTubeTools({
    ps: async (s, env) => { opened.push(env.ULTRON_ARG_URL); return { ok: true, stdout: 'opened' }; },
    fetchImpl: async () => { throw new Error('offline'); },
  }).play_youtube.run({ query: 'lofi' });
  assert.deepEqual(opened, ['https://www.youtube.com/results?search_query=lofi']);
  assert.match(r.note, /search page is open/);
});
