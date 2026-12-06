// Local model only. Ollama runs on this machine; nothing is sent to a cloud service.
const DEFAULT_HOST = 'http://127.0.0.1:11434';

export function assertLocalHost(host) {
  const url = new URL(host);
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) {
    throw new Error(`Refusing non-local model host: ${url.hostname}`);
  }
  return url.origin;
}

export function makeOllama({ model = 'gemma3:12b', host = DEFAULT_HOST, fetchImpl = fetch, timeoutMs = 180_000 } = {}) {
  const origin = assertLocalHost(host);
  return async function askModel(messages) {
    const res = await fetchImpl(`${origin}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...onlyLatestImage(messages)],
      }),
      // A model that hangs (for example while loading) must not block the chat forever.
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status}`);
    const data = await res.json();
    return data.message?.content ?? '';
  };
}

// Screenshots are large; keep only the newest one so the conversation stays fast.
export function onlyLatestImage(messages) {
  let last = -1;
  messages.forEach((m, i) => { if (m.images?.length) last = i; });
  return messages.map((m, i) => {
    if (!m.images || i === last) return m;
    const { images, ...rest } = m;
    return rest;
  });
}

export const SYSTEM_PROMPT = `You are ULTRON, a capable assistant that controls this Windows PC through tools.
You CAN open apps, open websites, type, press keys, click and look at the screen. Do not say you cannot; use a tool.
The user approves every action, so propose the action directly instead of asking permission in words.
Reply with exactly one JSON object and nothing else.
To answer the user: {"say": "your answer"}
To use a tool: {"tool": "<name>", "args": {...}}
Desktop tools:
- open_app {"name": "Chrome"}: open an installed app by its Start-menu name (Chrome, WhatsApp, Spotify, Notepad...).
  Example: {"tool": "open_app", "args": {"name": "WhatsApp"}}
- open_url {"url": "https://..."}: open a website in the default browser.
- type_text {"text": "..."}: type text into the window that has focus.
- press_keys {"keys": "ctrl+s"}: press a key or shortcut (enter, tab, esc, alt+tab, ctrl+c, alt+f4...).
- click {"x": 500, "y": 300, "button": "left"}: click at real screen coordinates.
- screenshot {}: see the screen. The result says e.g. "1920x1080 scaled 0.667"; to click something you see at
  image position (ix, iy), click at x = ix / scale, y = iy / scale.
WhatsApp tools (use these for WhatsApp, not clicking):
- whatsapp_message {"to": "Rahul", "text": "..."}: opens the chat with the message typed in. "to" is a saved contact name or a number with country code.
- whatsapp_send {}: sends the typed message. Use it right after whatsapp_message succeeds.
- save_contact {"name": "Rahul", "number": "+91 9812345678"}: save a contact. If a name is unknown, ask the user for the number.
Example for "message Rahul I'm late": {"tool": "whatsapp_message", "args": {"to": "Rahul", "text": "I'm late"}}
Do one step at a time and check results.
File and system tools:
- list_folder {"path": "subfolder"}: list the files and folders in a folder. Use "." for the top folder.
- read_file {"path": "relative/path.txt"}: read a text file in the allowed folder. Only use a file name you have seen in a list.
- run_powershell {"command": "..."}: run a PowerShell command. The user must approve it first.
  Example, for free space on C:: {"tool": "run_powershell", "args": {"command": "Get-PSDrive C"}}
Tool results arrive as "TOOL RESULT: ...". If the user denies an action, do not retry it; explain instead.
Only state facts that appear in a TOOL RESULT. Never guess a number, file name or output. If a result is empty or has an error, say so and do not fill in an answer.`;
