# Trust5 workflows and scheduled reminders

## Saved workflows

Workflows are user-authored prompt playbooks stored as `pinnedWorkflows` in the extension's local user-data storage. In chat, choose **Tools → Workflows → Use** to place a selected playbook into the composer. The user reviews and sends it manually. A workflow does not execute browser actions, call tools, or send prompts on its own.

## Scheduled reminders

Reminders use Chrome's `alarms` API and local extension storage. They support one-time, daily, and weekly schedules. At the scheduled time Trust5 shows a Chrome notification asking the user to open the extension and review the reminder. It does not send the workflow, call an AI provider, or execute background actions. Schedules are restored on extension install/startup, and missed repeating reminders advance to the next future occurrence. Browser alarm timing is best-effort and depends on Chrome being available.

MCP remote tool execution and unattended agent workflows are intentionally not included. Before those are added, they need a separate trust model, clear argument preview, explicit per-action approval, and bounded execution.
