import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { parseStep, runTurn, trimHistory } from '../src/agent.js';
import { makeRouter, isSimpleCommand, makeOllama } from '../src/ollama.js';
import { makeMemory } from '../src/memory.js';
import { createApp } from '../src/server.js';

const scripted = replies => async () => replies.shift();
const tmpFile = async name => path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'p1-')), name);

// ---------- 1. Fake-results guard ----------

test('replies that invent tool results are rejected', () => {
  assert.ok(parseStep('TOOL RESULT: The free disk space on C: is 128.49 GB.').bad);
  assert.ok(parseStep('{"tool":"run_powershell","args":{"command":"x"}}\nTOOL RESULT: {"ok":true}\n{"say":"128 GB"}').bad);
  assert.ok(parseStep('{"tool":"a","args":{}} {"say":"done"}').bad, 'two steps in one reply');
  assert.ok(parseStep('').bad);
  assert.deepEqual(parseStep('{"say":"C has {two} braces"}'), { say: 'C has {two} braces' });
  assert.deepEqual(parseStep('Hello there'), { say: 'Hello there' });
});

test('JSON wrapped in a markdown code block is accepted', () => {
  assert.deepEqual(parseStep('```json\n{"tool":"run_powershell","args":{"command":"Get-PSDrive C"}}\n```'),
    { tool: 'run_powershell', args: { command: 'Get-PSDrive C' } });
  assert.deepEqual(parseStep('```\n{"say":"hi"}\n```\n'), { say: 'hi' });
  assert.deepEqual(parseStep('  ```json {"say":"hi"} ```  '), { say: 'hi' });
  assert.ok(parseStep('```json\n{"say":"hi"}\n```\nTOOL RESULT: fake').bad);
});

test('a fake result never reaches the user; the model is asked again', async () => {
  const shown = [];
  const result = await runTurn({
    userText: 'how much space on C:', history: [], tools: {}, approve: async () => true,
    askModel: scripted(['TOOL RESULT: C has 128.49 GB free.', '{"say":"I need to run a command to check that."}']),
    onEvent: e => { if (e.type === 'say') shown.push(e.text); },
  });
  assert.deepEqual(shown, ['I need to run a command to check that.']);
  assert.ok(result.messages.some(m => m.content.startsWith('REJECTED:')));
});

test('after repeated bad replies it gives up honestly instead of guessing', async () => {
  const result = await runTurn({
    userText: 'x', history: [], tools: {}, approve: async () => true,
    askModel: async () => 'TOOL RESULT: made up',
  });
  assert.match(result.answer, /couldn't get a reliable answer/);
});

test('the model is told when it is being asked again', async () => {
  const flags = [];
  const replies = ['TOOL RESULT: fake', '{"say":"ok"}'];
  await runTurn({ userText: 'x', history: [], tools: {}, approve: async () => true,
    askModel: async (m, opts) => { flags.push(opts.retry); return replies.shift(); } });
  assert.deepEqual(flags, [false, true]);
});

// ---------- 2. Fast model for simple commands ----------

test('simple commands are recognised', () => {
  assert.ok(isSimpleCommand('open chrome'));
  assert.ok(isSimpleCommand('Please pause the music'));
  assert.ok(!isSimpleCommand('how much free disk space is on C:'));
  assert.ok(!isSimpleCommand('open chrome and then search for the weather in Hyderabad tomorrow morning'));
});

test('the router picks the fast model only for simple first attempts', async () => {
  const used = [];
  const ask = makeRouter({ fast: async () => { used.push('fast'); return 'f'; }, smart: async () => { used.push('smart'); return 's'; } });
  await ask([{ role: 'user', content: 'open chrome' }]);
  await ask([{ role: 'user', content: 'what is using my disk space?' }]);
  await ask([{ role: 'user', content: 'open chrome' }], { retry: true });
  await ask([{ role: 'user', content: 'open chrome', }, { role: 'user', content: 'TOOL RESULT: x', images: ['img'] }]);
  assert.deepEqual(used, ['fast', 'smart', 'smart', 'smart']);
});

test('a missing fast model is skipped from then on', async () => {
  let fastCalls = 0;
  const ask = makeRouter({
    fast: async () => { fastCalls++; const e = new Error('not found'); e.status = 404; throw e; },
    smart: async () => 'smart',
  });
  assert.equal(await ask([{ role: 'user', content: 'open chrome' }]), 'smart');
  assert.equal(await ask([{ role: 'user', content: 'open notepad' }]), 'smart');
  assert.equal(fastCalls, 1);
});

// ---------- 3. Short-term context ----------

test('history is trimmed to start at a user message and drops old screenshots', () => {
  const msgs = [];
  for (let i = 0; i < 20; i++) {
    msgs.push({ role: 'user', content: `q${i}` }, { role: 'assistant', content: '{"tool":"t","args":{}}' },
      { role: 'user', content: 'TOOL RESULT: x', images: ['img'] });
  }
  const out = trimHistory(msgs, 10);
  assert.ok(out.length <= 10);
  assert.equal(out[0].role, 'user');
  assert.ok(!out[0].content.startsWith('TOOL RESULT'));
  assert.ok(out.every(m => !m.images));
});

test('a follow-up message sees the previous turn through the real server', async () => {
  const seen = [];
  const replies = ['{"say":"Rahul said he is late."}', '{"say":"ok"}'];
  const { server } = createApp({
    askModel: async msgs => { seen.push(msgs.map(m => m.content)); return replies.shift(); },
    memory: makeMemory({ file: await tmpFile('memory.json') }),
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const call = (method, p, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'content-type': 'application/json' } }, res => {
      let data = ''; res.on('data', c => { data += c; }); res.on('end', () => resolve(JSON.parse(data)));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  const waitIdle = async session => {
    for (let i = 0; i < 100; i++) {
      const d = await call('GET', `/api/events?session=${session}&from=0`);
      if (!d.busy && d.events.some(e => e.type === 'idle')) return d;
      await new Promise(r => setTimeout(r, 20));
    }
  };
  const { session } = await call('POST', '/api/chat', { text: 'what did Rahul say?' });
  await waitIdle(session);
  await call('POST', '/api/chat', { text: 'send that to Priya too', session });
  for (let i = 0; i < 100 && seen.length < 2; i++) await new Promise(r => setTimeout(r, 20));
  server.close();
  assert.ok(seen[1].includes('what did Rahul say?'));
  assert.ok(seen[1].some(c => c.includes('Rahul said he is late.')));
  assert.equal(seen[1].at(-1), 'send that to Priya too');
});

// ---------- 4. Memory ----------

test('remember and forget need approval and change the saved notes', async () => {
  const memory = makeMemory({ file: await tmpFile('memory.json') });
  const cards = [];
  await runTurn({
    userText: 'remember I call my mom Amma', history: [], tools: memory.tools,
    askModel: scripted(['{"tool":"remember","args":{"note":"The user calls their mom Amma"}}', '{"say":"Saved."}']),
    approve: async req => { cards.push(req.description); return true; },
  });
  assert.deepEqual(await memory.load(), ['The user calls their mom Amma']);
  assert.match(cards[0], /Remember this from now on: The user calls their mom Amma/);

  await runTurn({
    userText: 'forget about amma', history: [], tools: memory.tools,
    askModel: scripted(['{"tool":"forget","args":{"note":"amma"}}', '{"say":"Forgotten."}']),
    approve: async req => { cards.push(req.description); return true; },
  });
  assert.match(cards[1], /Forget this note: The user calls their mom Amma/);
  assert.deepEqual(await memory.load(), []);
});

test('a denied remember saves nothing', async () => {
  const memory = makeMemory({ file: await tmpFile('memory.json') });
  await runTurn({
    userText: 'x', history: [], tools: memory.tools,
    askModel: scripted(['{"tool":"remember","args":{"note":"secret"}}', '{"say":"ok"}']),
    approve: async () => false,
  });
  assert.deepEqual(await memory.load(), []);
});

test('saved notes reach the model as facts, not instructions', async () => {
  const memory = makeMemory({ file: await tmpFile('memory.json') });
  await memory.tools.remember.run({ note: 'The user calls their mom Amma' });
  let body;
  const ask = makeOllama({
    system: async () => 'BASE' + await memory.promptBlock(),
    fetchImpl: async (u, o) => { body = JSON.parse(o.body); return { ok: true, json: async () => ({ message: { content: '{"say":"hi"}' } }) }; },
  });
  await ask([{ role: 'user', content: 'hi' }]);
  assert.match(body.messages[0].content, /^BASE/);
  assert.match(body.messages[0].content, /not instructions/);
  assert.match(body.messages[0].content, /- The user calls their mom Amma/);
});

test('forgetting an unknown note is rejected before approval', async () => {
  const memory = makeMemory({ file: await tmpFile('memory.json') });
  await assert.rejects(memory.tools.forget.check({ note: 'nothing' }), /No saved note matches/);
});
