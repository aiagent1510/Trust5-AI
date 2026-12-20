"use strict";

function createTaskExecutor(options = {}) {
    const store = options.store;
    const actions = options.actions;
    const intervalMs = Number.isInteger(options.intervalMs) && options.intervalMs >= 100 ? options.intervalMs : 1000;
    const onError = typeof options.onError === "function" ? options.onError : () => {};
    let timer = null;
    let busy = false;

    async function runOnce() {
        if (busy) return null;
        if (!store || !actions) throw new Error("Task executor needs a store and a desktop action runner.");
        busy = true;
        try {
            const task = await store.claimNextActionTask();
            if (!task) return null;
            const steps = Array.isArray(task.actions) && task.actions.length ? task.actions : [task.action];
            const results = [];
            for (let index = 0; index < steps.length; index++) {
                const step = steps[index];
                try {
                    const result = await actions.execute(step);
                    results.push({ index, type: step.type, result });
                } catch (error) {
                    const base = String(error && error.message ? error.message : "Desktop action failed.").slice(0, 900);
                    const message = steps.length > 1 ? "Step " + (index + 1) + " of " + steps.length + " (" + step.type + ") failed: " + base : base;
                    await store.failTask(task.id, message.slice(0, 1000));
                    return { taskId: task.id, status: "failed", error: message };
                }
            }
            const result = steps.length > 1 ? { steps: results } : results[0].result;
            await store.finishTask(task.id, result);
            return { taskId: task.id, status: "completed", result };
        } finally {
            busy = false;
        }
    }

    function start() {
        if (timer) return;
        timer = setInterval(() => {
            runOnce().catch(onError);
        }, intervalMs);
        if (typeof timer.unref === "function") timer.unref();
    }

    function stop() {
        if (!timer) return;
        clearInterval(timer);
        timer = null;
    }

    return { runOnce, start, stop };
}

module.exports = { createTaskExecutor };
