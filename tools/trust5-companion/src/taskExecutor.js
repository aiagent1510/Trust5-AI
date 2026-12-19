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
            try {
                const result = await actions.execute(task.action);
                await store.finishTask(task.id, result);
                return { taskId: task.id, status: "completed", result };
            } catch (error) {
                const message = String(error && error.message ? error.message : "Desktop action failed.").slice(0, 1000);
                await store.failTask(task.id, message);
                return { taskId: task.id, status: "failed", error: message };
            }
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
