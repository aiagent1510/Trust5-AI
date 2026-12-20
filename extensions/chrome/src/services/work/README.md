# Trust5 workflows and scheduled reminders

## Saved workflows

Workflows are user-authored prompt playbooks stored as `pinnedWorkflows` in the extension's local user-data storage. In chat, choose **Tools → Workflows → Use** to place a selected playbook into the composer. The user reviews and sends it manually. A workflow does not execute browser actions, call tools, or send prompts on its own.

## Scheduled reminders and text-only routines

Schedules use Chrome's `alarms` API and local extension storage. They support one-time, daily, and weekly timing. By default, a scheduled workflow only sends a notification asking the user to review and run it; nothing is submitted or executed.

Users may explicitly select **Run workflow as a background text-only task** for a saved workflow. On each alarm Trust5 submits that user-authored workflow to the paired Windows Companion's persistent task queue in the dedicated `routine` mode. That mode is enforced in Companion code and uses the text-only worker: no browser, files, connectors, desktop, tools, or command execution are provided. The configured Companion AI endpoint receives the workflow prompt, so do not schedule sensitive instructions. The Companion task history stores the result; Trust5 stores a local run record and can refresh its status/result from the Companion. A missing workflow or pairing is recorded as a failed run and shown by notification. The task does not send messages, purchase anything, modify accounts, or run arbitrary code.

Schedules are restored on extension install/startup, and missed repeating reminders advance to the next future occurrence. Browser alarm timing is best-effort and depends on Chrome being available. Runs require Chrome to deliver the alarm and the Companion to be running; this is not hosted/cloud execution.

MCP support is a separate, explicit user-driven feature. This initial version supports Streamable HTTP and Bearer tokens; it does not allow the model to invoke tools. See [MCP.md](./MCP.md) for the trust model and limitations.
