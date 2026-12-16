const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const babel = require("@babel/core");

function loadScheduler() {
    const source = fs.readFileSync(path.join(__dirname, "../src/services/work/reminderScheduler.js"), "utf8");
    const compiled = babel.transformSync(source, { presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" }, modules: "commonjs" }]] }).code;
    const mod = new Module(path.join(__dirname, "reminderScheduler.generated.cjs"), module);
    mod.filename = path.join(__dirname, "reminderScheduler.generated.cjs"); mod.paths = module.paths;
    mod._compile(compiled, mod.filename);
    return mod.exports;
}

function fakeChrome() {
    const db = {};
    const alarms = [];
    const cleared = [];
    const notifications = [];
    global.chrome = {
        storage: { local: { get: async (key) => ({ [key]: db[key] }), set: async (value) => Object.assign(db, value) } },
        alarms: { create: (name, info) => alarms.push({ name, info }), clear: async (name) => { cleared.push(name); return true; } },
        notifications: { create: (id, options) => notifications.push({ id, options }) },
    };
    return { db, alarms, cleared, notifications };
}

test("one-time reminders only notify and are removed after firing; they never run workflows", async () => {
    const api = fakeChrome(); const scheduler = loadScheduler();
    const saved = await scheduler.saveScheduledReminder({ title: "Review plan", workflowId: "wf-1", when: Date.now() + 120_000 });
    assert.equal(api.alarms.length, 1);
    assert.equal(api.alarms[0].name, scheduler.REMINDER_ALARM_PREFIX + saved.id);
    assert.equal(await scheduler.handleReminderAlarm({ name: api.alarms[0].name }), true);
    assert.equal(api.notifications.length, 1);
    assert.match(api.notifications[0].options.message, /will not run automatically/);
    assert.deepEqual(await scheduler.listScheduledReminders(), []);
    assert.equal(await scheduler.handleReminderAlarm({ name: "other.alarm" }), false);
    delete global.chrome;
});

test("daily and weekly reminders persist recurrence and are restored after missed windows", async () => {
    const api = fakeChrome(); const scheduler = loadScheduler();
    await scheduler.saveScheduledReminder({ title: "Daily review", when: Date.now() + 120_000, repeat: "daily" });
    const weekly = await scheduler.saveScheduledReminder({ title: "Weekly review", when: Date.now() + 180_000, repeat: "weekly" });
    api.db["trust5.scheduledReminders"] = api.db["trust5.scheduledReminders"].map((item) => item.id === weekly.id ? { ...item, when: new Date(Date.now() - 86_400_000).toISOString() } : item);
    assert.equal(api.alarms[0].info.periodInMinutes, 1440);
    const beforeRestore = api.alarms.length;
    assert.equal(await scheduler.restoreScheduledReminders(), 2);
    assert.equal(api.alarms.length, beforeRestore + 2);
    assert.equal(api.alarms.at(-1).info.periodInMinutes, 10080);
    assert.ok(api.alarms.at(-1).info.when > Date.now());
    delete global.chrome;
});

test("reminder scheduling rejects blank names, invalid repeat, and too-soon dates", async () => {
    fakeChrome(); const scheduler = loadScheduler();
    await assert.rejects(scheduler.saveScheduledReminder({ title: "", when: Date.now() + 120_000 }), /title/);
    await assert.rejects(scheduler.saveScheduledReminder({ title: "Soon", when: Date.now() + 1000 }), /one minute/);
    await assert.rejects(scheduler.saveScheduledReminder({ title: "Wrong repeat", when: Date.now() + 120_000, repeat: "hourly" }), /repeat interval/);
    delete global.chrome;
});
