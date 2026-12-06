// WhatsApp messaging in two approved steps:
//   1. whatsapp_message: open the chat with the message typed in (nothing is sent)
//   2. whatsapp_send:    press Enter to send, only if WhatsApp is the active window
// Contacts live in contacts.json on this PC (git-ignored), e.g. {"Rahul": "+919812345678"}.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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

// Win32 calls shared by both steps: find the window in front, and switch focus back to it afterwards.
const WIN_API = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class UltronWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
}
"@
# Windows only lets a background process take focus right after a key event; a lone Alt tap allows it.
function Focus($h) {
  [UltronWin]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [UltronWin]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  [UltronWin]::SetForegroundWindow($h) | Out-Null
}
function FrontIsWhatsApp {
  $procId = 0
  [UltronWin]::GetWindowThreadProcessId([UltronWin]::GetForegroundWindow(), [ref]$procId) | Out-Null
  return (Get-Process -Id $procId).ProcessName -match 'WhatsApp'
}
$prev = [UltronWin]::GetForegroundWindow()
`;

// Opens the chat, waits for WhatsApp to load it, then returns focus to the window the user was in.
const OPEN_LINK = WIN_API + `
Start-Process $env:ULTRON_ARG_LINK
Start-Sleep -Milliseconds 2500
Focus $prev
"opened"`;

// Brings WhatsApp to the front (pressing Allow in the browser puts the browser in front), then
// presses Enter only if the window in front really is WhatsApp, so the keypress can't land elsewhere.
const SEND_IF_WHATSAPP = WIN_API + `
$wa = Get-Process | Where-Object { $_.ProcessName -match 'WhatsApp' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $wa) { "NOT_WHATSAPP:WhatsApp is not open"; exit }
[UltronWin]::ShowWindow($wa.MainWindowHandle, 9) | Out-Null
Focus $wa.MainWindowHandle
Start-Sleep -Milliseconds 600
$procId = 0
[UltronWin]::GetWindowThreadProcessId([UltronWin]::GetForegroundWindow(), [ref]$procId) | Out-Null
$name = (Get-Process -Id $procId).ProcessName
if ($name -notmatch 'WhatsApp') { Focus $prev; "NOT_WHATSAPP:" + $name; exit }
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
Start-Sleep -Milliseconds 300
Focus $prev
"sent"`;

// Uses WhatsApp's own search: Ctrl+F, paste the name, Enter opens the top result, then the message
// is pasted into the chat box (not sent). Before every paste it checks WhatsApp is still in front,
// so nothing lands in another window. The clipboard is restored afterwards. Finally it saves a
// screenshot so the assistant can read which chat opened, and switches back to the user's window.
const SEARCH_CHAT = WIN_API + `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$wa = Get-Process | Where-Object { $_.ProcessName -match 'WhatsApp' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $wa) { Start-Process 'whatsapp:'; Start-Sleep -Seconds 5
  $wa = Get-Process | Where-Object { $_.ProcessName -match 'WhatsApp' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1 }
if (-not $wa) { "NOT_WHATSAPP:WhatsApp could not be opened"; exit }
[UltronWin]::ShowWindow($wa.MainWindowHandle, 9) | Out-Null
Focus $wa.MainWindowHandle
Start-Sleep -Milliseconds 700
$saved = $null
try { $saved = [System.Windows.Forms.Clipboard]::GetText() } catch {}
function Paste($text) {
  if (-not (FrontIsWhatsApp)) { throw 'LEFT_WHATSAPP' }
  [System.Windows.Forms.Clipboard]::SetText($text)
  [System.Windows.Forms.SendKeys]::SendWait('^v')
}
try {
  if (-not (FrontIsWhatsApp)) { throw 'LEFT_WHATSAPP' }
  [System.Windows.Forms.SendKeys]::SendWait('^f'); Start-Sleep -Milliseconds 500
  [System.Windows.Forms.SendKeys]::SendWait('^a')
  Paste $env:ULTRON_ARG_NAME; Start-Sleep -Milliseconds 1800
  if (-not (FrontIsWhatsApp)) { throw 'LEFT_WHATSAPP' }
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}'); Start-Sleep -Milliseconds 1500
  Paste $env:ULTRON_ARG_TEXT; Start-Sleep -Milliseconds 400

  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $full = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($full)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $scale = [Math]::Min(1.0, 1280 / $b.Width)
  $small = New-Object System.Drawing.Bitmap $full, ([int]($b.Width * $scale)), ([int]($b.Height * $scale))
  $small.Save($env:ULTRON_ARG_OUT, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  $g.Dispose(); $full.Dispose(); $small.Dispose()
  "typed"
} catch {
  if ("$_" -match 'LEFT_WHATSAPP') { "NOT_WHATSAPP:another window came to the front" } else { throw }
} finally {
  try { if ($saved) { [System.Windows.Forms.Clipboard]::SetText($saved) } else { [System.Windows.Forms.Clipboard]::Clear() } } catch {}
  Focus $prev
}`;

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

    whatsapp_open_chat: {
      check(a) {
        if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 60) throw new Error('whatsapp_open_chat needs {"name": "Rahul", "text": "..."}');
        if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > 2000) throw new Error('whatsapp_open_chat needs a "text" of up to 2000 characters');
      },
      describe: a => `Search WhatsApp for "${a.name.trim()}", open the top match, and type this message. It will NOT be sent yet. If several chats match, it may pick the wrong one:\n${a.text}`,
      async run(a) {
        const out = path.join(os.tmpdir(), `ultron-wa-${process.pid}-${Date.now()}.jpg`);
        const r = await ps(SEARCH_CHAT, { ULTRON_ARG_NAME: a.name.trim(), ULTRON_ARG_TEXT: a.text, ULTRON_ARG_OUT: out });
        try {
          if (r.stdout.startsWith('NOT_WHATSAPP')) {
            return { ok: false, error: `Stopped before sending anything: ${r.stdout.split(':')[1]}.` };
          }
          if (!r.ok) return r;
          const image = (await fs.readFile(out)).toString('base64');
          return {
            ok: true,
            image,
            note: 'The message is typed but NOT sent. Look at the screenshot and read the name at the top of the open chat. '
              + `If it is not "${a.name.trim()}", tell the user and do not send. If it matches, call whatsapp_send with {"chat": "<the name you read>"}.`,
          };
        } finally {
          await fs.rm(out, { force: true });
        }
      },
    },

    whatsapp_send: {
      describe: a => (typeof a.chat === 'string' && a.chat.trim()
        ? `SEND the WhatsApp message to the open chat, which Ultron read as "${a.chat.trim()}". Check that this is the right person`
        : 'SEND the WhatsApp message to the chat that is open now')
        + '. WhatsApp comes to the front for about a second, then you are switched back',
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
