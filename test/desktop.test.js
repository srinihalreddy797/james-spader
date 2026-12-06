import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeSendKeys, comboToSendKeys, makeDesktopTools } from '../src/desktop.js';
import { runTurn } from '../src/agent.js';
import { onlyLatestImage } from '../src/ollama.js';

test('typed text is escaped so SendKeys types it literally', () => {
  assert.equal(escapeSendKeys('a+b (c) 100%'), 'a{+}b {(}c{)} 100{%}');
  assert.equal(escapeSendKeys('line1\nline2'), 'line1{ENTER}line2');
});

test('key combos map to SendKeys syntax', () => {
  assert.equal(comboToSendKeys('ctrl+s'), '^s');
  assert.equal(comboToSendKeys('Alt+F4'), '%{F4}');
  assert.equal(comboToSendKeys('ctrl+shift+t'), '^+t');
  assert.equal(comboToSendKeys('enter'), '{ENTER}');
  assert.throws(() => comboToSendKeys('win+r'), /Unknown modifier/);
  assert.throws(() => comboToSendKeys('ctrl+nope'), /Unknown key/);
});

test('user values go to PowerShell as environment variables, never in the script', async () => {
  const calls = [];
  const tools = makeDesktopTools({ ps: async (script, env) => { calls.push({ script, env }); return { ok: true, stdout: '' }; } });
  const evil = 'x"; Remove-Item C:\\ -Recurse; "';
  await tools.open_app.run({ name: evil });
  assert.equal(calls[0].env.ULTRON_ARG_NAME, evil);
  assert.ok(!calls[0].script.includes('Remove-Item'));
});

test('bad desktop arguments are rejected before approval', () => {
  const t = makeDesktopTools({ ps: async () => ({ ok: true }) });
  assert.throws(() => t.open_url.check({ url: 'file:///C:/Windows' }), /http/);
  assert.throws(() => t.click.check({ x: 1.5, y: 2 }), /whole-number/);
  assert.throws(() => t.open_app.check({}), /open_app needs/);
  assert.doesNotThrow(() => t.open_url.check({ url: 'https://youtube.com' }));
});

test('a screenshot reaches the model as an image, not text', async () => {
  const tools = { screenshot: { describe: () => 'shot', run: async () => ({ ok: true, info: '1920x1080 scaled 0.667', image: 'QUJD' }) } };
  const seen = [];
  const replies = ['{"tool":"screenshot","args":{}}', '{"say":"I see a desktop"}'];
  const events = [];
  await runTurn({
    userText: 'look', history: [], tools, approve: async () => true, onEvent: e => events.push(e),
    askModel: async msgs => { seen.push([...msgs]); return replies.shift(); },
  });
  const last = seen[1].at(-1);
  assert.deepEqual(last.images, ['QUJD']);
  assert.ok(!last.content.includes('QUJD'));
  assert.equal(events.find(e => e.type === 'result').result.screenshot, true);
});

test('only the newest screenshot is sent to the model', () => {
  const out = onlyLatestImage([{ role: 'user', content: 'a', images: ['1'] }, { role: 'user', content: 'b', images: ['2'] }]);
  assert.equal(out[0].images, undefined);
  assert.deepEqual(out[1].images, ['2']);
});
