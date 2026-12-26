# Trust5 benchmark (20 fixed tasks)

Use the same 20 tasks every time. Do not edit the list between runs.

`bench/tasks.json` holds the tasks: fill a form, compare prices, book a slot,
find a key, read a page and a multi-tab task. Each task has a `startUrl` and a
`prompt`. Some real sites block bots or ask for login. A blocked task counts
as a failure.

## How to run it

1. Start Trust5 (helper and extension). Reload the unpacked extension at
   `chrome://extensions` if you installed a new build.
2. For each task in `bench/tasks.json`:
   - Open the task `startUrl` in Chrome.
   - Open the Trust5 side panel on that tab.
   - Send the task `prompt`, word for word.
   - Check the result against `doneWhen`.
3. Pull the helper's run records to a file:
   `node tools/bench.mjs fetch --out bench/runs.json`
4. Score the run:
   `node tools/bench.mjs report --runs bench/runs.json --baseline bench/baseline.json`
   The first time, add `--save-baseline bench/baseline.json` to save the
   baseline. Later runs print the change against it.

The helper keeps the newest 50 finished runs. It keeps the newest run per task
for the report, matched by the exact prompt text. Do not run more than 50
extra tasks before scoring, or old benchmark runs drop out of the list.

## What it measures

- **Success rate**: successful tasks over all 20. Missing runs count as not
  successful. Success comes from your thumb when set, else the agent's
  `outcome.success`.
- **Steps**: the run's last saved step.
- **Seconds**: run end minus run start (or the saved time when unfinished).
- **Tokens**: tokens recorded in the run budget. The extension only reports
  tokens when the provider returns a usage count; a blank count is 0.

Do not claim a change is faster or better without these numbers from at
least two runs of the same task list.
