import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstVideo, watchUrl, searchUrl, makeYouTubeTools } from '../src/youtube.js';
import { browserFor, makeDesktopTools } from '../src/desktop.js';

test('YouTube links go to Chrome, other sites to the default browser', () => {
  assert.equal(browserFor('https://www.youtube.com/watch?v=BddP6PYo2gs'), 'chrome');
  assert.equal(browserFor('https://youtu.be/BddP6PYo2gs'), 'chrome');
  assert.equal(browserFor('https://music.youtube.com/'), 'chrome');
  assert.equal(browserFor('https://notyoutube.com/'), 'default');
  assert.equal(browserFor('https://www.google.com/search?q=youtube.com'), 'default');
});

test('open_url says Chrome on the card and passes the browser choice as data', async () => {
  const calls = [];
  const t = makeDesktopTools({ ps: async (s, env) => { calls.push(env); return { ok: true, stdout: 'opened in Chrome' }; } }).open_url;
  assert.match(t.describe({ url: 'https://www.youtube.com/' }), /^Open this website in Chrome/);
  assert.match(t.describe({ url: 'https://wikipedia.org/' }), /^Open this website in your browser/);
  await t.run({ url: 'https://www.youtube.com/' });
  assert.deepEqual(calls[0], { ULTRON_ARG_URL: 'https://www.youtube.com/', ULTRON_ARG_BROWSER: 'chrome' });
  assert.throws(() => t.check({ url: 'https://x.com/"--disable-web-security' }), /http\(s\) link/);
});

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
    ps: async (s, env) => { opened.push(env.ULTRON_ARG_URL); assert.equal(env.ULTRON_ARG_BROWSER, 'chrome'); return { ok: true, stdout: 'opened in Chrome' }; },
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

test('the generated PowerShell checks for spaces with \\s, not the letter s', async () => {
  const { OPEN_URL_SCRIPT } = await import('../src/desktop.js');
  assert.ok(OPEN_URL_SCRIPT.includes(`if ($url -match '[\\s"]')`), OPEN_URL_SCRIPT.split('\n')[2]);
  assert.ok(OPEN_URL_SCRIPT.includes('HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe'));
  assert.ok(OPEN_URL_SCRIPT.includes('${env:ProgramFiles(x86)}\\Google\\Chrome'));
  // The same check, run in JavaScript: normal links pass, links with spaces or quotes don't.
  const bad = u => /[\s"]/.test(u);
  assert.equal(bad('https://www.youtube.com/watch?v=BddP6PYo2gs&list=RDBddP6PYo2gs'), false);
  assert.equal(bad('https://x.com/a b'), true);
});
