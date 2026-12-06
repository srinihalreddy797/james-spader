import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStep, runTurn } from '../src/agent.js';
import { makeOllama, assertLocalHost } from '../src/ollama.js';
import { makeFileTools } from '../src/tools.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// A fake model that returns scripted replies in order.
const script = replies => {
  let i = 0;
  return async () => replies[i++];
};

test('parseStep reads say, tool and plain text', () => {
  assert.deepEqual(parseStep('{"say":"hi"}'), { say: 'hi' });
  assert.deepEqual(parseStep('{"tool":"read_file","args":{"path":"a.txt"}}'), { tool: 'read_file', args: { path: 'a.txt' } });
  assert.deepEqual(parseStep('just words'), { say: 'just words' });
});

test('a tool runs only after the user allows it', async () => {
  let ran = false;
  const tools = { t: { describe: () => 'do t', run: async () => { ran = true; return { ok: true }; } } };
  const asked = [];
  const result = await runTurn({
    userText: 'go',
    history: [],
    askModel: script(['{"tool":"t","args":{}}', '{"say":"done"}']),
    tools,
    approve: async req => { asked.push(req.description); return true; },
  });
  assert.equal(ran, true);
  assert.deepEqual(asked, ['do t']);
  assert.equal(result.answer, 'done');
});

test('a denied tool never runs and the model is told', async () => {
  let ran = false;
  const tools = { t: { describe: () => 'do t', run: async () => { ran = true; } } };
  const result = await runTurn({
    userText: 'go',
    history: [],
    askModel: script(['{"tool":"t","args":{}}', '{"say":"ok, not doing it"}']),
    tools,
    approve: async () => false,
  });
  assert.equal(ran, false);
  assert.ok(result.messages.some(m => m.content.includes('The user denied this action.')));
});

test('no approval callback means deny by default', async () => {
  let ran = false;
  const tools = { t: { describe: () => 'x', run: async () => { ran = true; } } };
  await runTurn({
    userText: 'go', history: [],
    askModel: script(['{"tool":"t","args":{}}', '{"say":"x"}']),
    tools,
    approve: undefined,
  }).catch(() => {});
  assert.equal(ran, false);
});

test('the loop stops after the step limit', async () => {
  const result = await runTurn({
    userText: 'loop', history: [],
    askModel: async () => '{"tool":"missing","args":{}}',
    tools: {},
    approve: async () => true,
  });
  assert.match(result.answer, /too many steps/);
});

test('file reads cannot leave the allowed folder', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ultron-'));
  await fs.writeFile(path.join(root, 'ok.txt'), 'hello');
  const tools = makeFileTools({ root });
  assert.equal((await tools.read_file.run({ path: 'ok.txt' })).text, 'hello');
  await assert.rejects(tools.read_file.run({ path: '../../etc/passwd' }), /outside the allowed folder/);
  await assert.rejects(tools.read_file.run({ path: path.resolve('/') }), /outside the allowed folder/);
});

test('list_folder lists entries and stays inside the allowed folder', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ultron-'));
  await fs.writeFile(path.join(root, 'a.txt'), 'x');
  await fs.mkdir(path.join(root, 'sub'));
  const tools = makeFileTools({ root });
  const result = await tools.list_folder.run({ path: '.' });
  assert.deepEqual(result.items.sort(), ['a.txt', 'sub/']);
  await assert.rejects(tools.list_folder.run({ path: '..' }), /outside the allowed folder/);
});

test('a tool call with a missing argument never asks for approval', async () => {
  const { makePowerShellTool } = await import('../src/tools.js');
  const tools = makePowerShellTool({ runner: async () => ({ ok: true, stdout: 'x', stderr: '' }) });
  let asked = false;
  const result = await runTurn({
    userText: 'go', history: [],
    askModel: script(['{"tool":"run_powershell","args":{}}', '{"say":"need a command"}']),
    tools,
    approve: async () => { asked = true; return true; },
  });
  assert.equal(asked, false);
  assert.equal(result.answer, 'need a command');
});

test('an empty PowerShell result says there is no output', async () => {
  const { makePowerShellTool } = await import('../src/tools.js');
  const tool = makePowerShellTool({ runner: async () => ({ ok: true, exitCode: 0, stdout: '', stderr: '' }) });
  const result = await tool.run_powershell.run({ command: 'x' });
  assert.match(result.note, /printed nothing/);
});

test('the model client refuses non-local hosts', () => {
  assert.throws(() => assertLocalHost('http://example.com:11434'), /Refusing non-local/);
  assert.equal(assertLocalHost('http://127.0.0.1:11434'), 'http://127.0.0.1:11434');
});

test('the model client sends the system prompt and returns the reply', async () => {
  let body;
  const ask = makeOllama({
    model: 'm',
    fetchImpl: async (url, opts) => {
      body = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ message: { content: '{"say":"hi"}' } }) };
    },
  });
  const reply = await ask([{ role: 'user', content: 'hey' }]);
  assert.equal(reply, '{"say":"hi"}');
  assert.equal(body.stream, false);
  assert.equal(body.messages[0].role, 'system');
});
