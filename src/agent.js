// The agent loop. It asks the model for the next step, and every tool call must be
// approved by the user before it runs. Nothing here touches the OS directly.

const MAX_STEPS = 12;

// The model replies with one JSON object per step:
//   {"say": "text for the user"}                       -> final answer, ends the turn
//   {"tool": "name", "args": {...}}                    -> proposes a tool call
export function parseStep(text) {
  const match = String(text).match(/\{[\s\S]*\}/);
  if (!match) return { say: String(text).trim() };
  try {
    const obj = JSON.parse(match[0]);
    if (typeof obj.tool === 'string') return { tool: obj.tool, args: obj.args || {} };
    if (typeof obj.say === 'string') return { say: obj.say };
  } catch {}
  return { say: String(text).trim() };
}

// askModel(messages) -> string
// tools: { name: { description, run(args) } }
// approve({ tool, args }) -> Promise<boolean>   (the user's decision; default is deny)
// onEvent(event) for the UI log
export async function runTurn({ userText, history, askModel, tools, approve, onEvent = () => {} }) {
  const messages = [...history, { role: 'user', content: userText }];
  for (let step = 0; step < MAX_STEPS; step++) {
    const reply = await askModel(messages);
    const parsed = parseStep(reply);

    if (parsed.say !== undefined) {
      messages.push({ role: 'assistant', content: reply });
      onEvent({ type: 'say', text: parsed.say });
      return { answer: parsed.say, messages };
    }

    const tool = tools[parsed.tool];
    messages.push({ role: 'assistant', content: reply });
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
