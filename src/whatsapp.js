// WhatsApp messaging in two approved steps:
//   1. whatsapp_message: open the chat with the message typed in (nothing is sent)
//   2. whatsapp_send:    press Enter to send, only if WhatsApp is the active window
// Contacts live in contacts.json on this PC (git-ignored), e.g. {"Rahul": "+919812345678"}.
import fs from 'node:fs/promises';
import { runPs } from './desktop.js';

// Phone numbers in international format: optional +, then 8 to 15 digits (spaces and dashes allowed).
export function normalizeNumber(value) {
  const raw = String(value || '').trim();
  if (!/^\+?[\d\s-]+$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

export function whatsappLink(digits, text) {
  return `whatsapp://send?phone=${digits}&text=${encodeURIComponent(text)}`;
}

const OPEN_LINK = `Start-Process $env:ULTRON_ARG_LINK; "opened"`;

// Presses Enter only when the window in front belongs to WhatsApp, so the keypress can't land elsewhere.
const SEND_IF_WHATSAPP = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class UltronWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@
$procId = 0
[UltronWin]::GetWindowThreadProcessId([UltronWin]::GetForegroundWindow(), [ref]$procId) | Out-Null
$name = (Get-Process -Id $procId).ProcessName
if ($name -notmatch 'WhatsApp') { "NOT_WHATSAPP:" + $name; exit }
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
"sent"`;

export function makeWhatsAppTools({ contactsFile, ps = runPs }) {
  const load = async () => {
    try { return JSON.parse(await fs.readFile(contactsFile, 'utf8')); } catch { return {}; }
  };
  const resolve = async to => {
    const direct = normalizeNumber(to);
    if (direct) return { name: `+${direct}`, digits: direct };
    const contacts = await load();
    const key = Object.keys(contacts).find(k => k.toLowerCase() === String(to).trim().toLowerCase());
    const digits = key && normalizeNumber(contacts[key]);
    if (!digits) {
      const known = Object.keys(contacts);
      throw new Error(`No contact named "${to}". ${known.length ? 'Known contacts: ' + known.join(', ') + '.' : 'The contacts list is empty.'} Ask the user for the number with country code, then use save_contact.`);
    }
    return { name: key, digits };
  };

  // Resolved ahead of approval so the card shows the real number.
  const pending = new Map();

  return {
    save_contact: {
      check(a) {
        if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 60) throw new Error('save_contact needs {"name": "Rahul", "number": "+91 98..."}');
        if (!normalizeNumber(a.number)) throw new Error('The number must include the country code, for example +91 9812345678');
      },
      describe: a => `Save contact "${a.name.trim()}" with number +${normalizeNumber(a.number)} (stored only on this PC)`,
      async run(a) {
        const contacts = await load();
        contacts[a.name.trim()] = `+${normalizeNumber(a.number)}`;
        await fs.writeFile(contactsFile, JSON.stringify(contacts, null, 2));
        return { ok: true, saved: a.name.trim() };
      },
    },

    whatsapp_message: {
      async check(a) {
        if (typeof a.to !== 'string' || !a.to.trim()) throw new Error('whatsapp_message needs {"to": "Rahul", "text": "..."}');
        if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > 2000) throw new Error('whatsapp_message needs a "text" of up to 2000 characters');
        pending.set(a, await resolve(a.to));
      },
      describe(a) {
        const who = pending.get(a);
        return `Open WhatsApp to ${who.name} (+${who.digits}) with this message typed in. It will NOT be sent yet:\n${a.text}`;
      },
      async run(a) {
        const who = pending.get(a) || await resolve(a.to);
        pending.delete(a);
        const r = await ps(OPEN_LINK, { ULTRON_ARG_LINK: whatsappLink(who.digits, a.text) });
        return { ...r, to: who.name, note: 'The message is typed in but not sent. Use whatsapp_send to send it.' };
      },
    },

    whatsapp_send: {
      describe: () => 'SEND the WhatsApp message now (presses Enter, only if WhatsApp is the window in front)',
      async run() {
        const r = await ps(SEND_IF_WHATSAPP);
        if (r.stdout.startsWith('NOT_WHATSAPP')) {
          return { ok: false, error: `Nothing was sent: the window in front is ${r.stdout.split(':')[1] || 'not WhatsApp'}, not WhatsApp.` };
        }
        return r;
      },
    },
  };
}
