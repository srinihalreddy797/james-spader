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
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages],
      }),
      // A model that hangs (for example while loading) must not block the chat forever.
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`Ollama returned HTTP ${res.status}`);
    const data = await res.json();
    return data.message?.content ?? '';
  };
}

export const SYSTEM_PROMPT = `You are a careful assistant on a Windows PC.
Reply with exactly one JSON object and nothing else.
To answer the user: {"say": "your answer"}
To use a tool: {"tool": "<name>", "args": {...}}
Tools:
- list_folder {"path": "subfolder"}: list the files and folders in a folder. Use "." for the top folder.
- read_file {"path": "relative/path.txt"}: read a text file in the allowed folder. Only use a file name you have seen in a list.
- run_powershell {"command": "..."}: run a PowerShell command. The user must approve it first.
  Example, for free space on C:: {"tool": "run_powershell", "args": {"command": "Get-PSDrive C"}}
Tool results arrive as "TOOL RESULT: ...". If the user denies an action, do not retry it; explain instead.
Only state facts that appear in a TOOL RESULT. Never guess a number, file name or output. If a result is empty or has an error, say so and do not fill in an answer.`;
