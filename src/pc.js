// PC control: media keys and volume, closing apps, and finding and opening your files.
// Every tool still needs approval. User values reach PowerShell only through environment variables.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runPs } from './desktop.js';

// ---------- Media ----------

// Windows media keys work with whatever is playing: Spotify, YouTube in the browser, VLC...
const MEDIA_KEYS = {
  play_pause: 0xB3, next: 0xB0, previous: 0xB1, mute: 0xAD, volume_up: 0xAF, volume_down: 0xAE,
};
const MEDIA_WORDS = {
  play: 'Play (resume) the paused media', pause: 'Pause what is playing',
  play_pause: 'Play or pause what is playing', next: 'Skip to the next track', previous: 'Go back to the previous track',
  mute: 'Mute or unmute the sound', volume_up: 'Turn the volume up', volume_down: 'Turn the volume down',
};

const PRESS_MEDIA_KEY = `
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class UltronKeys { [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e); }
"@
$k = [byte][int]$env:ULTRON_ARG_KEY
$times = [int]$env:ULTRON_ARG_TIMES
for ($i = 0; $i -lt $times; $i++) {
  [UltronKeys]::keybd_event($k, 0, 1, [UIntPtr]::Zero)   # 1 = extended key
  [UltronKeys]::keybd_event($k, 0, 3, [UIntPtr]::Zero)   # 3 = extended key up
}
"done"`;

// Uses Windows' media controls (the same ones as the media pop-up next to the volume): this
// can pause and play separately, and read the title of what is playing. ULTRON_ARG_ACTION is
// "status", "play" or "pause". "pause" pauses every player that is playing; "play" resumes the
// most recent one. Prints one line of JSON.
const MEDIA_SESSION = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, [Type]$type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
function Describe($s) {
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  @{ app = $s.SourceAppUserModelId; status = "$($s.GetPlaybackInfo().PlaybackStatus)"; title = $p.Title; artist = $p.Artist }
}
$sessions = @($mgr.GetSessions())
$current = $mgr.GetCurrentSession()
$action = $env:ULTRON_ARG_ACTION
$done = 'nothing'
if ($action -eq 'pause') {
  $playing = @($sessions | Where-Object { "$($_.GetPlaybackInfo().PlaybackStatus)" -eq 'Playing' })
  foreach ($s in $playing) { Await ($s.TryPauseAsync()) ([bool]) | Out-Null }
  $done = if ($playing.Count) { "paused $($playing.Count)" } else { 'already paused' }
} elseif ($action -eq 'play') {
  if ($current -and "$($current.GetPlaybackInfo().PlaybackStatus)" -ne 'Playing') { Await ($current.TryPlayAsync()) ([bool]) | Out-Null; $done = 'playing' }
  elseif ($current) { $done = 'already playing' }
}
Start-Sleep -Milliseconds 300
$out = @{ done = $done; sessions = @($sessions | ForEach-Object { Describe $_ }) }
if ($current) { $out.current = Describe $current }
$out | ConvertTo-Json -Compress -Depth 4`;

function parseJsonLine(stdout) {
  const line = String(stdout || '').trim().split(/\r?\n/).pop();
  try { return JSON.parse(line); } catch { return null; }
}

// "Chrome" from "Chrome", "Spotify" from "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify"
const appName = id => String(id || '').split('!').pop().replace(/\.exe$/i, '').replace(/^(msedge)$/i, 'Edge') || 'a player';

// Sets the main speaker volume exactly, through the Windows Core Audio API.
const SET_VOLUME = `
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float level, Guid ctx);
  int j();
  int GetMasterVolumeLevelScalar(out float level);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx);
  int GetMute(out bool mute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int ctx, IntPtr p, out IAudioEndpointVolume v); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
public static class UltronVolume {
  public static float Set(float percent) {
    var e = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d));
    var id = typeof(IAudioEndpointVolume).GUID;
    IAudioEndpointVolume v; Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, IntPtr.Zero, out v));
    Marshal.ThrowExceptionForHR(v.SetMute(false, Guid.Empty));
    Marshal.ThrowExceptionForHR(v.SetMasterVolumeLevelScalar(percent / 100f, Guid.Empty));
    float now; Marshal.ThrowExceptionForHR(v.GetMasterVolumeLevelScalar(out now));
    return now * 100f;
  }
}
"@
"volume now " + [Math]::Round([UltronVolume]::Set([float]$env:ULTRON_ARG_LEVEL)) + "%"`;

// Closes an app the polite way, like clicking its X, so it can ask to save unsaved work.
const CLOSE_APP = `
$name = $env:ULTRON_ARG_NAME
$procs = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and ($_.ProcessName -like "*$name*" -or $_.MainWindowTitle -like "*$name*") }
if (-not $procs) { "NOT_RUNNING"; exit }
$closed = @()
foreach ($p in $procs) { if ($p.CloseMainWindow()) { $closed += $p.ProcessName } }
"closed: " + (($closed | Sort-Object -Unique) -join ", ")`;

// Natural words a model (or person) might use for each action.
const MEDIA_ALIASES = {
  play: ['resume', 'unpause', 'start', 'continue'],
  pause: ['stop', 'hold', 'freeze'],
  play_pause: ['toggle', 'playpause', 'play/pause'],
  next: ['skip', 'next_track', 'nexttrack', 'forward', 'next_song'],
  previous: ['prev', 'back', 'previous_track', 'prevtrack', 'previous_song', 'last'],
  mute: ['unmute', 'toggle_mute', 'silence'],
  volume_up: ['louder', 'up', 'increase', 'increase_volume', 'raise', 'vol_up', 'volumeup'],
  volume_down: ['quieter', 'down', 'decrease', 'decrease_volume', 'lower', 'vol_down', 'volumedown'],
  set_volume: ['volume', 'set', 'setvolume', 'volume_set'],
};

export function normalizeMediaAction(action) {
  const a = String(action || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (a === 'set_volume' || a === 'play' || a === 'pause' || Object.hasOwn(MEDIA_KEYS, a)) return a;
  for (const [name, aliases] of Object.entries(MEDIA_ALIASES)) if (aliases.includes(a)) return name;
  return a;
}

export function makeMediaTools({ ps = runPs } = {}) {
  return {
    media: {
      check(a) {
        a.action = normalizeMediaAction(a.action);
        if (a.level !== undefined && typeof a.level === 'string' && /^\d+%?$/.test(a.level.trim())) a.level = parseInt(a.level, 10);
        const ok = ['set_volume', 'play', 'pause'].includes(a.action) || Object.hasOwn(MEDIA_KEYS, a.action);
        if (!ok) throw new Error(`media needs "action": one of play, pause, ${[...Object.keys(MEDIA_KEYS), 'set_volume'].join(', ')}`);
        if (a.action === 'set_volume' && !(Number.isInteger(a.level) && a.level >= 0 && a.level <= 100)) {
          throw new Error('set_volume needs a "level" from 0 to 100');
        }
        if (a.steps !== undefined && !(Number.isInteger(a.steps) && a.steps >= 1 && a.steps <= 25)) {
          throw new Error('"steps" must be a whole number from 1 to 25');
        }
      },
      describe(a) {
        if (a.action === 'set_volume') return `Set the volume to ${a.level}%`;
        const times = a.steps && a.action.startsWith('volume') ? ` (${a.steps} steps)` : '';
        return MEDIA_WORDS[a.action] + times;
      },
      async run(a) {
        if (a.action === 'play' || a.action === 'pause') {
          const r = await ps(MEDIA_SESSION, { ULTRON_ARG_ACTION: a.action });
          const info = parseJsonLine(r.stdout);
          if (!info) return { ok: false, error: 'Windows media controls did not answer. ' + (r.stderr || '').slice(0, 300) };
          if (a.action === 'play' && !info.current) return { ok: false, error: 'Nothing is open to play. Open a song or video first.' };
          const what = info.current ? `${info.current.title || 'untitled'} (${appName(info.current.app)})` : 'nothing';
          return { ok: true, result: info.done, nowPlaying: what };
        }
        if (a.action === 'set_volume') return ps(SET_VOLUME, { ULTRON_ARG_LEVEL: String(a.level) });
        const times = a.action.startsWith('volume') ? (a.steps || 5) : 1;  // each volume key step is 2%
        return ps(PRESS_MEDIA_KEY, { ULTRON_ARG_KEY: String(MEDIA_KEYS[a.action]), ULTRON_ARG_TIMES: String(times) });
      },
    },
    now_playing: {
      describe: () => 'Check what song or video is playing right now',
      async run() {
        const r = await ps(MEDIA_SESSION, { ULTRON_ARG_ACTION: 'status' });
        const info = parseJsonLine(r.stdout);
        if (!info) return { ok: false, error: 'Windows media controls did not answer. ' + (r.stderr || '').slice(0, 300) };
        const players = (info.sessions || []).map(x => ({ app: appName(x.app), status: x.status, title: x.title, artist: x.artist || undefined }));
        return { ok: true, players: players.length ? players : 'Nothing is playing or paused right now.' };
      },
    },
    close_app: {
      check(a) {
        if (typeof a.name !== 'string' || a.name.trim().length < 2) throw new Error('close_app needs {"name": "WhatsApp"}');
      },
      describe: a => `Close the app "${a.name.trim()}" (like clicking its X, so it can ask to save your work)`,
      async run(a) {
        const r = await ps(CLOSE_APP, { ULTRON_ARG_NAME: a.name.trim() });
        if (r.stdout === 'NOT_RUNNING') return { ok: false, error: `No open window matches "${a.name.trim()}".` };
        return r;
      },
    },
  };
}

// ---------- Files ----------

const SKIP_DIRS = new Set(['node_modules', '.git', '.venv', '.venv-voice', '__pycache__', 'AppData', '$RECYCLE.BIN']);
const STOP_WORDS = new Set(['the', 'a', 'an', 'my', 'file', 'files', 'document', 'open', 'find', 'called', 'named', 'of', 'for']);
// Opening one of these would run a program, so open_file refuses them.
const BLOCKED_EXT = new Set(['.exe', '.bat', '.cmd', '.com', '.ps1', '.psm1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh',
  '.msi', '.msp', '.scr', '.lnk', '.url', '.reg', '.hta', '.cpl', '.jar', '.py', '.pyw', '.appref-ms', '.application']);
const TYPE_WORDS = { pdf: ['.pdf'], word: ['.doc', '.docx'], doc: ['.doc', '.docx'], docx: ['.docx'], excel: ['.xls', '.xlsx', '.csv'],
  sheet: ['.xls', '.xlsx', '.csv'], ppt: ['.ppt', '.pptx'], powerpoint: ['.ppt', '.pptx'], slides: ['.ppt', '.pptx'],
  image: ['.png', '.jpg', '.jpeg', '.gif', '.webp'], photo: ['.png', '.jpg', '.jpeg', '.heic'], video: ['.mp4', '.mkv', '.mov', '.avi'],
  song: ['.mp3', '.m4a', '.wav', '.flac'], txt: ['.txt'], zip: ['.zip', '.rar', '.7z'] };

export function defaultSearchRoots(home = os.homedir()) {
  if (process.env.ULTRON_SEARCH_DIRS) return process.env.ULTRON_SEARCH_DIRS.split(';').filter(Boolean);
  const names = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music'];
  return [...names.map(n => path.join(home, n)), ...names.slice(0, 2).map(n => path.join(home, 'OneDrive', n))];
}

const words = s => String(s).toLowerCase().replace(/\.[a-z0-9]{1,5}$/, '').split(/[^a-z0-9]+/).filter(Boolean);

// "the AI study planner pdf" -> { terms: ['ai','study','planner'], exts: ['.pdf'] }
export function parseQuery(query) {
  const exts = [];
  const terms = [];
  for (const w of String(query).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    if (TYPE_WORDS[w]) exts.push(...TYPE_WORDS[w]);
    else if (!STOP_WORDS.has(w)) terms.push(w);
  }
  return { terms, exts };
}

export function scoreName(fileName, { terms, exts }) {
  const ext = path.extname(fileName).toLowerCase();
  if (exts.length && !exts.includes(ext)) return 0;
  if (!terms.length) return exts.length ? 0.5 : 0;
  const have = words(fileName);
  const joined = have.join('');
  const hits = terms.filter(t => have.some(w => w === t || (t.length >= 3 && w.startsWith(t))) || (t.length >= 4 && joined.includes(t))).length;
  return hits / terms.length;
}

export async function findFiles(query, { roots = defaultSearchRoots(), maxResults = 8, maxDirs = 4000, maxDepth = 6 } = {}) {
  const q = parseQuery(query);
  const found = [];
  let dirs = 0;
  async function walk(dir, depth) {
    if (depth > maxDepth || dirs >= maxDirs) return;
    dirs++;
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) await walk(full, depth + 1);
      } else if (e.isFile()) {
        const score = scoreName(e.name, q);
        if (score >= 0.6) {
          try {
            const st = await fs.stat(full);
            found.push({ path: full, name: e.name, score, modified: st.mtime.toISOString().slice(0, 10), sizeKB: Math.round(st.size / 1024) });
          } catch {}
        }
      }
    }
  }
  const seen = new Set();
  for (const root of roots) {
    const real = path.resolve(root);
    if (seen.has(real.toLowerCase())) continue;
    seen.add(real.toLowerCase());
    await walk(real, 0);
  }
  found.sort((a, b) => b.score - a.score || b.modified.localeCompare(a.modified));
  return { results: found.slice(0, maxResults), total: found.length, searchedFolders: dirs, limited: dirs >= maxDirs };
}

const OPEN_FILE = `Start-Process -FilePath $env:ULTRON_ARG_PATH; "opened"`;

export function makeFileFinderTools({ ps = runPs, roots = defaultSearchRoots() } = {}) {
  const insideRoots = p => {
    const full = path.resolve(p).toLowerCase();
    return roots.some(r => {
      const base = path.resolve(r).toLowerCase();
      return full === base || full.startsWith(base + path.sep);
    });
  };
  return {
    find_files: {
      check(a) {
        if (!parseQuery(a.query || '').terms.length && !parseQuery(a.query || '').exts.length) {
          throw new Error('find_files needs {"query": "words from the file name"}');
        }
      },
      describe: a => `Search your Desktop, Documents, Downloads, Pictures, Videos and Music for files named like "${a.query}"`,
      async run(a) {
        const r = await findFiles(a.query, { roots });
        return { ok: true, ...r, note: r.results.length ? 'Pick the best match and open it with open_file using its exact path, or ask the user if several fit.' : 'Nothing matched. Ask the user for other words from the name.' };
      },
    },
    open_file: {
      async check(a) {
        if (typeof a.path !== 'string' || !path.isAbsolute(a.path)) throw new Error('open_file needs the exact "path" from find_files');
        if (BLOCKED_EXT.has(path.extname(a.path).toLowerCase())) throw new Error('That file is a program or script. Ultron does not open those; the user can open it themselves.');
        if (!insideRoots(a.path)) throw new Error('Ultron only opens files inside Desktop, Documents, Downloads, Pictures, Videos and Music.');
        const st = await fs.stat(a.path).catch(() => null);
        if (!st || !st.isFile()) throw new Error('That file does not exist. Use find_files first.');
      },
      describe: a => `Open this file with its usual app:\n${a.path}`,
      run: a => ps(OPEN_FILE, { ULTRON_ARG_PATH: a.path }),
    },
  };
}
