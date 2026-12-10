// Reads app notifications (toasts) from Windows' own notification database, read-only.
// Windows keeps every toast it shows in
//   %LOCALAPPDATA%\Microsoft\Windows\Notifications\wpndatabase.db
// in the tables Notification (Id, HandlerId, Payload = toast XML, ArrivalTime = FILETIME) and
// NotificationHandler (RecordId, PrimaryId = the app's id, e.g. "...WhatsAppDesktop...!App").
// Nothing is written to it. Dismissed notifications disappear from it, so this sees what is
// still in the Notification Center, plus anything caught while Ultron was running.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export function defaultDbPath() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db');
}

// Windows FILETIME: 100-nanosecond ticks since 1601-01-01 (UTC).
const EPOCH_DIFF = 116444736000000000n;
export function fileTimeToDate(ft) {
  return new Date(Number((BigInt(ft) - EPOCH_DIFF) / 10000n));
}
export function dateToFileTime(date) {
  return BigInt(date.getTime()) * 10000n + EPOCH_DIFF;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// Toast XML -> { title, text }. The first <text> is the title (the sender or group name),
// the rest is the message. Attribution lines ("via WhatsApp") are skipped.
export function parseToast(xml) {
  const texts = [];
  const re = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let m;
  while ((m = re.exec(String(xml || '')))) {
    if (/placement\s*=\s*["']attribution["']/i.test(m[1])) continue;
    const t = decode(m[2].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/\s+/g, ' ').trim();
    if (t) texts.push(t);
  }
  return { title: texts[0] || '', text: texts.slice(1).join(' ') };
}

function payloadToString(p) {
  if (p == null) return '';
  if (typeof p === 'string') return p;
  const buf = Buffer.from(p);
  // Some payloads are UTF-16 (they start with a byte-order mark or have zero bytes between letters).
  if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf.length > 3 && buf[1] === 0 && buf[3] === 0)) return buf.toString('utf16le').replace(/^﻿/, '');
  return buf.toString('utf8').replace(/^﻿/, '');
}

const QUERY = `
  SELECT n.Id AS id, n.ArrivalTime AS arrival, n.Payload AS payload, h.PrimaryId AS app
  FROM Notification n JOIN NotificationHandler h ON n.HandlerId = h.RecordId
  WHERE n.Type = 'toast' AND n.ArrivalTime >= ? AND h.PrimaryId LIKE ?
  ORDER BY n.ArrivalTime ASC, n.Id ASC
  LIMIT ?`;

async function openReadOnly(dbPath) {
  const { DatabaseSync } = await import('node:sqlite');
  try {
    return { db: new DatabaseSync(dbPath, { readOnly: true }), cleanup: async () => {} };
  } catch (err) {
    // Windows may keep the file locked. Read a copy instead (with its write-ahead log, which
    // holds the newest notifications).
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ultron-wpn-'));
    const copy = path.join(dir, 'wpndatabase.db');
    await fs.copyFile(dbPath, copy);
    for (const ext of ['-wal', '-shm']) await fs.copyFile(dbPath + ext, copy + ext).catch(() => {});
    return { db: new DatabaseSync(copy, { readOnly: true }), cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
  }
}

// Returns notifications from apps whose id contains `app`, newest last.
export async function readNotifications({ dbPath = defaultDbPath(), since = new Date(Date.now() - 24 * 3600e3), app = 'WhatsApp', limit = 200 } = {}) {
  await fs.access(dbPath);
  const { db, cleanup } = await openReadOnly(dbPath);
  try {
    const stmt = db.prepare(QUERY);
    stmt.setReadBigInts(true);  // ArrivalTime does not fit in a normal JavaScript number
    const rows = stmt.all(dateToFileTime(since), `%${app}%`, limit);
    return rows.map(r => {
      const { title, text } = parseToast(payloadToString(r.payload));
      return { key: `${r.id}:${r.arrival}`, id: Number(r.id), time: fileTimeToDate(r.arrival).toISOString(), app: r.app, title, text };
    }).filter(n => n.title || n.text);
  } finally {
    db.close();
    await cleanup();
  }
}
