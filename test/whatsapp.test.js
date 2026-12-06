import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeNumber, whatsappLink, makeWhatsAppTools } from '../src/whatsapp.js';
import { runTurn } from '../src/agent.js';

const tmpContacts = async data => {
  const f = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'wa-')), 'contacts.json');
  if (data) await fs.writeFile(f, JSON.stringify(data));
  return f;
};

test('phone numbers are normalized and validated', () => {
  assert.equal(normalizeNumber('+91 98123-45678'), '919812345678');
  assert.equal(normalizeNumber('Rahul'), null);
  assert.equal(normalizeNumber('123'), null);
});

test('the link encodes the message text', () => {
  assert.equal(whatsappLink('919812345678', "I'm late & sorry"), 'whatsapp://send?phone=919812345678&text=I\'m%20late%20%26%20sorry');
});

test('the approval card shows the resolved name, number and exact text', async () => {
  const contactsFile = await tmpContacts({ Rahul: '+919812345678' });
  const calls = [];
  const tools = makeWhatsAppTools({ contactsFile, ps: async (s, env) => { calls.push(env); return { ok: true, stdout: 'opened' }; } });
  const cards = [];
  await runTurn({
    userText: 'msg rahul', history: [], tools,
    askModel: (r => async () => r.shift())(['{"tool":"whatsapp_message","args":{"to":"rahul","text":"hi"}}', '{"say":"ready"}']),
    approve: async req => { cards.push(req.description); return true; },
  });
  assert.match(cards[0], /Rahul \(\+919812345678\)/);
  assert.match(cards[0], /NOT be sent/);
  assert.match(cards[0], /hi$/);
  assert.equal(calls[0].ULTRON_ARG_LINK, 'whatsapp://send?phone=919812345678&text=hi');
});

test('an unknown contact is rejected before any approval card', async () => {
  const contactsFile = await tmpContacts({ Rahul: '+919812345678' });
  const tools = makeWhatsAppTools({ contactsFile, ps: async () => ({ ok: true, stdout: '' }) });
  await assert.rejects(tools.whatsapp_message.check({ to: 'Priya', text: 'hi' }), /No contact named "Priya". Known contacts: Rahul/);
});

test('send refuses when WhatsApp is not the window in front', async () => {
  const tools = makeWhatsAppTools({ contactsFile: await tmpContacts(), ps: async () => ({ ok: true, stdout: 'NOT_WHATSAPP:chrome' }) });
  const r = await tools.whatsapp_send.run({});
  assert.equal(r.ok, false);
  assert.match(r.error, /Nothing was sent.*chrome/);
});

test('save_contact stores the number with its country code', async () => {
  const contactsFile = await tmpContacts();
  const tools = makeWhatsAppTools({ contactsFile, ps: async () => ({ ok: true }) });
  assert.throws(() => tools.save_contact.check({ name: 'Mom', number: '98123' }), /country code/);
  await tools.save_contact.run({ name: 'Mom', number: '+91 98123 45678' });
  assert.deepEqual(JSON.parse(await fs.readFile(contactsFile, 'utf8')), { Mom: '+919812345678' });
});

test('WhatsApp search passes name and text as data and returns a screenshot', async () => {
  const calls = [];
  const tools = makeWhatsAppTools({
    contactsFile: await tmpContacts(),
    ps: async (script, env) => { calls.push({ script, env }); await fs.writeFile(env.ULTRON_ARG_OUT, 'jpg'); return { ok: true, stdout: 'typed' }; },
  });
  const args = { name: 'Rahul"; Remove-Item C:\\', text: 'hi' };
  assert.match(tools.whatsapp_open_chat.describe(args), /NOT be sent yet.*wrong one:\nhi$/s);
  const r = await tools.whatsapp_open_chat.run(args);
  assert.equal(calls[0].env.ULTRON_ARG_NAME, args.name);
  assert.ok(!calls[0].script.includes('Remove-Item'));
  assert.equal(r.image, Buffer.from('jpg').toString('base64'));
  assert.match(r.note, /NOT sent/);
});

test('WhatsApp search stops if another window takes focus', async () => {
  const tools = makeWhatsAppTools({ contactsFile: await tmpContacts(), ps: async () => ({ ok: true, stdout: 'NOT_WHATSAPP:another window came to the front' }) });
  const r = await tools.whatsapp_open_chat.run({ name: 'Rahul', text: 'hi' });
  assert.equal(r.ok, false);
  assert.match(r.error, /Stopped before sending anything/);
});

test('the send card names the chat the assistant read', () => {
  const tools = makeWhatsAppTools({ contactsFile: '/nonexistent', ps: async () => ({}) });
  assert.match(tools.whatsapp_send.describe({ chat: 'Rahul Kumar' }), /read as "Rahul Kumar". Check that this is the right person/);
  assert.match(tools.whatsapp_send.describe({}), /chat that is open now/);
});
