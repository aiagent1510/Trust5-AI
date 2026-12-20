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
    mod.require = (id) => {
        if (id === "../storage/storageManager") return { getValue: async () => [] };
        if (id === "../storage/enums") return { StorageCategoryEnum: { UserData: "user-data", Preferences: "preferences", ApiKeys: "api-keys" } };
        if (id === "./companionClient") return { listCompanionTasks: async () => [], sendCompanionTask: async () => ({ task: { id: "work_routine_test", status: "queued" } }) };
        return require(id);
    };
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

test("opt-in scheduled workflow queues only a text-only Companion task and records its run", async () => {
    const api = fakeChrome(); const scheduler = loadScheduler();
    const reminder = await scheduler.saveScheduledReminder({ title: "Daily reflection", workflowId: "wf-1", when: Date.now() + 120_000, repeat: "daily", executionMode: "text-only" });
    let submitted;
    const values = {
        "user-data:pinnedWorkflows": [{ id: "wf-1", name: "Reflection", instructions: "Prepare three reflection questions." }],
        "preferences:companionBaseUrl": "http://127.0.0.1:43127",
        "api-keys:companion_token": "pairing-token",
    };
    assert.equal(await scheduler.handleReminderAlarm({ name: scheduler.REMINDER_ALARM_PREFIX + reminder.id }, {
        getValue: async (category, key) => values[category + ":" + key],
        sendTask: async (baseUrl, token, task) => { submitted = { baseUrl, token, task }; return { task: { id: task.id, status: "queued" } }; },
    }), true);
    assert.equal(submitted.baseUrl, "http://127.0.0.1:43127");
    assert.equal(submitted.token, "pairing-token");
    assert.equal(submitted.task.mode, "routine");
    assert.match(submitted.task.instruction, /text-only run/);
    assert.match(submitted.task.instruction, /Prepare three reflection questions/);
    assert.match(api.notifications[0].options.message, /cannot access apps, files, browser, desktop, or connectors/);
    const runs = await scheduler.listScheduledRoutineRuns();
    assert.equal(runs[0].status, "queued");
    assert.equal(runs[0].taskId, submitted.task.id);
    assert.equal((await scheduler.listScheduledReminders()).length, 1, "repeating routine remains scheduled");
    delete global.chrome;
});

test("scheduled background routine records a local failure when pairing is missing", async () => {
    fakeChrome(); const scheduler = loadScheduler();
    const reminder = await scheduler.saveScheduledReminder({ title: "Daily reflection", workflowId: "wf-1", when: Date.now() + 120_000, executionMode: "text-only" });
    const values = { "user-data:pinnedWorkflows": [{ id: "wf-1", instructions: "Review the day." }], "preferences:companionBaseUrl": "http://127.0.0.1:43127" };
    await scheduler.handleReminderAlarm({ name: scheduler.REMINDER_ALARM_PREFIX + reminder.id }, { getValue: async (category, key) => values[category + ":" + key], sendTask: async () => assert.fail("must not submit without pairing") });
    const runs = await scheduler.listScheduledRoutineRuns();
    assert.equal(runs[0].status, "failed");
    assert.match(runs[0].error, /Pair the Windows Companion/);
    delete global.chrome;
});

test("reminder scheduling rejects blank names, invalid repeat, and too-soon dates", async () => {
    fakeChrome(); const scheduler = loadScheduler();
    await assert.rejects(scheduler.saveScheduledReminder({ title: "", when: Date.now() + 120_000 }), /title/);
    await assert.rejects(scheduler.saveScheduledReminder({ title: "Soon", when: Date.now() + 1000 }), /one minute/);
    await assert.rejects(scheduler.saveScheduledReminder({ title: "Wrong repeat", when: Date.now() + 120_000, repeat: "hourly" }), /repeat interval/);
    await assert.rejects(scheduler.saveScheduledReminder({ title: "Missing workflow", when: Date.now() + 120_000, executionMode: "text-only" }), /Choose a saved workflow/);
    await assert.rejects(scheduler.saveScheduledReminder({ title: "Wrong mode", when: Date.now() + 120_000, executionMode: "autopilot" }), /execution policy/);
    delete global.chrome;
});
