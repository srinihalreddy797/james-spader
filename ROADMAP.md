# Roadmap

Ultron stays approval-first and local: every action waits for a yes, and nothing leaves the PC
unless a feature below says so and you turn it on.

## Phase 1: reliable and smarter (done, testing on Windows)

- [x] Fake-results guard: replies that write their own "TOOL RESULT" or pack several steps are rejected and retried
- [x] Fast model for simple commands (`gemma3:4b`), big model (`gemma3:12b`) for everything else
- [x] Short-term context: follow-ups like "send that to Rahul too"
- [x] Memory of preferences in `memory.json` (remember / forget, both need approval)

## Phase 2: PC control

- [ ] Media: pause, next song, volume
- [ ] Find and open files: "open the AI study planner PDF"
- [ ] Routines: "study mode" runs a set of actions you define, approved once as a whole

## Phase 3: messages

- [ ] Read new WhatsApp messages aloud from chosen contacts (needs message previews in Windows notifications)
- [ ] "What did I miss?" summary
- [ ] Voice replies, with the usual "approve" step

## Phase 4: daily helpers

- [ ] Reminders and timers, spoken when due (needs Ultron running in the background)
- [ ] Morning brief: time, messages, and optionally weather and calendar

Open decision: weather and calendar need the internet. Planned as opt-in only.
