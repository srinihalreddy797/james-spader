// Desktop control for Windows: open apps and websites, type, press keys, click, and take
// a screenshot the model can look at. Every tool here still needs the user's approval
// (agent.js asks before run() is called).
//
// User-supplied values never get pasted into PowerShell source code. They are passed in
// environment variables (ULTRON_ARG_*), so text like "; Remove-Item ..." stays plain text.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const TIMEOUT_MS = 20_000;

export function runPs(script, env = {}) {
  return new Promise(resolve => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024, env: { ...process.env, ...env } },
      (err, stdout, stderr) => resolve({ ok: !err, stdout: String(stdout).trim(), stderr: String(stderr).trim() }),
    );
  });
}

// --- Keyboard helpers (pure functions, tested on any OS) ---

// SendKeys treats + ^ % ~ ( ) { } [ ] as commands; wrap each in braces so it is typed literally.
export function escapeSendKeys(text) {
  return String(text).replace(/[+^%~(){}[\]]/g, ch => `{${ch}}`).replace(/\r?\n/g, '{ENTER}');
}

const KEY_NAMES = {
  enter: '{ENTER}', return: '{ENTER}', tab: '{TAB}', esc: '{ESC}', escape: '{ESC}',
  backspace: '{BACKSPACE}', delete: '{DELETE}', del: '{DELETE}', space: ' ',
  up: '{UP}', down: '{DOWN}', left: '{LEFT}', right: '{RIGHT}',
  home: '{HOME}', end: '{END}', pageup: '{PGUP}', pagedown: '{PGDN}',
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i + 1}`, `{F${i + 1}}`])),
};
const MODIFIERS = { ctrl: '^', control: '^', alt: '%', shift: '+' };

// "ctrl+shift+s" -> "^+s", "alt+f4" -> "%{F4}", "enter" -> "{ENTER}".
export function comboToSendKeys(combo) {
  const parts = String(combo).toLowerCase().split('+').map(p => p.trim()).filter(Boolean);
  if (!parts.length) throw new Error('No keys given');
  const key = parts.pop();
  let out = '';
  for (const m of parts) {
    if (!MODIFIERS[m]) throw new Error(`Unknown modifier "${m}". Use ctrl, alt or shift.`);
    out += MODIFIERS[m];
  }
  if (KEY_NAMES[key]) return out + KEY_NAMES[key];
  if (/^[a-z0-9]$/.test(key)) return out + key;
  throw new Error(`Unknown key "${key}"`);
}

// --- PowerShell scripts (values arrive in $env:ULTRON_ARG_*) ---

// Finds the app by its Start-menu name (covers Store apps such as WhatsApp), else runs it as a command.
const OPEN_APP = `
$name = $env:ULTRON_ARG_NAME
$app = Get-StartApps | Where-Object { $_.Name -like "*$name*" } | Select-Object -First 1
if ($app) { Start-Process explorer.exe ("shell:AppsFolder\\" + $app.AppID); "Opened " + $app.Name }
else { Start-Process -FilePath $name; "Started " + $name }`;

// Opens a link in Chrome when ULTRON_ARG_BROWSER is "chrome" and Chrome is installed, otherwise
// in the default browser. Chrome is found through its App Paths registry entry or its usual folders.
const OPEN_URL = `
$url = $env:ULTRON_ARG_URL
if ($url -match '[\\s"]') { "BAD_URL"; exit }
$exe = $null
if ($env:ULTRON_ARG_BROWSER -eq 'chrome') {
  foreach ($k in 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe',
                 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe') {
    $p = (Get-ItemProperty -Path $k -ErrorAction SilentlyContinue).'(default)'
    if ($p -and (Test-Path $p)) { $exe = $p; break }
  }
  if (-not $exe) {
    foreach ($p in "$env:ProgramFiles\\Google\\Chrome\\Application\\chrome.exe",
                   "\${env:ProgramFiles(x86)}\\Google\\Chrome\\Application\\chrome.exe",
                   "$env:LOCALAPPDATA\\Google\\Chrome\\Application\\chrome.exe") {
      if (Test-Path $p) { $exe = $p; break }
    }
  }
}
if ($exe) { Start-Process -FilePath $exe -ArgumentList $url; "opened in Chrome" }
else { Start-Process $url; "opened in the default browser" }`;

// YouTube opens in Chrome by default. ULTRON_YOUTUBE_BROWSER=default uses the default browser instead.
export function browserFor(url) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch {}
  const isYouTube = /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/.test(host);
  return isYouTube && (process.env.ULTRON_YOUTUBE_BROWSER || 'chrome') === 'chrome' ? 'chrome' : 'default';
}

export async function openUrl(ps, url) {
  const r = await ps(OPEN_URL, { ULTRON_ARG_URL: url, ULTRON_ARG_BROWSER: browserFor(url) });
  if (String(r.stdout || '').trim() === 'BAD_URL') return { ok: false, error: 'That link has spaces or quotes, so it was not opened.' };
  return r;
}

export const OPEN_URL_SCRIPT = OPEN_URL;  // exported for tests

const SEND_KEYS = `
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.SendKeys]::SendWait($env:ULTRON_ARG_KEYS)
"sent"`;

const CLICK = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class UltronMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
}
"@
[UltronMouse]::SetCursorPos([int]$env:ULTRON_ARG_X, [int]$env:ULTRON_ARG_Y) | Out-Null
$down = 0x0002; $up = 0x0004
if ($env:ULTRON_ARG_BUTTON -eq 'right') { $down = 0x0008; $up = 0x0010 }
[UltronMouse]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
[UltronMouse]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
"clicked"`;

// Saves the primary screen as a JPEG, scaled to at most 1280 px wide, and prints its size.
const SCREENSHOT = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$full = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($full)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$scale = [Math]::Min(1.0, 1280 / $b.Width)
$w = [int]($b.Width * $scale); $h = [int]($b.Height * $scale)
$small = New-Object System.Drawing.Bitmap $full, $w, $h
$small.Save($env:ULTRON_ARG_OUT, [System.Drawing.Imaging.ImageFormat]::Jpeg)
$g.Dispose(); $full.Dispose(); $small.Dispose()
"$($b.Width)x$($b.Height) scaled $scale"`;

// --- Tools ---

export function makeDesktopTools({ ps = runPs } = {}) {
  const need = (cond, msg) => { if (!cond) throw new Error(msg); };
  return {
    open_app: {
      check: a => need(typeof a.name === 'string' && a.name.trim(), 'open_app needs {"name": "Chrome"}'),
      describe: a => `Open the app "${a.name}"`,
      run: a => ps(OPEN_APP, { ULTRON_ARG_NAME: a.name.trim() }),
    },
    open_url: {
      check: a => need(/^https?:\/\/[^\s"]+$/i.test(String(a.url || '')), 'open_url needs an http(s) link, for example {"url": "https://youtube.com"}'),
      describe: a => `Open this website in ${browserFor(a.url) === 'chrome' ? 'Chrome' : 'your browser'}:\n${a.url}`,
      run: a => openUrl(ps, a.url),
    },
    type_text: {
      check: a => need(typeof a.text === 'string' && a.text.length > 0 && a.text.length <= 2000, 'type_text needs {"text": "..."} (up to 2000 characters)'),
      describe: a => `Type this into the window that has focus:\n${a.text}`,
      run: a => ps(SEND_KEYS, { ULTRON_ARG_KEYS: escapeSendKeys(a.text) }),
    },
    press_keys: {
      check: a => { need(typeof a.keys === 'string', 'press_keys needs {"keys": "ctrl+s"}'); comboToSendKeys(a.keys); },
      describe: a => `Press ${a.keys}`,
      run: a => ps(SEND_KEYS, { ULTRON_ARG_KEYS: comboToSendKeys(a.keys) }),
    },
    click: {
      check: a => need(Number.isInteger(a.x) && Number.isInteger(a.y) && a.x >= 0 && a.y >= 0, 'click needs whole-number screen coordinates, for example {"x": 500, "y": 300}'),
      describe: a => `${a.button === 'right' ? 'Right-click' : 'Click'} at screen position (${a.x}, ${a.y})`,
      run: a => ps(CLICK, { ULTRON_ARG_X: String(a.x), ULTRON_ARG_Y: String(a.y), ULTRON_ARG_BUTTON: a.button === 'right' ? 'right' : 'left' }),
    },
    screenshot: {
      describe: () => 'Take a screenshot of your screen so the assistant can look at it',
      async run() {
        const out = path.join(os.tmpdir(), `ultron-shot-${process.pid}-${Date.now()}.jpg`);
        const r = await ps(SCREENSHOT, { ULTRON_ARG_OUT: out });
        if (!r.ok) return r;
        try {
          const image = (await fs.readFile(out)).toString('base64');
          // Screen coordinates = image coordinates / scale; reported so clicks land in the right place.
          return { ok: true, info: r.stdout, image };
        } finally {
          await fs.rm(out, { force: true });
        }
      },
    },
  };
}
