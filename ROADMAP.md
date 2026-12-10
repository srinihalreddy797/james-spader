# Roadmap

Ultron stays approval-first and local: every action waits for a yes, and nothing leaves the PC
unless a feature below says so and you turn it on.

## Phase 1: reliable and smarter (done, testing on Windows)

- [x] Fake-results guard: replies that write their own "TOOL RESULT" or pack several steps are rejected and retried
- [x] Fast model for simple commands (`gemma3:4b`), big model (`gemma3:12b`) for everything else
- [x] Short-term context: follow-ups like "send that to Rahul too"
- [x] Memory of preferences in `memory.json` (remember / forget, both need approval)

## Phase 2: PC control (done, testing on Windows)

- [x] Media: play/pause, next, previous, mute, volume up/down, set volume to an exact level
- [x] Close apps (like clicking X, so unsaved work can be saved)
- [x] Find and open files: "open the AI study planner PDF" (programs and scripts are never opened)
- [x] Routines in `routines.json`: "study mode" runs its steps after one approval that lists them all

## Phase 3: messages (done, testing on Windows)

- [x] Read new WhatsApp messages aloud from chosen contacts (from Windows' own notification list)
- [x] "What did I miss?" from recent WhatsApp notifications
- [x] Voice replies: "reply: on my way" answers the last person read out, with the usual approvals
- [x] Pause, resume and quiet hours for reading messages

## Phase 4: daily helpers (done, testing on Windows)

- [x] Reminders and timers, said aloud and shown as a Windows notification; missed ones said at start
- [x] Morning brief: date, today's reminders, messages from your contacts since the last brief
- [x] Weather in the brief, opt-in by city (Open-Meteo; only the city name is sent)
- [ ] Calendar: not included, because Google or Outlook calendars need an account sign-in

## Ideas for later

- Skip the approval card for harmless actions (pause, volume, what's playing), if you want that
- Telugu or Hindi voice commands
