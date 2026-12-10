// A short feed of things Ultron should say without being asked: new messages and reminders.
// The chat page and the voice assistant read it through GET /api/announcements.
export function makeAnnouncer({ keep = 200 } = {}) {
  const items = [];
  let next = 0;
  return {
    add(kind, text, extra = {}) {
      const item = { n: next++, kind, text, time: new Date().toISOString(), ...extra };
      items.push(item);
      if (items.length > keep) items.shift();
      return item;
    },
    // Items numbered from `from` on. Without `from`, nothing old: just where to start.
    since(from) {
      if (from === undefined || from === null || Number.isNaN(from)) return { items: [], next };
      return { items: items.filter(i => i.n >= from), next };
    },
  };
}
