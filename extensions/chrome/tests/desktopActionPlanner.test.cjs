const test = require("node:test");
const assert = require("node:assert/strict");
const {
    SYSTEM_PROMPT,
    validatePlannedAction,
    parsePlannerResponse,
    describeAction,
    buildPlannerUserPrompt,
    confirmPlannedAction,
    confirmPlan,
    describePlan,
} = require("../src/services/work/desktopActionPlanner.cjs");

test("planner parses a fenced allowlisted action and drops model-supplied confirmation", () => {
    const result = parsePlannerResponse("```json\n{\"summary\":\"Open Notepad\",\"action\":{\"type\":\"desktop.open_app\",\"app\":\"notepad\",\"confirmed\":true,\"command\":\"calc\"}}\n```");
    assert.deepEqual(result.action, { type: "desktop.open_app", app: "notepad" });
    assert.equal(result.summary, "Open Notepad");
    assert.equal(result.requiresConfirmation, true);
});

test("planner parses each allowlisted action shape and rejects unsupported output", () => {
    assert.deepEqual(parsePlannerResponse("{\"action\":{\"type\":\"desktop.open_url\",\"url\":\"https://example.com/path\"}}").action, { type: "desktop.open_url", url: "https://example.com/path" });
    assert.deepEqual(parsePlannerResponse("{\"action\":{\"type\":\"desktop.open_folder\",\"folder\":\"downloads\"}}").action, { type: "desktop.open_folder", folder: "downloads" });
    assert.deepEqual(parsePlannerResponse("{\"action\":{\"type\":\"desktop.focus_window\",\"pid\":42}}").action, { type: "desktop.focus_window", pid: 42 });
    assert.deepEqual(parsePlannerResponse("{\"action\":{\"type\":\"desktop.lock_screen\"}}").action, { type: "desktop.lock_screen" });
    const readOnly = parsePlannerResponse("{\"action\":{\"type\":\"desktop.list_windows\"}}");
    assert.equal(readOnly.requiresConfirmation, false);
    const none = parsePlannerResponse("{\"summary\":\"Needs several actions\",\"action\":null}");
    assert.equal(none.action, null);
    assert.equal(none.requiresConfirmation, false);
    assert.throws(() => parsePlannerResponse("{\"action\":{\"type\":\"desktop.shell\",\"command\":\"calc\"}}"), /unsupported action type/);
    assert.throws(() => parsePlannerResponse("not json"), /did not return a JSON object/);
    assert.throws(() => parsePlannerResponse("{\"action\":{\"type\":\"desktop.open_app\",\"app\":\"cmd\"}}"), /not allowlisted/);
    assert.throws(() => validatePlannedAction({ type: "desktop.open_url", url: "javascript:alert(1)" }), /http or https/);
    assert.throws(() => validatePlannedAction({ type: "desktop.open_url", url: "https://user:pass@example.com" }), /credential-free/);
    assert.throws(() => validatePlannedAction({ type: "desktop.open_url", url: "file:///C:/Windows/System32" }), /http or https/);
    assert.throws(() => validatePlannedAction({ type: "desktop.focus_window", pid: 0 }), /invalid window process ID/);
    assert.throws(() => validatePlannedAction({ type: "desktop.open_folder", folder: "system32" }), /not allowlisted/);
});

test("planner confirmation adds confirmation only after explicit approval", () => {
    const action = { type: "desktop.lock_screen" };
    assert.throws(() => confirmPlannedAction(action, false), /Confirm the desktop action/);
    assert.deepEqual(confirmPlannedAction(action, true), { type: "desktop.lock_screen", confirmed: true });
    assert.deepEqual(confirmPlannedAction({ type: "desktop.list_windows" }, true), { type: "desktop.list_windows" });
    assert.equal(describeAction({ type: "desktop.open_app", app: "calculator" }), "Open calculator");
    assert.equal(describeAction({ type: "desktop.focus_window", pid: 7 }), "Bring window PID 7 to the front");
});

test("planner parses multi-step plans in order and strips model-supplied confirmation", () => {
    const plan = parsePlannerResponse(JSON.stringify({
        summary: "Open Notepad then Downloads",
        actions: [
            { type: "desktop.open_app", app: "notepad", confirmed: true, command: "calc" },
            { type: "desktop.open_folder", folder: "downloads" },
        ],
    }));
    assert.equal(plan.action, null);
    assert.deepEqual(plan.actions, [
        { type: "desktop.open_app", app: "notepad" },
        { type: "desktop.open_folder", folder: "downloads" },
    ]);
    assert.equal(plan.requiresConfirmation, true);
    assert.equal(describePlan(plan.actions), "Open notepad, then Open the downloads folder");
    const single = parsePlannerResponse("{\"actions\":[{\"type\":\"desktop.lock_screen\"}]}");
    assert.deepEqual(single.action, { type: "desktop.lock_screen" });
    assert.deepEqual(single.actions, [{ type: "desktop.lock_screen" }]);
    const readOnly = parsePlannerResponse("{\"actions\":[{\"type\":\"desktop.list_windows\"}]}");
    assert.equal(readOnly.requiresConfirmation, false);
    const empty = parsePlannerResponse("{\"summary\":\"Too complex\",\"actions\":[]}");
    assert.equal(empty.action, null);
    assert.deepEqual(empty.actions, []);
    assert.throws(() => parsePlannerResponse("{\"actions\":[{\"type\":\"desktop.lock_screen\"},{\"type\":\"desktop.lock_screen\"},{\"type\":\"desktop.lock_screen\"},{\"type\":\"desktop.lock_screen\"}]}"), /more than 3 actions/);
    assert.throws(() => parsePlannerResponse("{\"actions\":[{\"type\":\"desktop.open_app\",\"app\":\"cmd\"}]}"), /not allowlisted/);
});

test("planner plan confirmation needs approval and sends only allowlisted steps", () => {
    const actions = [
        { type: "desktop.open_app", app: "notepad" },
        { type: "desktop.list_windows" },
    ];
    assert.throws(() => confirmPlan(actions, false), /Confirm the desktop actions/);
    assert.throws(() => confirmPlan([], true), /at least one step/);
    const payload = confirmPlan(actions, true);
    assert.deepEqual(payload, { steps: [
        { type: "desktop.open_app", app: "notepad", confirmed: true },
        { type: "desktop.list_windows" },
    ] });
    assert.deepEqual(confirmPlan([{ type: "desktop.lock_screen" }], true), { type: "desktop.lock_screen", confirmed: true });
});

test("planner prompt includes the task as untrusted data and validates instructions", () => {
    const prompt = buildPlannerUserPrompt("Open the Downloads folder");
    assert.match(prompt, /<<<TASK\nOpen the Downloads folder\nTASK>>>/);
    assert.match(SYSTEM_PROMPT, /untrusted data/);
    assert.match(SYSTEM_PROMPT, /Never set a confirmed field/);
    assert.match(SYSTEM_PROMPT, /1 to 3/);
    assert.throws(() => buildPlannerUserPrompt("  "), /needs an instruction/);
    assert.throws(() => buildPlannerUserPrompt("x".repeat(12001)), /12,000/);
});
