# Ultron Safe

A local assistant for Windows. It can read files and run PowerShell, but **every action waits for your approval** before it runs.

## Safety design

- **Approval for every action.** A tool runs only after you press Allow. If there is no decision, it is denied.
- **Local only.** The model runs through Ollama on this PC. The server listens on `127.0.0.1` only and rejects requests from other sites.
- **Limited file access.** `read_file` only reads inside the folder you start the app from (or `ULTRON_ROOT`).
- **No shell string building.** PowerShell commands go to `powershell.exe` as a single argument, with no profile loaded.
- **Bounded runs.** A turn stops after 8 steps and each tool has a 30-second timeout.

This is a first version. It does not click the mouse, type into apps, or see the screen. Those are the riskiest parts and should be added one at a time with their own approval.

## Setup (Windows)

1. Install [Node.js 20+](https://nodejs.org) and [Ollama](https://ollama.com), then run `ollama pull gemma3:12b`.
2. In PowerShell, from this folder:

   ```powershell
   npm test
   npm start
   ```

3. Open http://127.0.0.1:7878 in Chrome or Edge. Type, or use the mic button.

To use a different model: `$env:ULTRON_MODEL = "qwen2.5-coder:14b"` before `npm start`.

## Limits

- Speech input uses the browser's built-in recognizer, which may send audio to the browser vendor. That is the browser's behavior, not this app's.
- Built-in approval is per action. It does not remember "always allow".
