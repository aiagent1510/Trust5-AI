"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const reminders = require("../src/services/work/reminderScheduler.cjs");

function makeChrome() {
    const state = { "trust5.scheduledReminders": [], "trust5.routineLog.v1": [] };
    const alarms = new Map();
    const notifications = [];
    const api = {
        failNotifications: false,
        storage: { local: {
            get: async (key) => ({ [key]: state[key] }),
            set: async (values) => Object.assign(state, values),
        } },
        alarms: {
            create: (name, options) => alarms.set(name, options),
            clear: async (name) => alarms.delete(name),
        },
        notifications: { create: async (id, options) => { if (api.failNotifications) throw new Error("notifications off"); notifications.push({ id, options }); return id; } },
    };
    return { state, alarms, notifications, api };
}

test("a routine alarm records a run in the run log", async () => {
    const mock = makeChrome();
    global.chrome = mock.api;
    try {
        const reminder = await reminders.saveScheduledReminder({ title: "Daily review", when: new Date(Date.now() + 180000).toISOString(), repeat: "daily" });
        await reminders.handleReminderAlarm({ name: reminders.REMINDER_ALARM_PREFIX + reminder.id });
        const runs = await reminders.listRoutineRuns(reminder.id);
        assert.equal(runs.length, 1);
        assert.equal(runs[0].status, "ok");
        assert.equal(runs[0].trigger, "schedule");
        assert.equal(mock.state["trust5.scheduledReminders"][0].lastRunAt > 0, true);
    } finally { delete global.chrome; }
});

test("pause clears the alarm and resume schedules it again", async () => {
    const mock = makeChrome();
    global.chrome = mock.api;
    try {
        const reminder = await reminders.saveScheduledReminder({ title: "Paused task", when: new Date(Date.now() + 180000).toISOString(), repeat: "daily" });
        const alarmName = reminders.REMINDER_ALARM_PREFIX + reminder.id;
        await reminders.pauseScheduledReminder(reminder.id);
        assert.equal(mock.alarms.has(alarmName), false);
        assert.equal(mock.state["trust5.scheduledReminders"][0].paused, true);
        assert.equal(await reminders.handleReminderAlarm({ name: alarmName }), false);
        const restored = await reminders.restoreScheduledReminders();
        assert.equal(restored, 1);
        assert.equal(mock.alarms.has(alarmName), false);
        await reminders.resumeScheduledReminder(reminder.id);
        assert.equal(mock.alarms.has(alarmName), true);
        assert.equal(mock.state["trust5.scheduledReminders"][0].paused, false);
    } finally { delete global.chrome; }
});

test("a failed notification is retried once after five minutes", async () => {
    const mock = makeChrome();
    global.chrome = mock.api;
    try {
        const reminder = await reminders.saveScheduledReminder({ title: "One shot", when: new Date(Date.now() + 180000).toISOString() });
        mock.api.failNotifications = true;
        await reminders.handleReminderAlarm({ name: reminders.REMINDER_ALARM_PREFIX + reminder.id });
        const retryName = reminders.REMINDER_ALARM_PREFIX + "retry." + reminder.id;
        assert.equal(mock.alarms.has(retryName), true);
        assert.equal(mock.state["trust5.scheduledReminders"].length, 1, "one-time reminder stays for its retry");
        let runs = await reminders.listRoutineRuns(reminder.id);
        assert.equal(runs[0].status, "failed");
        assert.equal(runs[0].retryScheduled, true);
        assert.equal(runs[0].attempt, 1);
        mock.api.failNotifications = false;
        await reminders.handleReminderAlarm({ name: retryName });
        runs = await reminders.listRoutineRuns(reminder.id);
        assert.equal(runs[0].status, "ok");
        assert.equal(runs[0].trigger, "retry");
        assert.equal(runs[0].attempt, 2);
        assert.equal(runs[0].retryScheduled, false);
        assert.equal(mock.state["trust5.scheduledReminders"].length, 0);
    } finally { delete global.chrome; }
});

test("missed runs while Chrome was closed are counted on restore and shown on the next run", async () => {
    const mock = makeChrome();
    global.chrome = mock.api;
    try {
        const reminder = await reminders.saveScheduledReminder({ title: "Daily report", when: new Date(Date.now() + 180000).toISOString(), repeat: "daily" });
        const stored = mock.state["trust5.scheduledReminders"][0];
        stored.lastRunAt = Date.now() - 3 * 86400e3;
        await reminders.restoreScheduledReminders();
        assert.equal(mock.state["trust5.scheduledReminders"][0].missedRuns, 2);
        await reminders.handleReminderAlarm({ name: reminders.REMINDER_ALARM_PREFIX + reminder.id });
        const runs = await reminders.listRoutineRuns(reminder.id);
        assert.equal(runs[0].missed, 2);
        assert.equal(mock.state["trust5.scheduledReminders"][0].missedRuns, 0);
    } finally { delete global.chrome; }
});
