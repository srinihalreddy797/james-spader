// Routines: a named list of steps ("study mode" = close WhatsApp, open Notepad, pause music).
// Stored in routines.json on this PC (git-ignored). Running one is approved ONCE for the whole
// routine, and the approval card lists every step, so the user sees exactly what will happen.
import fs from 'node:fs/promises';

const MAX_STEPS = 12;
// Steps that must stay individually approved, and routines inside routines (to avoid loops).
const NOT_IN_ROUTINES = new Set(['run_routine', 'save_routine', 'delete_routine', 'whatsapp_send', 'run_powershell',
  'remember', 'forget', 'save_contact', 'click', 'type_text', 'press_keys']);

export function makeRoutines({ file, getTools }) {
  async function load() {
    try {
      const data = JSON.parse(await fs.readFile(file, 'utf8'));
      return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  }
  const key = name => String(name || '').trim().toLowerCase();
  const find = (all, name) => Object.keys(all).find(k => k.toLowerCase() === key(name));

  // Checks every step against the real tools, so a broken routine is caught before approval.
  async function validate(steps) {
    if (!Array.isArray(steps) || !steps.length) throw new Error('A routine needs a list of steps');
    if (steps.length > MAX_STEPS) throw new Error(`A routine can have at most ${MAX_STEPS} steps`);
    const tools = getTools();
    const lines = [];
    for (const [i, step] of steps.entries()) {
      const tool = tools[step?.tool];
      if (!tool) throw new Error(`Step ${i + 1}: unknown tool "${step?.tool}"`);
      if (NOT_IN_ROUTINES.has(step.tool)) throw new Error(`Step ${i + 1}: "${step.tool}" can't be part of a routine; it needs its own approval each time`);
      const args = step.args && typeof step.args === 'object' ? step.args : {};
      if (typeof tool.check === 'function') {
        try { await tool.check(args); } catch (err) { throw new Error(`Step ${i + 1} (${step.tool}): ${err.message}`); }
      }
      lines.push(`${i + 1}. ${tool.describe(args).split('\n')[0]}`);
    }
    return lines;
  }

  const pending = new Map();  // args -> { name, steps, lines }, resolved in check() for the card

  const tools = {
    run_routine: {
      async check(a) {
        const all = await load();
        const name = find(all, a.name);
        if (!name) {
          const names = Object.keys(all);
          throw new Error(`No routine named "${a.name}". ${names.length ? 'Saved routines: ' + names.join(', ') : 'No routines saved yet.'}`);
        }
        const steps = all[name];
        pending.set(a, { name, steps, lines: await validate(steps) });
      },
      describe(a) {
        const r = pending.get(a);
        return `Run the routine "${r.name}" (${r.steps.length} steps, approved together):\n${r.lines.join('\n')}`;
      },
      async run(a) {
        const r = pending.get(a);
        pending.delete(a);
        const tools = getTools();
        const results = [];
        for (const [i, step] of r.steps.entries()) {
          const args = step.args && typeof step.args === 'object' ? step.args : {};
          try {
            const tool = tools[step.tool];
            if (typeof tool.check === 'function') await tool.check(args);
            const out = await tool.run(args);
            results.push({ step: i + 1, tool: step.tool, ok: out?.ok !== false, ...(out?.error ? { error: out.error } : {}) });
          } catch (err) {
            results.push({ step: i + 1, tool: step.tool, ok: false, error: err.message });
          }
        }
        return { ok: results.every(x => x.ok), routine: r.name, results };
      },
    },
    save_routine: {
      async check(a) {
        if (!key(a.name) || a.name.length > 40) throw new Error('save_routine needs a short "name" and a list of "steps"');
        pending.set(a, { lines: await validate(a.steps) });
      },
      describe: a => `Save the routine "${a.name.trim()}" with these steps:\n${pending.get(a).lines.join('\n')}`,
      async run(a) {
        pending.delete(a);
        const all = await load();
        const existing = find(all, a.name);
        if (existing) delete all[existing];
        all[a.name.trim()] = a.steps.map(s => ({ tool: s.tool, args: s.args || {} }));
        await fs.writeFile(file, JSON.stringify(all, null, 2));
        return { ok: true, saved: a.name.trim(), replaced: Boolean(existing) };
      },
    },
    delete_routine: {
      async check(a) {
        if (!find(await load(), a.name)) throw new Error(`No routine named "${a.name}"`);
      },
      describe: a => `Delete the routine "${a.name}"`,
      async run(a) {
        const all = await load();
        delete all[find(all, a.name)];
        await fs.writeFile(file, JSON.stringify(all, null, 2));
        return { ok: true, deleted: a.name };
      },
    },
  };

  async function promptBlock() {
    const names = Object.keys(await load());
    return names.length ? `\nSaved routines (run with run_routine): ${names.join(', ')}` : '';
  }

  return { tools, load, promptBlock };
}
