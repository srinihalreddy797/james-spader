// Ultron's own settings, in settings.json on this PC (git-ignored, plain JSON you can edit).
import fs from 'node:fs/promises';

export const DEFAULTS = {
  readAloud: { contacts: [], everyone: false, fullText: true },
  pausedUntil: null,                       // ISO time, or "forever"
  quietHours: { from: '23:00', to: '07:00' },
  weatherCity: null,                       // opt-in: the morning brief asks Open-Meteo for this city
  lastBrief: null,
};

export function makeSettings({ file }) {
  let cache = null;
  async function load() {
    if (cache) return structuredClone(cache);
    let data = {};
    try { data = JSON.parse(await fs.readFile(file, 'utf8')); } catch {}
    cache = {
      ...DEFAULTS, ...data,
      readAloud: { ...DEFAULTS.readAloud, ...(data.readAloud || {}) },
      quietHours: data.quietHours === null ? null : { ...DEFAULTS.quietHours, ...(data.quietHours || {}) },
    };
    return structuredClone(cache);
  }
  async function update(change) {
    const next = await load();
    change(next);
    await fs.writeFile(file, JSON.stringify(next, null, 2));
    cache = next;
    return structuredClone(next);
  }
  return { load, update, reset: () => { cache = null; } };
}

// "23:00" -> minutes since midnight
export function minutesOf(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function inQuietHours(quiet, now = new Date()) {
  if (!quiet) return false;
  const from = minutesOf(quiet.from);
  const to = minutesOf(quiet.to);
  if (from === null || to === null || from === to) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return from < to ? t >= from && t < to : t >= from || t < to;  // a range like 23:00-07:00 crosses midnight
}
