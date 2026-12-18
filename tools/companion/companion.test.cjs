const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createQueue, createLocalWorker, createLocalCodeProposalGenerator } = require("./companion.cjs");

async function fixture() { const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-companion-")); return { dir, filePath: path.join(dir, "tasks.json"), cleanup: () => fs.rm(dir, { recursive: true, force: true }) }; }

test("companion queue persists tasks and recovers interrupted running work", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath, now: () => 10 });
        await queue.load();
        const task = await queue.enqueue("Draft a summary", 4);
        await queue.transition(task.id, "running");
        await queue.setSubtasks(task.id, [{ description: "Finished checkpoint" }, { description: "Interrupted checkpoint" }]);
        await queue.updateSubtask(task.id, 0, { status: "completed", result: "Saved output" }, 50);
        await queue.updateSubtask(task.id, 1, { status: "running" }, 75);
        const recovered = createQueue({ filePath: f.filePath, now: () => 20 });
        const tasks = await recovered.load();
        assert.equal(tasks[0].id, task.id);
        assert.equal(tasks[0].status, "queued");
        assert.equal(tasks[0].lastError, "Companion restarted during execution.");
        assert.deepEqual(tasks[0].subtasks.map((step) => step.status), ["completed", "queued"]);
        assert.equal(tasks[0].subtasks[0].result, "Saved output");
        assert.equal(tasks[0].progress, 75);
        assert.ok(tasks[0].logs.some((entry) => /Subtask 1\/2 completed/.test(entry.message)));
    } finally { await f.cleanup(); }
});

test("companion enforces task validation, pause/resume, retries, completion, and cancellation", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath });
        await queue.load();
        await assert.rejects(queue.enqueue(" "), /1 to 12,000/);
        await assert.rejects(queue.enqueue("Bad mode", 2, "unbounded"), /focused or team/);
        const task = await queue.enqueue("Approved non-destructive task");
        assert.notEqual(task.id, (await queue.enqueue("another task")).id);
        await queue.transition(task.id, "paused");
        await queue.transition(task.id, "queued");
        await queue.transition(task.id, "running");
        await queue.transition(task.id, "failed");
        await queue.transition(task.id, "queued");
        await queue.transition(task.id, "running");
        await queue.transition(task.id, "completed");
        assert.equal((await queue.list()).find((entry) => entry.id === task.id).progress, 100);
        const cancel = await queue.enqueue("Cancel me");
        assert.equal((await queue.transition(cancel.id, "cancelled")).status, "cancelled");
    } finally { await f.cleanup(); }
});

test("companion rejects illegal state transitions and concurrent running tasks", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath }); await queue.load();
        const first = await queue.enqueue("First"), second = await queue.enqueue("Second");
        await queue.transition(first.id, "running");
        await assert.rejects(queue.transition(second.id, "running"), /already running/);
        await queue.transition(first.id, "completed");
        await assert.rejects(queue.transition(first.id, "running"), /Cannot change/);
    } finally { await f.cleanup(); }
});

test("local companion worker executes only against loopback Ollama and persists results", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath }); await queue.load();
        const task = await queue.enqueue("Draft a project plan");
        const requests = [];
        const worker = createLocalWorker({ queue, baseUrl: "http://127.0.0.1:11434", model: "local-model", fetchImpl: async (url, options) => {
            const body = JSON.parse(options.body); requests.push({ url: String(url), body });
            const text = body.format === "json" ? JSON.stringify({ steps: ["Outline key points", "Draft the response"] }) : "A concise local draft for " + body.messages.at(-1).content.slice(-35);
            return new Response(JSON.stringify({ message: { content: text } }), { status: 200 });
        } });
        assert.equal(await worker.runNextTask(), true);
        const saved = (await queue.list()).find((entry) => entry.id === task.id);
        assert.equal(saved.status, "completed");
        assert.match(saved.result, /A concise local draft/);
        assert.equal(saved.subtasks.length, 2);
        assert.equal(saved.subtasks.every((step) => step.status === "completed"), true);
        assert.equal(requests.length, 3);
        assert.equal(requests[0].url, "http://127.0.0.1:11434/api/chat");
        assert.match(requests[1].body.messages[0].content, /You have no tools/);
        assert.throws(() => createLocalWorker({ queue, baseUrl: "https://example.com", model: "model" }), /loopback/);
    } finally { await f.cleanup(); }
});

test("local workflow retries from the last persisted subtask checkpoint without rerunning completed work", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath }); await queue.load();
        const task = await queue.enqueue("Complete two independent text steps");
        const stepCalls = { first: 0, second: 0 };
        let planCalls = 0;
        const worker = createLocalWorker({ queue, baseUrl: "http://127.0.0.1:11434", model: "local-model", retryDelayMs: 0, fetchImpl: async (_url, options) => {
            const body = JSON.parse(options.body);
            if (body.format === "json") { planCalls++; return new Response(JSON.stringify({ message: { content: JSON.stringify({ steps: ["Checkpoint one", "Checkpoint two"] }) } })); }
            const prompt = body.messages.at(-1).content;
            if (prompt.includes("Checkpoint one")) { stepCalls.first++; return new Response(JSON.stringify({ message: { content: "Persisted result one" } })); }
            stepCalls.second++;
            if (stepCalls.second === 1) throw new Error("temporary local generation failure");
            return new Response(JSON.stringify({ message: { content: "Recovered result two" } }));
        } });
        await worker.runNextTask();
        const afterFailure = (await queue.list()).find((entry) => entry.id === task.id);
        assert.equal(afterFailure.status, "queued");
        assert.equal(afterFailure.subtasks[0].status, "completed");
        assert.equal(afterFailure.subtasks[0].result, "Persisted result one");
        assert.equal(afterFailure.subtasks[1].status, "queued");
        assert.ok(afterFailure.progress > 0 && afterFailure.progress < 100);
        const recovered = createQueue({ filePath: f.filePath });
        const restored = await recovered.load();
        assert.equal(restored[0].subtasks[0].result, "Persisted result one");
        assert.equal(restored[0].logs.some((entry) => /Subtask 1\/2 completed/.test(entry.message)), true);
        await worker.runNextTask();
        const completed = (await queue.list()).find((entry) => entry.id === task.id);
        assert.equal(completed.status, "completed");
        assert.deepEqual(stepCalls, { first: 1, second: 2 });
        assert.equal(planCalls, 1);
        assert.match(completed.result, /Persisted result one/);
        assert.match(completed.result, /Recovered result two/);
    } finally { await f.cleanup(); }
});

test("team mode persists planner-worker-reviewer conversation with one bounded review", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath }); await queue.load();
        const task = await queue.enqueue("Prepare a two-part local plan", 2, "team");
        let calls = 0;
        const usedModels = [];
        const worker = createLocalWorker({ queue, baseUrl: "http://127.0.0.1:11434", model: "local-model", plannerModel: "planner-model", workerModel: "worker-model", reviewerModel: "reviewer-model", fetchImpl: async (_url, options) => {
            calls++;
            const body = JSON.parse(options.body); usedModels.push(body.model);
            let content;
            if (body.format === "json") content = JSON.stringify({ steps: ["Part one", "Part two"] });
            else if (body.messages[0].content.includes("independent reviewer")) content = "APPROVE: Meets the request.";
            else content = "Local team contribution " + calls;
            return new Response(JSON.stringify({ message: { content } }), { status: 200 });
        } });
        await worker.runNextTask();
        const saved = (await queue.list()).find((entry) => entry.id === task.id);
        assert.equal(saved.status, "completed");
        assert.equal(saved.mode, "team");
        assert.deepEqual(saved.teamMessages.map((message) => message.role), ["planner", "worker", "worker", "reviewer", "orchestrator"]);
        assert.match(saved.teamMessages[3].content, /^APPROVE:/);
        assert.equal(calls, 4);
        assert.deepEqual(usedModels, ["planner-model", "worker-model", "worker-model", "reviewer-model"]);
    } finally { await f.cleanup(); }
});

test("team reviewer can request only one worker revision", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath }); await queue.load();
        const task = await queue.enqueue("Write a concise answer", 2, "team");
        let calls = 0;
        const worker = createLocalWorker({ queue, baseUrl: "http://127.0.0.1:11434", model: "local-model", fetchImpl: async (_url, options) => {
            calls++;
            const body = JSON.parse(options.body);
            const content = body.format === "json" ? JSON.stringify({ steps: ["Write answer"] }) : body.messages[0].content.includes("independent reviewer") ? "REVISE: Add one practical example." : calls === 4 ? "Revised final with example." : "Initial draft.";
            return new Response(JSON.stringify({ message: { content } }), { status: 200 });
        } });
        await worker.runNextTask();
        const saved = (await queue.list()).find((entry) => entry.id === task.id);
        assert.equal(saved.status, "completed");
        assert.equal(saved.result, "Revised final with example.");
        assert.equal(calls, 4);
        assert.deepEqual(saved.teamMessages.map((message) => message.role), ["planner", "worker", "reviewer", "worker", "orchestrator"]);
    } finally { await f.cleanup(); }
});

test("local worker retries transient failures within the attempt cap", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath }); await queue.load();
        const task = await queue.enqueue("Summarize locally");
        let calls = 0;
        const worker = createLocalWorker({ queue, baseUrl: "http://localhost:11434", model: "local-model", retryDelayMs: 0, fetchImpl: async () => {
            calls++;
            if (calls === 1) return new Response("unavailable", { status: 503 });
            return new Response(JSON.stringify({ message: { content: calls === 2 ? JSON.stringify({ steps: ["Summarize"] }) : "Done" } }), { status: 200 });
        } });
        await worker.runNextTask();
        if ((await queue.list()).find((entry) => entry.id === task.id).status === "queued") await worker.runNextTask();
        assert.equal(calls, 3); // failed plan, successful plan, then task completion
        const saved = (await queue.list()).find((entry) => entry.id === task.id);
        assert.equal(saved.status, "completed");
        assert.equal(saved.attempts, 2);
    } finally { await f.cleanup(); }
});

test("code proposal generation is loopback-only, bounded, and returns replacement text without applying it", async () => {
    const requests = [];
    const generate = createLocalCodeProposalGenerator({ baseUrl: "http://127.0.0.1:11434", model: "code-model", fetchImpl: async (url, options) => {
        requests.push({ url: String(url), body: JSON.parse(options.body) });
        return new Response(JSON.stringify({ message: { content: "```js\nconst answer = 42;\n```" } }), { status: 200 });
    } });
    const replacement = await generate({ instruction: "Return the answer", relativePath: "src/app.js", currentContent: "const answer = 0;" });
    assert.equal(replacement, "const answer = 42;");
    assert.match(requests[0].url, /^http:\/\/127\.0\.0\.1:11434\/api\/chat$/);
    assert.match(requests[0].body.messages[0].content, /will not be applied automatically/);
    assert.match(requests[0].body.messages[1].content, /src\/app.js/);
    assert.throws(() => createLocalCodeProposalGenerator({ baseUrl: "https://remote.example", model: "x" }), /loopback Ollama/);
    await assert.rejects(generate({ instruction: "", relativePath: "a.js", currentContent: "x" }), /1 to 8,000/);
});

test("stop aborts a running local generation and leaves the task cancelled", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath }); await queue.load();
        const task = await queue.enqueue("Stop this generation");
        let markStarted;
        const started = new Promise((resolve) => { markStarted = resolve; });
        const worker = createLocalWorker({ queue, baseUrl: "http://127.0.0.1:11434", model: "local-model", fetchImpl: (_url, options) => new Promise((_resolve, reject) => {
            const abort = () => reject(new DOMException("aborted", "AbortError"));
            if (options.signal.aborted) abort();
            else options.signal.addEventListener("abort", abort, { once: true });
            markStarted();
        }) });
        const running = worker.runNextTask();
        await started;
        await worker.stop(task.id);
        await running;
        assert.equal((await queue.list()).find((entry) => entry.id === task.id).status, "cancelled");
    } finally { await f.cleanup(); }
});
