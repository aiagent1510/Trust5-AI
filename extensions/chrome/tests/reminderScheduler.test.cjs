"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const reminders = require("../src/services/work/reminderScheduler.cjs");

function makeChrome() {
    const state = { [reminders.REMINDER_ALARM_PREFIX ? "trust5.scheduledReminders" : ""]: [] };
    const alarms = new Map();
    const notifications = [];
    return {
        state, alarms, notifications,
        api: {
            storage: { local: {
                get: async (key) => ({ [key]: state[key] }),
                set: async (values) => Object.assign(state, values),
            } },
            alarms: {
                create: (name, options) => alarms.set(name, options),
                clear: async (name) => alarms.delete(name),
            },
            notifications: { create: async (id, options) => { notifications.push({ id, options }); return id; } },
        },
    };
}

test("scheduled reminder persists and creates a Chrome alarm", async () => {
    const mock = makeChrome();
    global.chrome = mock.api;
    try {
        const reminder = await reminders.saveScheduledReminder({
            title: "Review Trust5 build",
            when: new Date(Date.now() + 180000).toISOString(),
        });
        assert.equal(reminder.title, "Review Trust5 build");
        assert.equal(mock.state["trust5.scheduledReminders"].length, 1);
        assert.ok(mock.alarms.has(reminders.REMINDER_ALARM_PREFIX + reminder.id));
    } finally {
        delete global.chrome;
    }
});

test("one-time reminder creates a notification and removes itself from storage", async () => {
    const mock = makeChrome();
    global.chrome = mock.api;
    try {
        const reminder = await reminders.saveScheduledReminder({
            title: "Check project",
            when: new Date(Date.now() + 180000).toISOString(),
        });
        const handled = await reminders.handleReminderAlarm({ name: reminders.REMINDER_ALARM_PREFIX + reminder.id });
        assert.equal(handled, true);
        assert.equal(mock.notifications.length, 1);
        assert.match(mock.notifications[0].options.title, /Check project/);
        assert.equal(mock.state["trust5.scheduledReminders"].length, 0);
    } finally {
        delete global.chrome;
    }
});

test("daily reminders are restored with a repeating alarm", async () => {
    const mock = makeChrome();
    global.chrome = mock.api;
    try {
        const reminder = await reminders.saveScheduledReminder({
            title: "Daily review",
            when: new Date(Date.now() + 180000).toISOString(),
            repeat: "daily",
        });
        mock.alarms.clear(reminders.REMINDER_ALARM_PREFIX + reminder.id);
        const restored = await reminders.restoreScheduledReminders();
        assert.equal(restored, 1);
        assert.equal(mock.alarms.get(reminders.REMINDER_ALARM_PREFIX + reminder.id).periodInMinutes, 1440);
    } finally {
        delete global.chrome;
    }
});

test("reminders reject past times and unsupported repeat values", async () => {
    const mock = makeChrome();
    global.chrome = mock.api;
    try {
        await assert.rejects(() => reminders.saveScheduledReminder({ title: "Past", when: new Date(Date.now() - 1000).toISOString() }), /at least one minute/);
        await assert.rejects(() => reminders.saveScheduledReminder({ title: "Bad repeat", when: new Date(Date.now() + 180000).toISOString(), repeat: "hourly" }), /supported repeat/);
    } finally {
        delete global.chrome;
    }
});
