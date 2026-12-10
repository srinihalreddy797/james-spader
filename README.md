# Ultron Safe

A local assistant for Windows. It can read files and run PowerShell, but **every action waits for your approval** before it runs.

## Safety design

- **Approval for every action.** A tool runs only after you press Allow. If there is no decision, it is denied.
- **Local only.** The model runs through Ollama on this PC. The server listens on `127.0.0.1` only and rejects requests from other sites.
- **Limited file access.** `read_file` only reads inside the folder you start the app from (or `ULTRON_ROOT`).
- **No shell string building.** PowerShell commands go to `powershell.exe` as a single argument, with no profile loaded.
- **Bounded runs.** A turn stops after 12 steps and each tool has a 30-second timeout.

## What it can do

- Open apps (`open_app`, including Store apps like WhatsApp) and websites (`open_url`)
- Type text, press shortcuts, and click at screen positions
- Take a screenshot and look at it (needs a vision model such as `gemma3:12b`)
- Read files, list folders, run PowerShell

- Control media and volume ("pause", "play", "next song", "volume 30", "what's playing?"), and close apps
- Play music on YouTube ("play Arijit Singh songs"): the top video, then a YouTube Mix of similar songs
- Find and open your files ("open the AI study planner PDF") from Desktop, Documents, Downloads, Pictures, Videos and Music
- Run routines you save ("study mode"): one approval for all the listed steps, kept in `routines.json`
- Read new WhatsApp messages aloud from people you choose ("read Rahul's messages aloud"), answer
  "what did I miss?", and reply by voice ("reply: on my way"). Pause, resume, and quiet hours (23:00 to 07:00 by default)
- Reminders and timers ("remind me at 6 pm to call Mom", "set a 10 minute timer"), said aloud and shown as a Windows notification
- A morning brief ("good morning"): date, reminders, messages since the last brief, and weather if you tell it your city
- Remember things you tell it ("remember I call my mom Amma") in `memory.json`, and forget them on request
- Follow up on the last few messages ("send that to Rahul too")

Each of these shows an Allow / Deny card first. Typed text and app names reach PowerShell as data, never as code.

## Setup (Windows)

1. Install [Node.js 20+](https://nodejs.org) and [Ollama](https://ollama.com), then run `ollama pull gemma3:12b`.
2. In PowerShell, from this folder:

   ```powershell
   npm test
   npm start
   ```

3. Open http://127.0.0.1:7878 in Chrome or Edge. Type, or use the mic button.

Short commands like "open chrome" use the fast model `gemma3:4b` if it is installed
(`ollama pull gemma3:4b`); everything else uses `gemma3:12b`. Change them with `$env:ULTRON_MODEL` and
`$env:ULTRON_FAST_MODEL` before `npm start`, or set `$env:ULTRON_FAST_MODEL = "off"` to always use the big model.
Replies where the model invents a tool result are rejected and asked again, so you never see them.

See [ROADMAP.md](ROADMAP.md) for what's next.

## Limits

- Speech input uses the browser's built-in recognizer, which may send audio to the browser vendor. That is the browser's behavior, not this app's.
- Built-in approval is per action. It does not remember "always allow".

## Voice assistant (use it from any window)

Needs the voice setup (`.venv-voice`, `voice\sample.wav`) and three windows:

```powershell
npm start                                              # window 1: the assistant
.\.venv-voice\Scripts\python voice\speak_server.py      # window 2: your voice
.\.venv-voice\Scripts\python voice\assistant.py         # window 3: hotkey + listening
```

Press **Ctrl+Alt+7** in any app (change it with `$env:ULTRON_HOTKEY = "U"` for Ctrl+Alt+U), wait for the beep, and speak. Replies are spoken aloud.
For an action, it reads the action and you say **"approve"** or **"deny"**. Only "approve" or "allow"
approves; "yes", silence, or anything unclear counts as deny, and any "no"/"don't"/"deny" wins.
Speech recognition runs locally with faster-whisper.

## Run it as an app (no terminal windows)

Once the voice setup is done, run this once from the project folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\install-app.ps1
```

It puts an **Ultron** icon on your Desktop and starts Ultron when you sign in to Windows
(add `-NoAutoStart` to skip that, or `-Remove` to undo). Ultron then runs in the background with an
icon next to the clock: click it to talk, or right-click for the chat page, logs, and Quit.
Logs are in the `logs` folder.

## Messages, reminders and the brief: what they need

- **Messages** are read from Windows' own notification list, so WhatsApp Desktop must be signed in with
  notifications on and **message previews shown**. Messages you dismissed, or from muted chats, aren't seen.
  Ultron only reads that list; it never changes it.
- **Reminders** only fire while the chat server (`npm start`) is running. Ones that came due while it was off
  are said when it starts again, if they're less than a day old.
- New messages and reminders are spoken by the chat page (untick "Announce…" there) or by the voice assistant
  (`$env:ULTRON_ANNOUNCE = "off"` to stop it). Use one or the other, so nothing is said twice.
- Settings live in `settings.json` and reminders in `reminders.json`. Neither is pushed to GitHub.
