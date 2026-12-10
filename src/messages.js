// Phase 3: WhatsApp messages.
// - A watcher checks Windows' notification database every few seconds and announces new
//   WhatsApp messages from the contacts you chose (not while paused or in quiet hours).
// - Tools: recent_messages ("what did I miss?"), set_read_aloud, pause_reading, resume_reading,
//   set_quiet_hours. Replying uses the existing WhatsApp tools.
import { readNotifications, defaultDbPath } from './notifications.js';
import { inQuietHours, minutesOf } from './settings.js';

const norm = s => String(s || '').trim().toLowerCase();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

// Who a notification is from, and whether it matches a chosen contact.
// One-to-one chats: title = the person. Groups: title = group, text starts "Person: ...".
export function matchContact(note, contacts) {
  const title = norm(note.title);
  const prefix = /^([^:]{1,40}):\s/.exec(note.text || '');
  const inner = prefix ? norm(prefix[1]) : '';
  for (const c of contacts) {
    const name = norm(c);
    if (!name) continue;
    const word = new RegExp(`(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`);
    if (title === name || word.test(title)) return { contact: c, group: null };
    if (inner && (inner === name || word.test(inner))) return { contact: c, group: note.title };
  }
  return null;
}

export function announcementText(note, match, fullText) {
  const who = match.group ? `${match.contact} in ${match.group}` : (match.contact || note.title);
  if (!fullText) return `New WhatsApp message from ${who}.`;
  let body = note.text || '';
  if (match.group) body = body.replace(/^[^:]{1,40}:\s*/, '');
  return body ? `Message from ${who}: ${clip(body, 300)}` : `New WhatsApp message from ${who}.`;
}

export function isPaused(settings, now = new Date()) {
  if (!settings.pausedUntil) return false;
  if (settings.pausedUntil === 'forever') return true;
  return new Date(settings.pausedUntil) > now;
}

const localTime = iso => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export function makeMessages({ settings, announcer, dbPath = defaultDbPath(), read = readNotifications, log = () => {} }) {
  let last = null;            // the last message announced, for "reply ..." without a name
  let timer = null;
  let status = 'not started';
  const seen = new Set();
  let since = new Date();

  async function poll(now = new Date()) {
    let notes;
    try {
      notes = await read({ dbPath, since: new Date(Math.max(since.getTime(), now.getTime() - 3600e3)) });
    } catch (err) {
      if (status !== 'unavailable') log(`[messages] cannot read Windows notifications: ${err.message}`);
      status = 'unavailable';
      return [];
    }
    status = 'watching';
    const s = await settings.load();
    const announced = [];
    for (const note of notes) {
      if (seen.has(note.key)) continue;
      seen.add(note.key);
      if (seen.size > 2000) seen.delete(seen.values().next().value);
      const match = s.readAloud.everyone ? (matchContact(note, s.readAloud.contacts) || { contact: note.title, group: null })
        : matchContact(note, s.readAloud.contacts);
      if (!match) continue;
      last = { from: match.contact, group: match.group, text: note.text, time: note.time };
      if (isPaused(s, now) || inQuietHours(s.quietHours, now)) continue;
      announced.push(announcer.add('message', announcementText(note, match, s.readAloud.fullText), { from: match.contact }));
    }
    return announced;
  }

  function start(intervalMs = 5000) {
    since = new Date();          // only messages that arrive from now on are announced
    status = 'starting';
    const tick = async () => {
      await poll().catch(err => log(`[messages] ${err.message}`));
      timer = setTimeout(tick, status === 'unavailable' ? 60_000 : intervalMs);
    };
    timer = setTimeout(tick, 1000);
  }
  function stop() { clearTimeout(timer); }

  const describeContacts = s => (s.readAloud.everyone ? 'everyone' : s.readAloud.contacts.length ? s.readAloud.contacts.join(', ') : 'nobody yet');

  const tools = {
    recent_messages: {
      check(a) {
        if (a.hours !== undefined && !(Number(a.hours) > 0 && Number(a.hours) <= 72)) throw new Error('"hours" must be between 1 and 72');
      },
      describe: a => `Read your WhatsApp notifications from the last ${a.hours || 12} hours${a.from ? ` from ${a.from}` : ''}`,
      async run(a) {
        const hours = Number(a.hours) || 12;
        let notes;
        try {
          notes = await read({ dbPath, since: new Date(Date.now() - hours * 3600e3) });
        } catch (err) {
          return { ok: false, error: `Can't read Windows notifications on this PC (${err.message}).` };
        }
        if (a.from) notes = notes.filter(n => matchContact(n, [a.from]));
        const list = notes.slice(-30).map(n => ({ at: localTime(n.time), chat: n.title, text: clip(n.text || '', 300) }));
        return {
          ok: true,
          messages: list.length ? list : 'No WhatsApp notifications in that time.',
          note: 'These come from Windows notifications: messages you dismissed, or from muted chats, are not included. Summarise; do not invent.',
        };
      },
    },

    set_read_aloud: {
      check(a) {
        const lists = ['add', 'remove'].filter(k => a[k] !== undefined);
        for (const k of lists) {
          if (typeof a[k] === 'string') a[k] = [a[k]];
          if (!Array.isArray(a[k]) || a[k].some(x => typeof x !== 'string' || !x.trim() || x.length > 40)) throw new Error(`"${k}" must be a list of contact names`);
        }
        if (!lists.length && a.everyone === undefined && a.full_text === undefined) {
          throw new Error('set_read_aloud needs "add", "remove", "everyone" (true/false) or "full_text" (true/false)');
        }
      },
      describe(a) {
        const parts = [];
        if (a.add?.length) parts.push(`read messages from ${a.add.join(', ')} aloud`);
        if (a.remove?.length) parts.push(`stop reading messages from ${a.remove.join(', ')}`);
        if (a.everyone === true) parts.push('read messages from everyone aloud');
        if (a.everyone === false) parts.push('only read messages from your chosen contacts');
        if (a.full_text === true) parts.push('read the whole message');
        if (a.full_text === false) parts.push('only say who it is from, not the message');
        return `Change message reading: ${parts.join('; ')}`;
      },
      async run(a) {
        const s = await settings.update(s => {
          const have = new Set(s.readAloud.contacts.map(norm));
          for (const c of a.add || []) if (!have.has(norm(c))) { s.readAloud.contacts.push(c.trim()); have.add(norm(c)); }
          if (a.remove?.length) s.readAloud.contacts = s.readAloud.contacts.filter(c => !a.remove.some(r => norm(r) === norm(c)));
          if (typeof a.everyone === 'boolean') s.readAloud.everyone = a.everyone;
          if (typeof a.full_text === 'boolean') s.readAloud.fullText = a.full_text;
        });
        return { ok: true, readingFrom: describeContacts(s), fullText: s.readAloud.fullText, watcher: status };
      },
    },

    pause_reading: {
      check(a) {
        if (a.minutes !== undefined && !(Number.isInteger(a.minutes) && a.minutes > 0 && a.minutes <= 1440)) throw new Error('"minutes" must be 1 to 1440');
      },
      describe: a => (a.minutes ? `Stop reading messages aloud for ${a.minutes} minutes` : 'Stop reading messages aloud until you say resume'),
      async run(a) {
        await settings.update(s => { s.pausedUntil = a.minutes ? new Date(Date.now() + a.minutes * 60e3).toISOString() : 'forever'; });
        return { ok: true, paused: a.minutes ? `until ${localTime(new Date(Date.now() + a.minutes * 60e3).toISOString())}` : 'until resumed' };
      },
    },

    resume_reading: {
      describe: () => 'Start reading messages aloud again',
      async run() {
        const s = await settings.update(s => { s.pausedUntil = null; });
        return { ok: true, readingFrom: describeContacts(s) };
      },
    },

    set_quiet_hours: {
      check(a) {
        if (a.off === true) return;
        if (minutesOf(a.from) === null || minutesOf(a.to) === null) throw new Error('set_quiet_hours needs {"from": "23:00", "to": "07:00"} (24-hour times) or {"off": true}');
      },
      describe: a => (a.off ? 'Turn off quiet hours (messages are read at any time)' : `Don't read messages aloud between ${a.from} and ${a.to}`),
      async run(a) {
        await settings.update(s => { s.quietHours = a.off ? null : { from: a.from, to: a.to }; });
        return { ok: true };
      },
    },
  };

  // Shown to the model so "reply: ..." knows who to reply to, and so it can describe the setup.
  async function promptBlock() {
    const s = await settings.load();
    let out = `\nMessage reading: from ${describeContacts(s)}${isPaused(s) ? ' (paused)' : ''}; watcher ${status}.`;
    if (last) {
      out += `\nLast WhatsApp message read to the user: from ${last.from}${last.group ? ` in ${last.group}` : ''} at ${localTime(last.time)}: "${clip(last.text || '', 200)}".`
        + ` If the user says "reply ..." without a name, reply to ${last.group ? `the group ${last.group}` : last.from} with whatsapp_open_chat.`;
    }
    return out;
  }

  return { tools, start, stop, poll, promptBlock, status: () => status, last: () => last };
}
