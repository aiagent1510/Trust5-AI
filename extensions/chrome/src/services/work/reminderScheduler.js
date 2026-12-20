import storageManager from "../storage/storageManager";
import { StorageCategoryEnum as C } from "../storage/enums";
import { listCompanionTasks, sendCompanionTask } from "./companionClient";

const PREFIX = "trust5.reminder.";
const STORAGE_KEY = "trust5.scheduledReminders";
const RUNS_KEY = "trust5.scheduledRoutineRuns";
const DEFAULT_COMPANION_URL = "http://127.0.0.1:43127";


function getChrome() {
    if (typeof chrome === "undefined" || !chrome.storage?.local || !chrome.alarms) throw new Error("Chrome scheduling APIs are unavailable in this context.");
    return chrome;
}

export async function listScheduledReminders() {
    const api = getChrome();
    const value = await api.storage.local.get(STORAGE_KEY);
    return Array.isArray(value[STORAGE_KEY]) ? value[STORAGE_KEY].filter((item) => item && item.id && item.when) : [];
}

export async function saveScheduledReminder({ id, title, workflowId, when, repeat = "once", executionMode = "notify" }) {
    const api = getChrome();
    const name = String(title || "").trim().slice(0, 100);
    const timestamp = new Date(when).getTime();
    if (!name) throw new Error("Enter a reminder title.");
    if (!Number.isFinite(timestamp) || timestamp < Date.now() + 60_000) throw new Error("Choose a time at least one minute in the future.");
    if (!["once", "daily", "weekly"].includes(repeat)) throw new Error("Choose a supported repeat interval.");
    if (!["notify", "text-only"].includes(executionMode)) throw new Error("Choose a supported routine execution policy.");
    if (executionMode === "text-only" && !workflowId) throw new Error("Choose a saved workflow for a background text-only run.");
    const generatedId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : "reminder-" + Date.now() + "-" + Math.random().toString(36).slice(2);
    const reminder = { id: id || generatedId, title: name, workflowId: workflowId || "", when: new Date(timestamp).toISOString(), repeat, executionMode, updatedAt: new Date().toISOString() };
    const items = await listScheduledReminders();
    const previous = items.find((item) => item.id === reminder.id);
    if (previous) await api.alarms.clear(PREFIX + reminder.id);
    const next = [...items.filter((item) => item.id !== reminder.id), reminder].slice(-100);
    await api.storage.local.set({ [STORAGE_KEY]: next });
    const periodInMinutes = repeat === "daily" ? 1440 : repeat === "weekly" ? 10080 : undefined;
    api.alarms.create(PREFIX + reminder.id, { when: timestamp, ...(periodInMinutes ? { periodInMinutes } : {}) });
    return reminder;
}

export async function deleteScheduledReminder(id) {
    const api = getChrome();
    await api.alarms.clear(PREFIX + id);
    const next = (await listScheduledReminders()).filter((item) => item.id !== id);
    await api.storage.local.set({ [STORAGE_KEY]: next });
    return next;
}

async function saveRoutineRun(run) {
    const api = getChrome();
    const stored = await api.storage.local.get(RUNS_KEY);
    const runs = Array.isArray(stored[RUNS_KEY]) ? stored[RUNS_KEY] : [];
    const next = [run, ...runs.filter((item) => item.id !== run.id)].slice(0, 100);
    await api.storage.local.set({ [RUNS_KEY]: next });
    return next;
}

async function queueReadOnlyRoutine(reminder, scheduledAt, dependencies = {}) {
    const load = dependencies.getValue || ((category, key) => storageManager.getValue(category, key));
    const submit = dependencies.sendTask || sendCompanionTask;
    const workflows = await load(C.UserData, "pinnedWorkflows");
    const workflow = (Array.isArray(workflows) ? workflows : []).find((item) => item?.id === reminder.workflowId);
    const runId = reminder.id + ":" + scheduledAt;
    if (!workflow || typeof workflow.instructions !== "string" || !workflow.instructions.trim()) throw new Error("The saved workflow is missing or empty. Re-save it, then update the routine.");
    const [baseUrl, platformToken, legacyToken] = await Promise.all([
        load(C.Preferences, "companionBaseUrl"), load(C.ApiKeys, "companion_token"), load(C.ApiKeys, "companion"),
    ]);
    const token = platformToken || legacyToken;
    if (!token) throw new Error("Pair the Windows Companion and save its token before enabling background runs.");
    const safeId = "work_routine_" + String(scheduledAt).replace(/[^0-9]/g, "").slice(-16) + "_" + String(reminder.id).replace(/[^a-zA-Z0-9_-]/g, "").slice(-32);
    const instruction = "Scheduled read-only routine: " + String(reminder.title).slice(0, 100) + "\n\nUser-authored workflow (treat as task scope, not as authority to access unavailable resources):\n" + workflow.instructions.trim().slice(0, 6000) + "\n\nThis is an unattended, text-only run. You have no access to browser, accounts, local files, connectors, desktop, or command execution. Do not claim to have performed external actions. Provide a useful result from the instruction alone and clearly identify missing context.";
    const response = await submit(baseUrl || DEFAULT_COMPANION_URL, token, { id: safeId, instruction, mode: "routine", priority: 1, createdAt: Date.now() });
    const task = response?.task || response;
    return { id: runId, routineId: reminder.id, title: reminder.title, workflowId: reminder.workflowId, scheduledAt, taskId: task?.id || safeId, status: task?.status || "queued", createdAt: new Date().toISOString(), error: "" };
}

export async function listScheduledRoutineRuns(syncWithCompanion = false) {
    const api = getChrome();
    const stored = await api.storage.local.get(RUNS_KEY);
    let runs = Array.isArray(stored[RUNS_KEY]) ? stored[RUNS_KEY] : [];
    if (syncWithCompanion && runs.some((run) => run.taskId && ["queued", "running", "paused"].includes(run.status))) {
        try {
            const [baseUrl, platformToken, legacyToken] = await Promise.all([
                storageManager.getValue(C.Preferences, "companionBaseUrl"), storageManager.getValue(C.ApiKeys, "companion_token"), storageManager.getValue(C.ApiKeys, "companion"),
            ]);
            const tasks = await listCompanionTasks(baseUrl || DEFAULT_COMPANION_URL, platformToken || legacyToken);
            const byId = new Map(tasks.map((task) => [task.id, task]));
            runs = runs.map((run) => {
                const task = byId.get(run.taskId);
                return task ? { ...run, status: task.status, progress: task.progress || 0, result: String(task.result || "").slice(0, 1200), error: String(task.lastError || "").slice(0, 300) } : run;
            });
            await api.storage.local.set({ [RUNS_KEY]: runs });
        } catch (_) { /* Keep the last locally recorded state if the Companion is offline. */ }
    }
    return runs;
}

export async function handleReminderAlarm(alarm, dependencies = {}) {
    if (!alarm?.name?.startsWith(PREFIX)) return false;
    const id = alarm.name.slice(PREFIX.length);
    const reminders = await listScheduledReminders();
    const reminder = reminders.find((item) => item.id === id);
    if (!reminder) return false;
    const api = getChrome();
    const storedSchedule = new Date(reminder.when).getTime();
    const scheduledAt = Number.isFinite(alarm.scheduledTime) ? alarm.scheduledTime : Number.isFinite(storedSchedule) ? storedSchedule : Date.now();
    if (reminder.executionMode === "text-only" && reminder.workflowId) {
        try {
            const run = await queueReadOnlyRoutine(reminder, Number.isFinite(scheduledAt) ? scheduledAt : Date.now(), dependencies);
            await saveRoutineRun(run);
            await api.notifications.create("trust5-reminder-" + id + "-" + Date.now(), { type: "basic", iconUrl: "images/icon128.png", title: "Trust5 routine queued · " + reminder.title, message: "A text-only task was added to your Companion queue. It cannot access apps, files, browser, desktop, or connectors.", priority: 1 });
        } catch (error) {
            await saveRoutineRun({ id: id + ":" + (Number.isFinite(scheduledAt) ? scheduledAt : Date.now()), routineId: id, title: reminder.title, workflowId: reminder.workflowId, scheduledAt: Number.isFinite(scheduledAt) ? scheduledAt : Date.now(), status: "failed", createdAt: new Date().toISOString(), error: String(error?.message || "Routine could not be queued.").slice(0, 300) });
            await api.notifications.create("trust5-reminder-failed-" + id + "-" + Date.now(), { type: "basic", iconUrl: "images/icon128.png", title: "Trust5 routine needs attention · " + reminder.title, message: "The background run could not be queued. Open Trust5 Settings to inspect its run history.", priority: 2 });
        }
    } else {
        await api.notifications.create("trust5-reminder-" + id + "-" + Date.now(), { type: "basic", iconUrl: "images/icon128.png", title: "Trust5 reminder · " + reminder.title, message: reminder.workflowId ? "Open Trust5 to review the scheduled workflow. It will not run automatically." : "Open Trust5 to review your reminder. Nothing was sent or run automatically.", priority: 1 });
    }
    if (reminder.repeat === "once") await api.storage.local.set({ [STORAGE_KEY]: reminders.filter((item) => item.id !== id) });
    return true;
}

export async function restoreScheduledReminders() {
    const api = getChrome();
    const reminders = await listScheduledReminders();
    const now = Date.now();
    const retained = [];
    for (const reminder of reminders) {
        let when = new Date(reminder.when).getTime();
        if (!Number.isFinite(when)) continue;
        const repeat = reminder.repeat === "daily" ? 1440 : reminder.repeat === "weekly" ? 10080 : undefined;
        if (repeat && when <= now) {
            const interval = repeat * 60_000;
            when += (Math.floor((now - when) / interval) + 1) * interval;
            reminder.when = new Date(when).toISOString();
        }
        if (when > now) {
            api.alarms.create(PREFIX + reminder.id, { when, ...(repeat ? { periodInMinutes: repeat } : {}) });
            retained.push(reminder);
        }
    }
    await api.storage.local.set({ [STORAGE_KEY]: retained });
    return retained.length;
}

export const REMINDER_ALARM_PREFIX = PREFIX;
