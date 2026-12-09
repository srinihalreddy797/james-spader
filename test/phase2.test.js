import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeMediaTools, makeFileFinderTools, findFiles, parseQuery, scoreName } from '../src/pc.js';
import { makeRoutines } from '../src/routines.js';
import { runTurn } from '../src/agent.js';
import { createApp } from '../src/server.js';
import { makeMemory } from '../src/memory.js';

const tmpDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'p2-'));
const scripted = replies => async () => replies.shift();
const recorder = () => {
  const calls = [];
  return { calls, ps: async (script, env) => { calls.push({ script, env }); return { ok: true, stdout: 'done' }; } };
};

// ---------- Media and closing apps ----------

test('media actions map to the right keys and approval wording', async () => {
  const { calls, ps } = recorder();
  const t = makeMediaTools({ ps }).media;
  assert.equal(t.describe({ action: 'play_pause' }), 'Play or pause what is playing');
  await t.run({ action: 'next' });
  assert.equal(calls[0].env.ULTRON_ARG_KEY, String(0xB0));
  assert.equal(calls[0].env.ULTRON_ARG_TIMES, '1');
  await t.run({ action: 'volume_up', steps: 3 });
  assert.equal(calls[1].env.ULTRON_ARG_TIMES, '3');
  await t.run({ action: 'set_volume', level: 30 });
  assert.equal(calls[2].env.ULTRON_ARG_LEVEL, '30');
  assert.equal(t.describe({ action: 'set_volume', level: 30 }), 'Set the volume to 30%');
});

test('natural words like "pause" are understood', async () => {
  const { calls, ps } = recorder();
  const t = makeMediaTools({ ps }).media;
  for (const [said, key] of [['toggle', 0xB3], ['skip', 0xB0], ['back', 0xB1], ['unmute', 0xAD]]) {
    const args = { action: said };
    t.check(args);
    await t.run(args);
    assert.equal(calls.at(-1).env.ULTRON_ARG_KEY, String(key), said);
  }
  const vol = { action: 'volume', level: '30%' };
  t.check(vol);
  assert.equal(t.describe(vol), 'Set the volume to 30%');
});

const sessionPs = (reply) => {
  const calls = [];
  return { calls, ps: async (script, env) => { calls.push(env); return { ok: true, stdout: 'Add-Type noise\n' + JSON.stringify(reply) }; } };
};

test('pause and play use Windows media controls, separately', async () => {
  const yt = { app: 'Chrome', status: 'Paused', title: 'Kesariya - Brahmastra', artist: 'Arijit Singh' };
  const { calls, ps } = sessionPs({ done: 'paused 1', sessions: [yt], current: yt });
  const t = makeMediaTools({ ps }).media;
  for (const [said, action] of [['pause', 'pause'], ['stop', 'pause'], ['resume', 'play'], ['Play', 'play']]) {
    const args = { action: said };
    t.check(args);
    assert.equal(args.action, action, said);
  }
  assert.equal(t.describe({ action: 'pause' }), 'Pause what is playing');
  const r = await t.run({ action: 'pause' });
  assert.equal(calls[0].ULTRON_ARG_ACTION, 'pause');
  assert.deepEqual(r, { ok: true, result: 'paused 1', nowPlaying: 'Kesariya - Brahmastra (Chrome)' });
});

test('play with nothing open says so instead of pretending', async () => {
  const { ps } = sessionPs({ done: 'nothing', sessions: [] });
  const r = await makeMediaTools({ ps }).media.run({ action: 'play' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Nothing is open to play/);
});

test('now_playing lists players with clean app names', async () => {
  const { ps } = sessionPs({ done: 'nothing', sessions: [
    { app: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify', status: 'Playing', title: 'Tum Hi Ho', artist: 'Arijit Singh' },
    { app: 'MSEdge', status: 'Paused', title: 'Lecture 5', artist: '' }] });
  const r = await makeMediaTools({ ps }).now_playing.run({});
  assert.deepEqual(r.players.map(p => `${p.app}:${p.status}:${p.title}`), ['Spotify:Playing:Tum Hi Ho', 'Edge:Paused:Lecture 5']);
});

test('a broken media-controls answer is reported, not guessed', async () => {
  const r = await makeMediaTools({ ps: async () => ({ ok: false, stdout: '', stderr: 'boom' }) }).now_playing.run({});
  assert.equal(r.ok, false);
  assert.match(r.error, /did not answer/);
});

test('bad media arguments are rejected before approval', () => {
  const t = makeMediaTools({ ps: async () => ({}) }).media;
  assert.throws(() => t.check({ action: 'explode' }), /one of/);
  assert.throws(() => t.check({ action: 'set_volume', level: 150 }), /0 to 100/);
  assert.throws(() => t.check({ action: 'volume_up', steps: 99 }), /1 to 25/);
  assert.doesNotThrow(() => t.check({ action: 'mute' }));
});

test('close_app passes the name as data and reports when nothing is open', async () => {
  const calls = [];
  const t = makeMediaTools({ ps: async (s, env) => { calls.push({ s, env }); return { ok: true, stdout: 'NOT_RUNNING' }; } }).close_app;
  const r = await t.run({ name: 'x"; Stop-Computer; "' });
  assert.equal(calls[0].env.ULTRON_ARG_NAME, 'x"; Stop-Computer; "');
  assert.ok(!calls[0].s.includes('Stop-Computer'));
  assert.equal(r.ok, false);
  assert.match(r.error, /No open window/);
});

// ---------- Finding and opening files ----------

async function fakeHome() {
  const home = await tmpDir();
  const dl = path.join(home, 'Downloads');
  await fs.mkdir(path.join(dl, 'project 2'), { recursive: true });
  await fs.mkdir(path.join(dl, 'node_modules'), { recursive: true });
  for (const f of ['AI_Smart_Study_Planner.pdf', 'AI_Smart_Study_Planner1.pdf', 'Emergency_Route_Planner_Documentation.pdf',
    'Week-5.pdf', 'CC UNIT-4.docx', 'setup.exe', 'project 2/notes.txt', 'node_modules/ai_study_planner.pdf']) {
    await fs.writeFile(path.join(dl, f), 'x');
  }
  return { home, roots: [path.join(home, 'Desktop'), dl] };
}

test('queries understand type words and ignore filler words', () => {
  assert.deepEqual(parseQuery('open the AI study planner PDF'), { terms: ['ai', 'study', 'planner'], exts: ['.pdf'] });
  assert.equal(scoreName('AI_Smart_Study_Planner.pdf', parseQuery('ai study planner pdf')), 1);
  assert.equal(scoreName('AI_Smart_Study_Planner.docx', parseQuery('ai study planner pdf')), 0);
  assert.equal(scoreName('CC UNIT-4.docx', parseQuery('unit 4 word')), 1);
});

test('find_files finds the study planner and skips junk folders', async () => {
  const { roots } = await fakeHome();
  const r = await findFiles('the AI study planner PDF', { roots });
  const names = r.results.map(x => x.name);
  assert.deepEqual(names.sort(), ['AI_Smart_Study_Planner.pdf', 'AI_Smart_Study_Planner1.pdf']);
  assert.ok(!r.results.some(x => x.path.includes('node_modules')));
});

test('open_file refuses programs, files outside your folders, and missing files', async () => {
  const { home, roots } = await fakeHome();
  const t = makeFileFinderTools({ ps: async () => ({ ok: true }), roots }).open_file;
  await assert.rejects(t.check({ path: path.join(home, 'Downloads', 'setup.exe') }), /program or script/);
  await assert.rejects(t.check({ path: path.join(home, 'secret.pdf') }), /only opens files inside/);
  await assert.rejects(t.check({ path: path.join(home, 'Downloads', 'nope.pdf') }), /does not exist/);
  await assert.rejects(t.check({ path: 'Week-5.pdf' }), /exact "path"/);
  await t.check({ path: path.join(home, 'Downloads', 'Week-5.pdf') });
});

test('"open the AI study planner PDF" works end to end with two approvals', async () => {
  const { home, roots } = await fakeHome();
  const { calls, ps } = recorder();
  const tools = makeFileFinderTools({ ps, roots });
  const target = path.join(home, 'Downloads', 'AI_Smart_Study_Planner.pdf');
  const cards = [];
  const replies = [
    '{"tool":"find_files","args":{"query":"ai study planner pdf"}}',
    JSON.stringify({ tool: 'open_file', args: { path: target } }),
    '{"say":"Opened AI_Smart_Study_Planner.pdf."}',
  ];
  const r = await runTurn({ userText: 'open the AI study planner PDF', history: [], tools,
    askModel: scripted(replies), approve: async req => { cards.push(req.description); return true; } });
  assert.equal(cards.length, 2);
  assert.match(cards[1], /AI_Smart_Study_Planner\.pdf/);
  assert.equal(calls[0].env.ULTRON_ARG_PATH, target);
  assert.equal(r.answer, 'Opened AI_Smart_Study_Planner.pdf.');
});

// ---------- Routines ----------

async function appWithRoutines() {
  const dir = await tmpDir();
  const { calls, ps } = recorder();
  const extraTools = { ...makeMediaTools({ ps }) };
  const { tools, routines } = createApp({
    askModel: async () => '{"say":"x"}',
    memory: makeMemory({ file: path.join(dir, 'memory.json') }),
    routinesFile: path.join(dir, 'routines.json'),
    searchRoots: [dir],
    extraTools,
  });
  return { tools, routines, calls, dir };
}

test('a routine is saved after showing its steps, then runs every step on one approval', async () => {
  const { tools, routines, calls } = await appWithRoutines();
  const steps = [{ tool: 'media', args: { action: 'play_pause' } }, { tool: 'media', args: { action: 'set_volume', level: 20 } }];
  const cards = [];
  const approve = async req => { cards.push(req.description); return true; };

  await runTurn({ userText: 'make study mode', history: [], tools, approve,
    askModel: scripted([JSON.stringify({ tool: 'save_routine', args: { name: 'study mode', steps } }), '{"say":"Saved."}']) });
  assert.match(cards[0], /Save the routine "study mode"[\s\S]*1\. Play or pause[\s\S]*2\. Set the volume to 20%/);
  assert.deepEqual(Object.keys(await routines.load()), ['study mode']);

  await runTurn({ userText: 'study mode', history: [], tools, approve,
    askModel: scripted(['{"tool":"run_routine","args":{"name":"Study Mode"}}', '{"say":"Done."}']) });
  assert.equal(cards.length, 2, 'one approval for the whole routine');
  assert.match(cards[1], /2 steps, approved together/);
  assert.deepEqual(calls.map(c => c.env.ULTRON_ARG_KEY || c.env.ULTRON_ARG_LEVEL), [String(0xB3), '20']);
});

test('risky steps cannot go into a routine', async () => {
  const { tools } = await appWithRoutines();
  for (const tool of ['whatsapp_send', 'run_powershell', 'run_routine', 'type_text']) {
    await assert.rejects(
      tools.save_routine.check({ name: 'bad', steps: [{ tool, args: {} }] }),
      /can't be part of a routine/,
    );
  }
  await assert.rejects(tools.save_routine.check({ name: 'bad', steps: [{ tool: 'media', args: { action: 'nope' } }] }), /Step 1 \(media\)/);
  await assert.rejects(tools.save_routine.check({ name: 'bad', steps: [{ tool: 'teleport', args: {} }] }), /unknown tool/);
});

test('a denied routine runs nothing', async () => {
  const { tools, calls } = await appWithRoutines();
  await tools.save_routine.check({ name: 'quiet', steps: [{ tool: 'media', args: { action: 'mute' } }] });
  await tools.save_routine.run({ name: 'quiet', steps: [{ tool: 'media', args: { action: 'mute' } }] });
  await runTurn({ userText: 'quiet', history: [], tools, approve: async () => false,
    askModel: scripted(['{"tool":"run_routine","args":{"name":"quiet"}}', '{"say":"ok"}']) });
  assert.equal(calls.length, 0);
});

test('an unknown routine lists the saved ones before any approval', async () => {
  const { tools } = await appWithRoutines();
  await assert.rejects(tools.run_routine.check({ name: 'gaming' }), /No routines saved yet/);
});
