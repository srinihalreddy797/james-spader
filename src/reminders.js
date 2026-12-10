// Phase 4: reminders and timers, kept in reminders.json on this PC (git-ignored).
// When one is due, Ultron says it (through the announcements feed) and shows a Windows
// notification. Reminders that came due while Ultron was off are said when it starts again,
// if they are less than a day old.
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { runPs } from './desktop.js';

// Shows a Windows notification. The text arrives in an environment variable and is escaped for XML.
const TOAST = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$t = [System.Security.SecurityElement]::Escape($env:ULTRON_ARG_TEXT)
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>Ultron reminder</text><text>$t</text></binding></visual><audio src='ms-winsoundevent:Notification.Reminder'/></toast>")
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
"shown"`;
export const TOAST_SCRIPT = TOAST;

// When is "at"? Accepts "18:30", "6:30 pm", "6 pm", "tomorrow 9am", "2026-12-11 09:00".
// A time of day already past today means tomorrow.
export function parseWhen({ at, in_minutes }, now = new Date()) {
  if (in_minutes !== undefined) {
    const m = Number(in_minutes);
    if (!(m > 0 && m <= 7 * 24 * 60)) throw new Error('"in_minutes" must be between 1 and 10080 (one week)');
    return new Date(now.getTime() + Math.round(m * 60e3));
  }
  const s = String(at || '').trim().toLowerCase();
  if (!s) throw new Error('set_reminder needs "at" (like "18:30" or "tomorrow 9am") or "in_minutes"');

  const full = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}):(\d{2})$/.exec(s);
  if (full) {
    const d = new Date(+full[1], +full[2] - 1, +full[3], +full[4], +full[5]);
    if (d <= now) throw new Error('That time has already passed');
    return d;
  }
  const tomorrow = /^tomorrow\b/.test(s);
  const rest = s.replace(/^(tomorrow|today)\s*(at\s*)?/, '').replace(/^at\s*/, '');
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(rest);
  if (!m) throw new Error(`Couldn't understand the time "${at}". Use "18:30", "6:30 pm", "tomorrow 9am" or "YYYY-MM-DD HH:MM"`);
  let hour = +m[1];
  const minute = m[2] ? +m[2] : 0;
  if (m[3] === 'pm' && hour < 12) hour += 12;
  if (m[3] === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) throw new Error(`"${at}" is not a real time`);
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
  if (tomorrow || d <= now) d.setDate(d.getDate() + 1);
  return d;
}

export function describeWhen(date, now = new Date()) {
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = new Date(date); day.setHours(0, 0, 0, 0);
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const diff = Math.round((day - today) / 86400e3);
  if (diff === 0) return `${time} today`;
  if (diff === 1) return `${time} tomorrow`;
  return `${time} on ${date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}`;
}

export function makeReminders({ file, announcer, ps = runPs, log = () => {} }) {
  async function load() {
    try {
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      return Array.isArray(data) ? data.filter(r => r && r.id && r.due && r.text) : [];
    } catch {
      return [];
    }
  }
  const save = list => fs.writeFile(file, JSON.stringify(list, null, 2));

  // Says every reminder that is due and removes it. Old ones (over a day late) are dropped quietly.
  async function check(now = new Date(), { startup = false } = {}) {
    const list = await load();
    const due = list.filter(r => new Date(r.due) <= now);
    if (!due.length) return [];
    await save(list.filter(r => new Date(r.due) > now));
    const fired = [];
    for (const r of due) {
      const lateMs = now - new Date(r.due);
      if (lateMs > 24 * 3600e3) continue;
      const missed = startup && lateMs > 2 * 60e3;
      const text = missed ? `Missed reminder from ${describeWhen(new Date(r.due), now)}: ${r.text}` : `Reminder: ${r.text}`;
      fired.push(announcer.add('reminder', text));
      ps(TOAST, { ULTRON_ARG_TEXT: r.text }).catch(err => log(`[reminders] toast failed: ${err.message}`));
    }
    return fired;
  }

  let timer = null;
  function start(intervalMs = 10_000) {
    check(new Date(), { startup: true }).catch(err => log(`[reminders] ${err.message}`));
    timer = setInterval(() => check().catch(err => log(`[reminders] ${err.message}`)), intervalMs);
  }
  function stop() { clearInterval(timer); }

  const pending = new Map();
  const tools = {
    set_reminder: {
      check(a) {
        if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > 200) throw new Error('set_reminder needs "text" (what to remind about, up to 200 characters)');
        pending.set(a, parseWhen(a));
      },
      describe: a => `Remind you at ${describeWhen(pending.get(a))}: ${a.text.trim()}`,
      async run(a) {
        const due = pending.get(a) || parseWhen(a);
        pending.delete(a);
        const list = await load();
        if (list.length >= 100) return { ok: false, error: 'There are already 100 reminders. Cancel some first.' };
        const r = { id: randomUUID().slice(0, 8), text: a.text.trim(), due: due.toISOString(), created: new Date().toISOString() };
        list.push(r);
        list.sort((x, y) => x.due.localeCompare(y.due));
        await save(list);
        return { ok: true, reminder: r.text, when: describeWhen(due) };
      },
    },
    list_reminders: {
      describe: () => 'List your upcoming reminders',
      async run() {
        const list = await load();
        return { ok: true, reminders: list.length ? list.map(r => ({ when: describeWhen(new Date(r.due)), text: r.text })) : 'No reminders set.' };
      },
    },
    cancel_reminder: {
      async check(a) {
        const words = String(a.text || '').trim().toLowerCase();
        if (!words) throw new Error('cancel_reminder needs "text": words from the reminder');
        const list = await load();
        const r = list.find(x => x.text.toLowerCase() === words) || list.find(x => x.text.toLowerCase().includes(words));
        if (!r) throw new Error(`No reminder matches "${a.text}". Upcoming: ${list.map(x => x.text).join(' | ') || 'none'}`);
        pending.set(a, r);
      },
      describe: a => `Cancel the reminder at ${describeWhen(new Date(pending.get(a).due))}: ${pending.get(a).text}`,
      async run(a) {
        const target = pending.get(a);
        pending.delete(a);
        await save((await load()).filter(r => r.id !== target.id));
        return { ok: true, cancelled: target.text };
      },
    },
  };

  async function today(now = new Date()) {
    const end = new Date(now); end.setHours(23, 59, 59, 999);
    return (await load()).filter(r => new Date(r.due) <= end).map(r => ({ when: describeWhen(new Date(r.due), now), text: r.text }));
  }

  return { tools, start, stop, check, load, today };
}
