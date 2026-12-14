const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createQueue, createLocalWorker } = require("./companion.cjs");

async function fixture() { const dir = await fs.mkdtemp(path.join(os.tmpdir(), "trust5-companion-")); return { dir, filePath: path.join(dir, "tasks.json"), cleanup: () => fs.rm(dir, { recursive: true, force: true }) }; }

test("companion queue persists tasks and recovers interrupted running work", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath, now: () => 10 });
        await queue.load();
        const task = await queue.enqueue("Draft a summary", 4);
        await queue.transition(task.id, "running");
        const recovered = createQueue({ filePath: f.filePath, now: () => 20 });
        const tasks = await recovered.load();
        assert.equal(tasks[0].id, task.id);
        assert.equal(tasks[0].status, "queued");
        assert.equal(tasks[0].lastError, "Companion restarted during execution.");
    } finally { await f.cleanup(); }
});

test("companion enforces task validation, pause/resume, retries, completion, and cancellation", async () => {
    const f = await fixture();
    try {
        const queue = createQueue({ filePath: f.filePath });
        await queue.load();
        await assert.rejects(queue.enqueue(" "), /1 to 12,000/);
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
        let request;
        const worker = createLocalWorker({ queue, baseUrl: "http://127.0.0.1:11434", model: "local-model", fetchImpl: async (url, options) => {
            request = { url: String(url), body: JSON.parse(options.body) };
            return new Response(JSON.stringify({ message: { content: "A concise local draft." } }), { status: 200 });
        } });
        assert.equal(await worker.runNextTask(), true);
        const saved = (await queue.list()).find((entry) => entry.id === task.id);
        assert.equal(saved.status, "completed");
        assert.equal(saved.result, "A concise local draft.");
        assert.equal(request.url, "http://127.0.0.1:11434/api/chat");
        assert.match(request.body.messages[0].content, /You have no tools/);
        assert.throws(() => createLocalWorker({ queue, baseUrl: "https://example.com", model: "model" }), /loopback/);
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
            return new Response(JSON.stringify({ response: "Done" }), { status: 200 });
        } });
        await worker.runNextTask();
        if ((await queue.list()).find((entry) => entry.id === task.id).status === "queued") await worker.runNextTask();
        assert.equal(calls, 2);
        const saved = (await queue.list()).find((entry) => entry.id === task.id);
        assert.equal(saved.status, "completed");
        assert.equal(saved.attempts, 2);
    } finally { await f.cleanup(); }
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
