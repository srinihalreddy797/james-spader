// The agent loop. It asks the model for the next step, and every tool call must be
// approved by the user before it runs. Nothing here touches the OS directly.

const MAX_STEPS = 12;
const MAX_BAD_REPLIES = 2;

// Returns the first complete {...} object in the text and whatever follows it.
function firstJsonObject(text) {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      return { json: text.slice(start, i + 1), before: text.slice(0, start), after: text.slice(i + 1) };
    }
  }
  return null;
}

// The model must reply with one JSON object per step:
//   {"say": "text for the user"}       -> final answer, ends the turn
//   {"tool": "name", "args": {...}}    -> proposes a tool call
// A reply that writes its own "TOOL RESULT", or packs several steps into one, is rejected:
// that is how a model invents results that no tool ever returned.
export function parseStep(text) {
  // Models often wrap their JSON in a markdown code block (```json ... ```); that is fine.
  const raw = String(text ?? '').trim().replace(/^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?\s*```$/, '$1');
  if (/TOOL\s*RESULT/i.test(raw)) {
    return { bad: 'You wrote "TOOL RESULT" yourself. Only the system writes tool results. Never invent them.' };
  }
  const found = firstJsonObject(raw);
  if (!found) return raw.trim() ? { say: raw.trim() } : { bad: 'Your reply was empty.' };
  if (found.before.trim() || found.after.trim()) {
    return { bad: 'Reply with exactly one JSON object and nothing before or after it. Do one step at a time.' };
  }
  try {
    const obj = JSON.parse(found.json);
    if (typeof obj.tool === 'string') return { tool: obj.tool, args: obj.args && typeof obj.args === 'object' ? obj.args : {} };
    if (typeof obj.say === 'string' && obj.say.trim()) return { say: obj.say.trim() };
  } catch {}
  return { bad: 'Your reply was not valid. Use {"say": "..."} or {"tool": "...", "args": {...}}.' };
}

// askModel(messages, { retry }) -> string   (retry is true after a rejected reply)
// tools: { name: { check?(args), describe(args), run(args) } }
// approve({ tool, args, description }) -> Promise<boolean>   (the user's decision; default is deny)
// onEvent(event) for the UI log
export async function runTurn({ userText, history, askModel, tools, approve, onEvent = () => {} }) {
  const messages = [...history, { role: 'user', content: userText }];
  let badReplies = 0;
  for (let step = 0; step < MAX_STEPS; step++) {
    const reply = await askModel(messages, { retry: badReplies > 0 });
    const parsed = parseStep(reply);

    if (parsed.bad) {
      // Rejected replies never reach the user. The model is told why and asked again.
      badReplies++;
      onEvent({ type: 'error', text: `Rejected a bad model reply (${parsed.bad}) Asking again.`, reply: String(reply).slice(0, 300) });
      if (badReplies > MAX_BAD_REPLIES) {
        const answer = "Sorry, I couldn't get a reliable answer for that. Please try asking again.";
        onEvent({ type: 'say', text: answer });
        return { answer, messages };
      }
      messages.push({ role: 'assistant', content: String(reply).slice(0, 500) });
      messages.push({ role: 'user', content: `REJECTED: ${parsed.bad}` });
      continue;
    }

    if (parsed.say !== undefined) {
      messages.push({ role: 'assistant', content: JSON.stringify({ say: parsed.say }) });
      onEvent({ type: 'say', text: parsed.say });
      return { answer: parsed.say, messages };
    }

    const tool = tools[parsed.tool];
    messages.push({ role: 'assistant', content: JSON.stringify({ tool: parsed.tool, args: parsed.args }) });
    if (!tool) {
      const note = `Unknown tool "${parsed.tool}".`;
      messages.push({ role: 'user', content: `TOOL RESULT: ${note}` });
      onEvent({ type: 'error', text: note });
      continue;
    }

    // Reject bad arguments before asking the user, so no approval card appears for an empty action.
    try {
      if (typeof tool.check === 'function') await tool.check(parsed.args);
    } catch (err) {
      messages.push({ role: 'user', content: `TOOL RESULT: ${JSON.stringify({ ok: false, error: err.message })}` });
      onEvent({ type: 'error', text: err.message });
      continue;
    }

    const request = { tool: parsed.tool, args: parsed.args, description: tool.describe(parsed.args) };
    onEvent({ type: 'proposed', ...request });
    // No approval handler means no permission: the default is always deny.
    const allowed = typeof approve === 'function' ? await approve(request) === true : false;
    if (!allowed) {
      messages.push({ role: 'user', content: 'TOOL RESULT: The user denied this action.' });
      onEvent({ type: 'denied', ...request });
      continue;
    }

    let result;
    try {
      result = await tool.run(parsed.args);
    } catch (err) {
      result = { ok: false, error: err.message };
    }
    // A screenshot goes to the model as an image (Ollama's "images" field), not as text.
    const { image, ...rest } = result && typeof result === 'object' ? result : { value: result };
    const text = JSON.stringify(rest).slice(0, 4000);
    const message = { role: 'user', content: `TOOL RESULT: ${text}${image ? ' (screenshot attached)' : ''}` };
    if (image) message.images = [image];
    messages.push(message);
    onEvent({ type: 'result', tool: parsed.tool, result: image ? { ...rest, screenshot: true } : rest });
  }
  const answer = 'Stopped: too many steps without a final answer.';
  onEvent({ type: 'say', text: answer });
  return { answer, messages };
}

// Keeps the conversation short enough to stay fast: at most `max` messages, starting at one
// of the user's own messages, with screenshots removed (they are only useful once).
export function trimHistory(messages, max = 24) {
  let start = Math.max(0, messages.length - max);
  while (start < messages.length && !isUserMessage(messages[start])) start++;
  return messages.slice(start).map(m => {
    if (!m.images) return m;
    const { images, ...rest } = m;
    return rest;
  });
}

export function isUserMessage(m) {
  return m.role === 'user' && !/^(TOOL RESULT|REJECTED):/.test(m.content);
}
