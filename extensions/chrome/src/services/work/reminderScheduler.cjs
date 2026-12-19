"use strict";

const PREFIX = "trust5.reminder.";
const STORAGE_KEY = "trust5.scheduledReminders";

function getChrome() {
    if (typeof chrome === "undefined" || !chrome.storage?.local || !chrome.alarms) throw new Error("Chrome scheduling APIs are unavailable in this context.");
    return chrome;
}

async function listScheduledReminders() {
    const api = getChrome();
    const value = await api.storage.local.get(STORAGE_KEY);
    return Array.isArray(value[STORAGE_KEY]) ? value[STORAGE_KEY].filter((item) => item && item.id && item.when) : [];
}

async function saveScheduledReminder({ id, title, workflowId, when, repeat = "once" }) {
    const api = getChrome();
    const name = String(title || "").trim().slice(0, 100);
    const timestamp = new Date(when).getTime();
    if (!name) throw new Error("Enter a reminder title.");
    if (!Number.isFinite(timestamp) || timestamp < Date.now() + 60_000) throw new Error("Choose a time at least one minute in the future.");
    if (!["once", "daily", "weekly"].includes(repeat)) throw new Error("Choose a supported repeat interval.");
    const generatedId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : "reminder-" + Date.now() + "-" + Math.random().toString(36).slice(2);
    const reminder = { id: id || generatedId, title: name, workflowId: workflowId || "", when: new Date(timestamp).toISOString(), repeat, updatedAt: new Date().toISOString() };
    const items = await listScheduledReminders();
    const previous = items.find((item) => item.id === reminder.id);
    if (previous) await api.alarms.clear(PREFIX + reminder.id);
    const next = [...items.filter((item) => item.id !== reminder.id), reminder].slice(-100);
    await api.storage.local.set({ [STORAGE_KEY]: next });
    const periodInMinutes = repeat === "daily" ? 1440 : repeat === "weekly" ? 10080 : undefined;
    api.alarms.create(PREFIX + reminder.id, { when: timestamp, ...(periodInMinutes ? { periodInMinutes } : {}) });
    return reminder;
}

async function deleteScheduledReminder(id) {
    const api = getChrome();
    await api.alarms.clear(PREFIX + id);
    const next = (await listScheduledReminders()).filter((item) => item.id !== id);
    await api.storage.local.set({ [STORAGE_KEY]: next });
    return next;
}

async function handleReminderAlarm(alarm) {
    if (!alarm?.name?.startsWith(PREFIX)) return false;
    const id = alarm.name.slice(PREFIX.length);
    const reminders = await listScheduledReminders();
    const reminder = reminders.find((item) => item.id === id);
    if (!reminder) return false;
    const api = getChrome();
    const options = { type: "basic", iconUrl: "images/icon128.png", title: "Trust5 reminder · " + reminder.title, message: reminder.workflowId ? "Open Trust5 to review the scheduled workflow. It will not run automatically." : "Open Trust5 to review your reminder. Nothing was sent or run automatically.", priority: 1 };
    await api.notifications.create("trust5-reminder-" + id + "-" + Date.now(), options);
    if (reminder.repeat === "once") {
        await api.storage.local.set({ [STORAGE_KEY]: reminders.filter((item) => item.id !== id) });
    }
    return true;
}

async function restoreScheduledReminders() {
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

module.exports = {
    listScheduledReminders,
    saveScheduledReminder,
    deleteScheduledReminder,
    handleReminderAlarm,
    restoreScheduledReminders,
    REMINDER_ALARM_PREFIX: PREFIX,
};
