# Automation and pairing

## What can run on a schedule

The assistant (Buffy) cannot start itself or keep running after a chat turn.
This chat has no scheduler tool. A schedule set up here would not wake the
assistant to write code.

What you can schedule is a local check script:

```bash
npm run self-check
```

`tools/self-check.mjs` runs the unit tests, the Free-LLM Router tests and the
Companion tests. It writes the result to `logs/self-check.log`. It only
checks. It does not edit code, add features or call a model.

### Windows Task Scheduler

Run once per day at 09:00:

```powershell
schtasks /Create /TN "Trust5 self-check" /SC DAILY /ST 09:00 /TR "cmd /c cd /d C:\path\to\trust5 && npm run self-check"
```

### Linux or macOS cron

Run once per day at 09:00 (adjust the path):

```cron
0 9 * * * cd /path/to/trust5 && npm run self-check >/dev/null 2>&1
```

To make the assistant build again, open a new message in this chat and ask.
You can also ask for a batch of work in one message. Pairing agents work only
during a turn.

## Helper agents

- **Coding sub-agents** (`freebuff-projects-subagent`): separate workers that
  edit and test one independent part of the task at the same time. They share
  this folder and branch. Give each one a clear file area to avoid clashes.
- **Web researcher** (`researcher-web`): looks up licences, source details and
  provider facts that need many web searches.
- **Connected apps** (GitHub, Supabase): used only when you ask, for example
  to read issues or deploy. They are not coding agents.

## Current limits

- Browser click-through needs Chromium. `npm run test:browser` cannot run in
  this VM.
- Live free-provider calls need real provider keys.
- Windows desktop tests need a Windows machine.
- No autonomous loop is set up, and none can be set up from this chat.
