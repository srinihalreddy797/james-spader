import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { parseToast, readNotifications, dateToFileTime, fileTimeToDate } from '../src/notifications.js';
import { makeSettings, inQuietHours } from '../src/settings.js';
import { makeAnnouncer } from '../src/announcer.js';
import { makeMessages, matchContact, announcementText } from '../src/messages.js';
import { makeReminders, parseWhen, TOAST_SCRIPT } from '../src/reminders.js';
import { makeBrief } from '../src/brief.js';
import { runTurn } from '../src/agent.js';
import { createApp } from '../src/server.js';
import { makeMemory } from '../src/memory.js';

const tmpDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'p34-'));
const scripted = replies => async () => replies.shift();

// A notification database with the same tables and columns Windows uses.
async function fakeWindowsDb(dir) {
  const file = path.join(dir, 'wpndatabase.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE NotificationHandler (RecordId INTEGER PRIMARY KEY, PrimaryId TEXT, HandlerType TEXT, WNSId TEXT, WNFEventName INT,
             SystemDataPropertySet BLOB, CreatedTime INT, ModifiedTime INT, ParentId INT, ContainerSid TEXT);
           CREATE TABLE Notification ("Order" INT, Id INTEGER PRIMARY KEY, HandlerId INT, ActivityId BLOB, Type TEXT, Payload BLOB, Tag TEXT,
             "Group" TEXT, ExpiryTime INT, ArrivalTime INT, DataVersion INT, PayloadType TEXT, BootId INT, ExpiresOnReboot INT);
           INSERT INTO NotificationHandler (RecordId, PrimaryId) VALUES (1, '5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App'), (2, 'MSEdge');`);
  db.close();
  let id = 1;
  return {
    file,
    add(handler, title, text, when = new Date(), type = 'toast') {
      const d = new DatabaseSync(file);
      const xml = `<toast><visual><binding template="ToastGeneric"><text>${title}</text><text>${text}</text><text placement="attribution">via WhatsApp</text></binding></visual></toast>`;
      d.prepare('INSERT INTO Notification (Id, HandlerId, Type, Payload, ArrivalTime) VALUES (?, ?, ?, ?, ?)')
        .run(id++, handler, type, Buffer.from(xml), dateToFileTime(when));
      d.close();
    },
  };
}

// ---------- Reading Windows notifications ----------

test('toast XML is parsed: entities decoded, attribution skipped, UTF-16 handled', () => {
  assert.deepEqual(parseToast('<toast><text>Rahul</text><text>I&apos;m late &amp; sorry &#128578;</text><text placement="attribution">x</text></toast>'),
    { title: 'Rahul', text: "I'm late & sorry 🙂" });
  assert.deepEqual(parseToast(null), { title: '', text: '' });
  const t = new Date('2026-12-10T10:00:00Z');
  assert.equal(fileTimeToDate(dateToFileTime(t)).toISOString(), t.toISOString());
});

test('only WhatsApp toasts are read from the Windows database', async () => {
  const dir = await tmpDir();
  const db = await fakeWindowsDb(dir);
  db.add(1, 'Rahul', 'On my way');
  db.add(2, 'Downloads', 'File saved');
  db.add(1, 'x', '<badge/>', new Date(), 'badge');
  db.add(1, 'Old', 'yesterday', new Date(Date.now() - 48 * 3600e3));
  const notes = await readNotifications({ dbPath: db.file });
  assert.deepEqual(notes.map(n => `${n.title}: ${n.text}`), ['Rahul: On my way']);
});

test('a missing database is an error the tools turn into a plain message', async () => {
  await assert.rejects(readNotifications({ dbPath: '/nonexistent/wpndatabase.db' }));
});

// ---------- Announcing messages ----------

test('contacts match people and senders inside groups, by whole word', () => {
  assert.deepEqual(matchContact({ title: 'Rahul Kumar', text: 'hi' }, ['rahul']), { contact: 'rahul', group: null });
  assert.deepEqual(matchContact({ title: 'Family', text: 'Amma: dinner at 8' }, ['Amma']), { contact: 'Amma', group: 'Family' });
  assert.equal(matchContact({ title: 'Rahulkumar', text: 'hi' }, ['Rahul']), null);
  assert.equal(matchContact({ title: 'Priya', text: 'hi' }, ['Rahul']), null);
  assert.equal(announcementText({ title: 'Family', text: 'Amma: dinner at 8' }, { contact: 'Amma', group: 'Family' }, true), 'Message from Amma in Family: dinner at 8');
  assert.equal(announcementText({ title: 'Rahul', text: 'secret' }, { contact: 'Rahul', group: null }, false), 'New WhatsApp message from Rahul.');
});

test('quiet hours work across midnight', () => {
  const at = (h, m = 0) => new Date(2026, 11, 10, h, m);
  const q = { from: '23:00', to: '07:00' };
  assert.equal(inQuietHours(q, at(23, 30)), true);
  assert.equal(inQuietHours(q, at(3)), true);
  assert.equal(inQuietHours(q, at(7)), false);
  assert.equal(inQuietHours(q, at(14)), false);
  assert.equal(inQuietHours(null, at(3)), false);
});

async function messageSetup() {
  const dir = await tmpDir();
  const db = await fakeWindowsDb(dir);
  const settings = makeSettings({ file: path.join(dir, 'settings.json') });
  await settings.update(s => { s.quietHours = null; });
  const announcer = makeAnnouncer();
  const messages = makeMessages({ settings, announcer, dbPath: db.file });
  return { dir, db, settings, announcer, messages };
}

test('new messages from chosen contacts are announced once; others and old ones are not', async () => {
  const { db, settings, messages } = await messageSetup();
  db.add(1, 'Rahul', 'sent before Ultron started', new Date(Date.now() - 60_000));
  await settings.update(s => { s.readAloud.contacts = ['Rahul', 'Amma']; });
  messages.start(60_000);
  messages.stop();
  db.add(1, 'Rahul', 'On my way');
  db.add(1, 'Priya', 'not on the list');
  db.add(1, 'Family', 'Amma: Dinner at 8');
  const first = await messages.poll();
  assert.deepEqual(first.map(a => a.text), ['Message from Rahul: On my way', 'Message from Amma in Family: Dinner at 8']);
  assert.deepEqual(await messages.poll(), [], 'nothing is announced twice');
  assert.match(await messages.promptBlock(), /reply to the group Family/);
});

test('paused and quiet hours stop announcements but still remember who wrote last', async () => {
  const { db, settings, messages } = await messageSetup();
  await settings.update(s => { s.readAloud.contacts = ['Rahul']; s.pausedUntil = 'forever'; });
  messages.start(60_000); messages.stop();
  db.add(1, 'Rahul', 'are you there?');
  assert.deepEqual(await messages.poll(), []);
  assert.equal(messages.last().from, 'Rahul');
  await settings.update(s => { s.pausedUntil = null; s.quietHours = { from: '00:00', to: '23:59' }; });
  db.add(1, 'Rahul', 'hello?');
  assert.deepEqual(await messages.poll(new Date(2026, 11, 10, 12, 0)), []);
});

test('message settings change only through approved tools with clear cards', async () => {
  const { settings, messages } = await messageSetup();
  const cards = [];
  await runTurn({ userText: 'read Rahul and Amma messages aloud', history: [], tools: messages.tools,
    approve: async req => { cards.push(req.description); return true; },
    askModel: scripted(['{"tool":"set_read_aloud","args":{"add":["Rahul","Amma"]}}', '{"tool":"pause_reading","args":{"minutes":30}}', '{"say":"Done."}']) });
  assert.equal(cards[0], 'Change message reading: read messages from Rahul, Amma aloud');
  assert.equal(cards[1], 'Stop reading messages aloud for 30 minutes');
  const s = await settings.load();
  assert.deepEqual(s.readAloud.contacts, ['Rahul', 'Amma']);
  assert.ok(new Date(s.pausedUntil) > new Date());

  await runTurn({ userText: 'no', history: [], tools: messages.tools, approve: async () => false,
    askModel: scripted(['{"tool":"set_read_aloud","args":{"everyone":true}}', '{"say":"ok"}']) });
  assert.equal((await settings.load()).readAloud.everyone, false, 'denied change is not saved');
});

test('"what did I miss?" reads recent messages, optionally from one person', async () => {
  const { db, messages } = await messageSetup();
  db.add(1, 'Rahul', 'Lunch?', new Date(Date.now() - 3600e3));
  db.add(1, 'Priya', 'Notes sent', new Date(Date.now() - 1800e3));
  const all = await messages.tools.recent_messages.run({ hours: 12 });
  assert.deepEqual(all.messages.map(m => m.chat), ['Rahul', 'Priya']);
  const rahul = await messages.tools.recent_messages.run({ hours: 12, from: 'Rahul' });
  assert.deepEqual(rahul.messages.map(m => m.text), ['Lunch?']);
  assert.match(messages.tools.recent_messages.describe({ from: 'Rahul' }), /last 12 hours from Rahul/);
});

test('without the Windows database, recent_messages explains instead of failing', async () => {
  const settings = makeSettings({ file: path.join(await tmpDir(), 's.json') });
  const m = makeMessages({ settings, announcer: makeAnnouncer(), dbPath: '/nonexistent.db' });
  const r = await m.tools.recent_messages.run({});
  assert.equal(r.ok, false);
  assert.match(r.error, /Can't read Windows notifications/);
});

// ---------- Reminders ----------

test('reminder times are understood the way people say them', () => {
  const now = new Date(2026, 11, 10, 22, 30);
  const h = at => { const d = parseWhen({ at }, now); return `${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
  assert.equal(h('23:15'), '10 23:15');
  assert.equal(h('6:30 pm'), '11 18:30', 'past times move to tomorrow');
  assert.equal(h('tomorrow 9am'), '11 9:00');
  assert.equal(h('12 am'), '11 0:00');
  assert.equal(parseWhen({ in_minutes: 10 }, now).getTime() - now.getTime(), 600_000);
  assert.throws(() => parseWhen({ at: '25:00' }, now), /not a real time/);
  assert.throws(() => parseWhen({ at: 'whenever' }, now), /Couldn't understand/);
  assert.throws(() => parseWhen({ in_minutes: 0 }, now), /between 1/);
});

test('the reminder notification script has a correct Windows app id and escapes the text', () => {
  assert.ok(TOAST_SCRIPT.includes(String.raw`'{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'`));
  assert.ok(TOAST_SCRIPT.includes('[System.Security.SecurityElement]::Escape($env:ULTRON_ARG_TEXT)'));
});

async function reminderSetup() {
  const dir = await tmpDir();
  const file = path.join(dir, 'reminders.json');
  const announcer = makeAnnouncer();
  const toasts = [];
  const reminders = makeReminders({ file, announcer, ps: async (s, env) => { toasts.push(env.ULTRON_ARG_TEXT); return { ok: true }; } });
  return { reminders, announcer, toasts, file };
}

test('a reminder is set after approval, then said and shown when due', async () => {
  const { reminders, toasts } = await reminderSetup();
  const cards = [];
  await runTurn({ userText: 'remind me in 10 minutes to stretch', history: [], tools: reminders.tools,
    approve: async req => { cards.push(req.description); return true; },
    askModel: scripted(['{"tool":"set_reminder","args":{"text":"stretch","in_minutes":10}}', '{"say":"Okay."}']) });
  assert.match(cards[0], /^Remind you at .+ (today|tomorrow): stretch$/);
  assert.deepEqual(await reminders.check(new Date()), [], 'not due yet');
  const fired = await reminders.check(new Date(Date.now() + 11 * 60e3));
  assert.deepEqual(fired.map(f => f.text), ['Reminder: stretch']);
  assert.deepEqual(toasts, ['stretch']);
  assert.deepEqual(await reminders.load(), [], 'a fired reminder is removed');
});

test('missed reminders are said at startup; very old ones are dropped quietly', async () => {
  const { reminders, file, toasts } = await reminderSetup();
  const now = new Date();
  await fs.writeFile(file, JSON.stringify([
    { id: 'a1', text: 'take medicine', due: new Date(now - 30 * 60e3).toISOString() },
    { id: 'b2', text: 'ancient', due: new Date(now - 30 * 3600e3).toISOString() },
    { id: 'c3', text: 'later', due: new Date(now.getTime() + 3600e3).toISOString() },
  ]));
  const fired = await reminders.check(now, { startup: true });
  assert.equal(fired.length, 1);
  assert.match(fired[0].text, /^Missed reminder from .+: take medicine$/);
  assert.deepEqual(toasts, ['take medicine']);
  assert.deepEqual((await reminders.load()).map(r => r.text), ['later']);
});

test('list and cancel reminders', async () => {
  const { reminders } = await reminderSetup();
  for (const [text, at] of [['call Mom', '23:59'], ['submit assignment', 'tomorrow 9am']]) {
    const a = { text, at };
    reminders.tools.set_reminder.check(a);
    await reminders.tools.set_reminder.run(a);
  }
  const listed = await reminders.tools.list_reminders.run({});
  assert.deepEqual(listed.reminders.map(r => r.text), ['call Mom', 'submit assignment']);
  const c = { text: 'assignment' };
  await reminders.tools.cancel_reminder.check(c);
  assert.match(reminders.tools.cancel_reminder.describe(c), /Cancel the reminder at .+: submit assignment/);
  await reminders.tools.cancel_reminder.run(c);
  assert.deepEqual((await reminders.load()).map(r => r.text), ['call Mom']);
  await assert.rejects(reminders.tools.cancel_reminder.check({ text: 'gym' }), /No reminder matches "gym". Upcoming: call Mom/);
});

// ---------- Morning brief ----------

const fakeWeather = async url => ({
  ok: true,
  json: async () => (url.includes('geocoding')
    ? { results: [{ name: 'Hyderabad', admin1: 'Telangana', latitude: 17.38, longitude: 78.46 }] }
    : { current: { temperature_2m: 21.6, weather_code: 1 },
        daily: { weather_code: [3], temperature_2m_min: [16.2], temperature_2m_max: [29.8], precipitation_probability_max: [10] } }),
});

test('the morning brief gathers date, reminders, messages and opt-in weather', async () => {
  const dir = await tmpDir();
  const db = await fakeWindowsDb(dir);
  db.add(1, 'Rahul', 'Good morning!', new Date(Date.now() - 2 * 3600e3));
  db.add(1, 'Random Group', 'spam', new Date(Date.now() - 3600e3));
  const settings = makeSettings({ file: path.join(dir, 'settings.json') });
  await settings.update(s => { s.readAloud.contacts = ['Rahul']; });
  const announcer = makeAnnouncer();
  const reminders = makeReminders({ file: path.join(dir, 'r.json'), announcer, ps: async () => ({}) });
  const brief = makeBrief({ settings, reminders, dbPath: db.file, fetchImpl: fakeWeather });

  let r = await brief.morning_brief.run({});
  assert.match(r.weather, /Weather is off/);
  assert.deepEqual(r.messages.fromChats, { Rahul: 1 });
  assert.equal(r.otherMessages, 1);

  const city = { city: 'Hyderabad' };
  brief.set_weather_city.check(city);
  assert.match(brief.set_weather_city.describe(city), /only the city name is sent/);
  await brief.set_weather_city.run(city);
  r = await brief.morning_brief.run({});
  assert.deepEqual(r.weather, { place: 'Hyderabad, Telangana', now: '22°C, mainly clear', today: 'overcast, 16 to 30°C', rainChance: '10%' });
  assert.match(r.messages, /No new WhatsApp messages/, 'the second brief only covers what came after the first');
});

test('an unknown weather city is refused and not saved', async () => {
  const dir = await tmpDir();
  const settings = makeSettings({ file: path.join(dir, 'settings.json') });
  const brief = makeBrief({ settings, reminders: { today: async () => [] }, dbPath: '/none',
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [] }) }) });
  const r = await brief.set_weather_city.run({ city: 'Atlantis' });
  assert.equal(r.ok, false);
  assert.equal((await settings.load()).weatherCity, null);
});

// ---------- Announcements feed through the real server ----------

test('the announcements feed starts at "now" and then returns new items in order', async () => {
  const dir = await tmpDir();
  const app = createApp({ askModel: async () => '{"say":"x"}', memory: makeMemory({ file: path.join(dir, 'm.json') }),
    routinesFile: path.join(dir, 'r.json'), settingsFile: path.join(dir, 's.json'), remindersFile: path.join(dir, 'rem.json'),
    notificationsDb: '/none', ps: async () => ({}) });
  app.announcer.add('reminder', 'old one');
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port;
  const get = p => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, res => {
    let d = ''; res.on('data', c => { d += c; }); res.on('end', () => resolve(JSON.parse(d)));
  }).on('error', reject));
  const start = await get('/api/announcements');
  assert.deepEqual(start.items, []);
  app.announcer.add('message', 'Message from Rahul: hi');
  const next = await get(`/api/announcements?from=${start.next}`);
  app.server.close();
  assert.deepEqual(next.items.map(i => i.text), ['Message from Rahul: hi']);
  for (const t of ['recent_messages', 'set_read_aloud', 'set_reminder', 'morning_brief', 'set_weather_city']) assert.ok(app.tools[t], t);
});
