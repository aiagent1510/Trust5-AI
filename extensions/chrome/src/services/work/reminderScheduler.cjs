"use strict";

// Local scheduled reminders (routines) with a bounded run log, pause/resume,
// missed-run counting and one automatic retry. Chrome alarms fire while the
// browser is open; reminders never run external actions by themselves.
// Run-log rules live in ./routines.cjs so they are unit-tested in Node.

const routines = require("./routines.cjs");

const PREFIX = "trust5.reminder.";
const RETRY_MARK = "retry.";
const STORAGE_KEY = "trust5.scheduledReminders";
const RUN_LOG_KEY = "trust5.routineLog.v1";

function getChrome() {
    if (typeof chrome === "undefined" || !chrome.storage?.local || !chrome.alarms) throw new Error("Chrome scheduling APIs are unavailable in this context.");
    return chrome;
}

async function readStored(key, fallback) {
    const api = getChrome();
    const value = await api.storage.local.get(key);
    return value && value[key] !== undefined ? value[key] : fallback;
}

async function writeStored(key, value) {
    const api = getChrome();
    await api.storage.local.set({ [key]: value });
}

async function listScheduledReminders() {
    const value = await readStored(STORAGE_KEY, []);
    return Array.isArray(value) ? value.filter((item) => item && item.id && item.when) : [];
}

function repeatMinutes(repeat) {
    return repeat === "daily" ? 1440 : repeat === "weekly" ? 10080 : 0;
}

function nextWhen(reminder, now) {
    const repeat = repeatMinutes(reminder.repeat);
    let when = new Date(reminder.when).getTime();
    if (!Number.isFinite(when)) return null;
    if (repeat && when <= now) {
        const interval = repeat * 60_000;
        when += (Math.floor((now - when) / interval) + 1) * interval;
    }
    return when;
}

async function saveScheduledReminder({ id, title, workflowId, when, repeat = "once" }) {
    const api = getChrome();
    const name = String(title || "").trim().slice(0, 100);
    const timestamp = new Date(when).getTime();
    if (!name) throw new Error("Enter a reminder title.");
    if (!Number.isFinite(timestamp) || timestamp < Date.now() + 60_000) throw new Error("Choose a time at least one minute in the future.");
    if (!["once", "daily", "weekly"].includes(repeat)) throw new Error("Choose a supported repeat interval.");
    const generatedId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : "reminder-" + Date.now() + "-" + Math.random().toString(36).slice(2);
    const items = await listScheduledReminders();
    const previous = items.find((item) => item.id === (id || generatedId));
    const reminder = {
        id: id || generatedId,
        title: name,
        workflowId: workflowId || "",
        when: new Date(timestamp).toISOString(),
        repeat,
        paused: false,
        updatedAt: new Date().toISOString(),
        ...(previous && previous.lastRunAt ? { lastRunAt: previous.lastRunAt } : {}),
    };
    if (previous) await api.alarms.clear(PREFIX + reminder.id);
    const next = [...items.filter((item) => item.id !== reminder.id), reminder].slice(-100);
    await writeStored(STORAGE_KEY, next);
    const periodInMinutes = repeatMinutes(repeat) || undefined;
    api.alarms.create(PREFIX + reminder.id, { when: timestamp, ...(periodInMinutes ? { periodInMinutes } : {}) });
    return reminder;
}

async function deleteScheduledReminder(id) {
    const api = getChrome();
    await api.alarms.clear(PREFIX + id);
    await api.alarms.clear(PREFIX + RETRY_MARK + id);
    const next = (await listScheduledReminders()).filter((item) => item.id !== id);
    await writeStored(STORAGE_KEY, next);
    return next;
}

/** Pause one routine: its alarm is cleared and the row stays saved. */
async function pauseScheduledReminder(id) {
    const api = getChrome();
    const items = await listScheduledReminders();
    const index = items.findIndex((item) => item.id === id);
    if (index < 0) throw new Error("Reminder not found.");
    items[index] = { ...items[index], paused: true, updatedAt: new Date().toISOString() };
    await api.alarms.clear(PREFIX + id);
    await api.alarms.clear(PREFIX + RETRY_MARK + id);
    await writeStored(STORAGE_KEY, items);
    return items[index];
}

/** Resume one paused routine and schedule its next fire time. */
async function resumeScheduledReminder(id) {
    const api = getChrome();
    const items = await listScheduledReminders();
    const index = items.findIndex((item) => item.id === id);
    if (index < 0) throw new Error("Reminder not found.");
    const now = Date.now();
    const when = nextWhen(items[index], now);
    if (!when) throw new Error("This reminder has an invalid time.");
    const repeat = repeatMinutes(items[index].repeat);
    const effectiveWhen = repeat ? when : Math.max(when, now + 60_000);
    items[index] = { ...items[index], paused: false, when: new Date(effectiveWhen).toISOString(), updatedAt: new Date().toISOString() };
    await writeStored(STORAGE_KEY, items);
    api.alarms.create(PREFIX + id, { when: effectiveWhen, ...(repeat ? { periodInMinutes: repeat } : {}) });
    return items[index];
}

async function recordRun(entry) {
    const log = await readStored(RUN_LOG_KEY, []);
    await writeStored(RUN_LOG_KEY, routines.appendRoutineRun(log, entry));
}

/** Recent routine runs (newest first), optionally only for one task. */
async function listRoutineRuns(taskId, limit = 10) {
    const log = await readStored(RUN_LOG_KEY, []);
    return taskId ? routines.runsForTask(log, taskId, limit) : routines.readRoutineLog(log).slice(0, Math.max(0, Math.round(Number(limit)) || 0));
}

async function handleReminderAlarm(alarm) {
    if (!alarm?.name?.startsWith(PREFIX)) return false;
    const rest = alarm.name.slice(PREFIX.length);
    const isRetry = rest.startsWith(RETRY_MARK);
    const id = isRetry ? rest.slice(RETRY_MARK.length) : rest;
    const reminders = await listScheduledReminders();
    const reminder = reminders.find((item) => item.id === id);
    if (!reminder) return false;
    if (reminder.paused && !isRetry) return false;
    const api = getChrome();
    const startedAt = Date.now();
    const options = {
        type: "basic", iconUrl: "images/icon128.png", title: "Trust5 reminder · " + reminder.title,
        message: reminder.workflowId
            ? "Open Trust5 to review the scheduled workflow. It will not run automatically."
            : "Open Trust5 to review your reminder. Nothing was sent or run automatically.",
        priority: 1,
    };
    let failed = null;
    try {
        await api.notifications.create("trust5-reminder-" + id + "-" + startedAt, options);
    } catch (error) {
        failed = error || new Error("Notification failed.");
    }
    const finishedAt = Date.now();
    const missed = Math.max(0, Math.round(Number(reminder.missedRuns) || 0));
    const nextItems = reminders.slice();
    const index = nextItems.findIndex((item) => item.id === id);
    if (failed) {
        // One automatic retry, only for the first scheduled attempt of a task
        // the user still has switched on. Manual retries never retry again.
        const run = routines.normalizeRoutineRun({
            taskId: id, taskName: reminder.title, trigger: isRetry ? "retry" : "schedule",
            status: "failed", startedAt, finishedAt, attempt: isRetry ? 2 : 1, missed,
            errorKind: "error", summary: "Could not show the reminder: " + String(failed.message || failed).slice(0, 200),
        });
        const retryScheduled = routines.shouldRetryRun({ id, enabled: true, paused: reminder.paused === true }, run);
        await recordRun({
            taskId: id, taskName: reminder.title, trigger: isRetry ? "retry" : "schedule",
            status: "failed", startedAt, finishedAt, attempt: isRetry ? 2 : 1, missed,
            errorKind: "error", retryScheduled, summary: "Could not show the reminder: " + String(failed.message || failed).slice(0, 200),
        });
        if (retryScheduled) {
            api.alarms.create(PREFIX + RETRY_MARK + id, { when: finishedAt + routines.ROUTINE_RETRY_DELAY_MIN * 60_000 });
            if (index >= 0) {
                nextItems[index] = { ...nextItems[index], lastAttemptAt: finishedAt, missedRuns: 0 };
                await writeStored(STORAGE_KEY, nextItems);
            }
        } else if (reminder.repeat === "once") {
            await writeStored(STORAGE_KEY, nextItems.filter((item) => item.id !== id));
        } else if (index >= 0) {
            nextItems[index] = { ...nextItems[index], lastRunAt: finishedAt, missedRuns: 0 };
            await writeStored(STORAGE_KEY, nextItems);
        }
        return true;
    }
    await recordRun({
        taskId: id, taskName: reminder.title, trigger: isRetry ? "retry" : "schedule",
        status: "ok", startedAt, finishedAt, attempt: isRetry ? 2 : 1, missed,
        errorKind: "none", retryScheduled: false, summary: "Reminder shown: " + reminder.title,
    });
    if (reminder.repeat === "once") {
        await writeStored(STORAGE_KEY, nextItems.filter((item) => item.id !== id));
    } else if (index >= 0) {
        nextItems[index] = { ...nextItems[index], lastRunAt: finishedAt, missedRuns: 0 };
        await writeStored(STORAGE_KEY, nextItems);
    }
    return true;
}

async function restoreScheduledReminders() {
    const api = getChrome();
    const reminders = await listScheduledReminders();
    const now = Date.now();
    const retained = [];
    for (const reminder of reminders) {
        if (reminder.paused) {
            retained.push(reminder);
            continue;
        }
        let when = new Date(reminder.when).getTime();
        if (!Number.isFinite(when)) continue;
        const repeat = repeatMinutes(reminder.repeat);
        if (repeat && when <= now) {
            const interval = repeat * 60_000;
            when += (Math.floor((now - when) / interval) + 1) * interval;
            reminder.when = new Date(when).toISOString();
        }
        if (when > now) {
            if (repeat) {
                // Slots skipped while Chrome was closed are counted, not replayed.
                const missed = routines.detectMissedRuns({ finishedAt: reminder.lastRunAt || reminder.lastAttemptAt }, repeat, now);
                const total = Math.min(999, missed + (Number(reminder.missedRuns) || 0));
                if (total > 0) reminder.missedRuns = total;
            }
            api.alarms.create(PREFIX + reminder.id, { when, ...(repeat ? { periodInMinutes: repeat } : {}) });
            // A pending retry alarm is recreated so a missed retry is not lost.
            const lastRun = await listRoutineRuns(reminder.id, 1);
            if (lastRun[0]?.retryScheduled === true) {
                api.alarms.create(PREFIX + RETRY_MARK + reminder.id, { when: now + routines.ROUTINE_RETRY_DELAY_MIN * 60_000 });
            }
            retained.push(reminder);
        }
    }
    await writeStored(STORAGE_KEY, retained);
    return retained.length;
}

module.exports = {
    listScheduledReminders,
    saveScheduledReminder,
    deleteScheduledReminder,
    pauseScheduledReminder,
    resumeScheduledReminder,
    handleReminderAlarm,
    restoreScheduledReminders,
    listRoutineRuns,
    REMINDER_ALARM_PREFIX: PREFIX,
    REMINDER_RUN_LOG_KEY: RUN_LOG_KEY,
};
