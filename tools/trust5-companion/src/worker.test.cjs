const test = require("node:test");
const assert = require("node:assert/strict");
const { getWorkerConfig, executeTextTask } = require("./worker");

test("worker requires an explicit model and defaults to local Ollama", () => {
    assert.equal(getWorkerConfig({}), null);
    assert.deepEqual(getWorkerConfig({ TRUST5_AI_MODEL: "qwen2.5:7b" }), {
        baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b", apiKey: "ollama"
    });
});

test("worker rejects credentials embedded in endpoint URLs", () => {
    assert.throws(() => getWorkerConfig({ TRUST5_AI_MODEL: "x", TRUST5_AI_BASE_URL: "https://user:pass@example.com/v1" }), /Do not put credentials/);
});

test("worker sends a bounded OpenAI-compatible text request and extracts its answer", async () => {
    let sent;
    const result = await executeTextTask({ instruction: "Summarise this" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "test-model", apiKey: "test-key" },
        fetch: async (url, options) => {
            sent = { url, options, body: JSON.parse(options.body) };
            return { ok: true, json: async () => ({ choices: [{ message: { content: "Completed summary." } }] }) };
        }
    });
    assert.equal(result, "Completed summary.");
    assert.equal(sent.url, "http://127.0.0.1:11434/v1/chat/completions");
    assert.equal(sent.body.model, "test-model");
    assert.equal(sent.options.headers.authorization, "Bearer test-key");
    assert.equal(sent.body.messages[1].content, "Summarise this");
});

test("scheduled routine is explicitly text-only and cannot call tool APIs", async () => {
    const { executeRoutineTask } = require("./worker");
    let sent;
    const result = await executeRoutineTask({ instruction: "Prepare a daily reflection." }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "test", apiKey: "test" },
        fetch: async (url, options) => {
            sent = { url, body: JSON.parse(options.body) };
            return { ok: true, json: async () => ({ choices: [{ message: { content: "Reflection questions." } }] }) };
        },
        toolHandler: async () => assert.fail("routine execution must never receive a tool handler"),
    });
    assert.equal(result, "Reflection questions.");
    assert.match(sent.body.messages[1].content, /unattended, text-only scheduled routine/);
    assert.match(sent.body.messages[1].content, /no access to browser, accounts, local files, connectors, desktop, or command execution/);
    assert.equal(Object.hasOwn(sent.body, "tools"), false);
});

test("worker reports provider errors without leaking response bodies", async () => {
    await assert.rejects(() => executeTextTask({ instruction: "x" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "m", apiKey: "k" },
        fetch: async () => ({ ok: false, status: 503 })
    }), /HTTP 503/);
});


test("worker claims and completes a queued task, then stops cleanly", async () => {
    let claimed = false;
    let completed = null;
    let resolveCompleted;
    const completedSignal = new Promise((resolve) => { resolveCompleted = resolve; });
    const worker = require("./worker").createTaskWorker({
        workerConfig: () => ({ baseUrl: "http://127.0.0.1:11434/v1", model: "test", apiKey: "test" }),
        pollMs: 10,
        store: {
            claimNextTask: async () => {
                if (claimed) return null;
                claimed = true;
                return { id: "work_loop_01", instruction: "Do a task" };
            },
            finishTask: async (id, result) => { completed = { id, result }; resolveCompleted(); },
            failTask: async () => { throw new Error("Unexpected task failure"); },
        },
        executeTask: async () => "worker result",
    });
    worker.start();
    await Promise.race([completedSignal, new Promise((_, reject) => setTimeout(() => reject(new Error("worker timed out")), 1000))]);
    assert.deepEqual(completed, { id: "work_loop_01", result: "worker result" });
    const stopped = worker.stop();
    assert.equal(stopped.running, false);
});

test("worker releases a claimed task if stop arrives before execution begins", async () => {
    let releaseCount = 0;
    let executeCount = 0;
    const worker = require("./worker").createTaskWorker({
        workerConfig: () => ({ baseUrl: "http://127.0.0.1:11434/v1", model: "test", apiKey: "test" }),
        store: {
            claimNextTask: async () => ({ id: "work_stop_01", instruction: "Do not start" }),
            releaseClaimedTask: async () => { releaseCount++; },
            finishTask: async () => {},
            failTask: async () => {},
        },
        executeTask: async () => { executeCount++; return "unexpected"; },
    });
    worker.start();
    worker.stop();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(releaseCount, 1);
    assert.equal(executeCount, 0);
});

test("swarm orchestrates five read-only specialists with a concurrency cap and manager synthesis", async () => {
    const { executeSwarmTask } = require("./worker");
    const calls = [];
    let active = 0, peak = 0, callCount = 0;
    const result = await executeSwarmTask({ instruction: "Compare three approaches" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "test", apiKey: "test" },
        executeText: async (task) => {
            const currentCall = ++callCount;
            active++; peak = Math.max(peak, active);
            await new Promise((resolve) => setTimeout(resolve, 5));
            active--; calls.push(task.instruction);
            return currentCall <= 5 ? "Specialist report " + currentCall : "Manager synthesis";
        }
    });
    assert.equal(calls.length, 6);
    assert.equal(peak, 3, "provider fan-out never exceeds the configured cap");
    assert.match(calls[5], /SPECIALIST REPORTS/);
    assert.match(result, /5 specialist agents completed · 0 unavailable · 1 manager synthesis/);
    assert.match(result, /Manager synthesis/);
});
test("swarm fails closed without a configured model", async () => {
    const { executeSwarmTask } = require("./worker");
    await assert.rejects(() => executeSwarmTask({ instruction: "x" }, { env: {} }), /not configured/);
});

test("swarm roles can use separate user-configured models and endpoints", async () => {
    const { executeSwarmTask } = require("./worker");
    const configs = [];
    const env = {
        TRUST5_AI_MODEL: "default-model",
        TRUST5_AI_BASE_URL: "http://127.0.0.1:11434/v1",
        TRUST5_SWARM_RESEARCH_MODEL: "research-model",
        TRUST5_SWARM_RESEARCH_BASE_URL: "https://research.example/v1",
        TRUST5_SWARM_RESEARCH_API_KEY: "research-secret",
        TRUST5_SWARM_MANAGER_MODEL: "manager-model",
    };
    await executeSwarmTask({ instruction: "Test role routing" }, {
        env,
        executeText: async (_task, options) => { configs.push(options.config); return "report"; }
    });
    assert.equal(configs.length, 6);
    const research = configs.find((item) => item.model === "research-model");
    const manager = configs.find((item) => item.model === "manager-model");
    assert.ok(research);
    assert.equal(research.baseUrl, "https://research.example/v1");
    assert.equal(research.apiKey, "research-secret");
    assert.ok(configs.some((item) => item.model === "default-model"));
    assert.ok(manager, "manager gets its separately configured endpoint");
});

test("agent worker executes an approved tool call then returns the final model response", async () => {
    const { executeAgentTask } = require("./worker");
    const requests = [];
    const auditEvents = [];
    let call = 0;
    const result = await executeAgentTask({ instruction: "Inspect the project" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "tool-model", apiKey: "test" },
        toolHandler: async (name, args) => ({ name, workspaces: [{ id: "w1", name: "Trust5" }], args }),
        onToolEvent: async (event, tool) => auditEvents.push({ event, tool }),
        fetch: async (_url, options) => {
            requests.push(JSON.parse(options.body));
            call++;
            if (call === 1) return { ok: true, json: async () => ({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "list_workspaces", arguments: "{}" } }] } }] }) };
            return { ok: true, json: async () => ({ choices: [{ message: { content: "Found the Trust5 workspace." } }] }) };
        }
    });
    assert.equal(result, "Found the Trust5 workspace.");
    assert.equal(requests[0].tools.length, 6);
    assert.ok(requests[0].tools.some((tool) => tool.function.name === "launch_approved_app"));
    assert.equal(requests[1].messages.at(-1).role, "tool");
    assert.equal(requests[1].messages.at(-1).tool_call_id, "call-1");
    assert.deepEqual(auditEvents, [{ event: "tool-started", tool: "list_workspaces" }, { event: "tool-succeeded", tool: "list_workspaces" }]);
});

test("swarm specialists get read-only tools while the manager receives edit and maintenance tools", async () => {
    const { executeSwarmTask } = require("./worker");
    const toolSets = [];
    await executeSwarmTask({ instruction: "Review the project and propose a fix" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "test", apiKey: "test" },
        toolHandler: async () => ({}),
        executeText: async (_task, options) => { toolSets.push(options.tools.map((tool) => tool.function.name)); return "report"; }
    });
    assert.equal(toolSets.length, 6);
    assert.ok(toolSets[0].includes("read_file"));
    assert.equal(toolSets[0].includes("propose_edit"), false);
    assert.ok(toolSets.slice(0, 5).every((tools) => !tools.includes("propose_edit")), "all specialists remain read-only");
    assert.ok(toolSets[5].includes("propose_edit"));
    assert.ok(toolSets[5].includes("run_check"));
});

test("desktop screenshots from agent tools are passed as image input after the tool result", async () => {
    const { executeAgentTask } = require("./worker");
    const requests = [];
    let count = 0;
    await executeAgentTask({ instruction: "Inspect the desktop" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "vision-model", apiKey: "test" },
        toolHandler: async () => ({ success: true, screenshotBase64: "aGVsbG8=" }),
        fetch: async (_url, options) => {
            requests.push(JSON.parse(options.body));
            count++;
            if (count === 1) return { ok: true, json: async () => ({ choices: [{ message: { tool_calls: [{ id: "screen-1", function: { name: "desktop_action", arguments: "{\"action\":\"screenshot\"}" } }] } }] }) };
            return { ok: true, json: async () => ({ choices: [{ message: { content: "I can see the desktop." } }] }) };
        }
    });
    const messages = requests[1].messages;
    const toolIndex = messages.findIndex((message) => message.role === "tool" && message.tool_call_id === "screen-1");
    const imageIndex = messages.findIndex((message) => message.role === "user" && Array.isArray(message.content) && message.content.some((part) => part.type === "image_url"));
    assert.ok(toolIndex >= 0);
    assert.ok(imageIndex > toolIndex);
});

test("swarm keeps successful specialist reports when one model endpoint fails", async () => {
    const { executeSwarmTask } = require("./worker");
    const calls = [];
    const result = await executeSwarmTask({ instruction: "Assess this plan" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "test", apiKey: "test" },
        executeText: async (task) => {
            calls.push(task.instruction);
            if (task.instruction.includes("SPECIALIST ROLE: Planning specialist")) throw new Error("provider unavailable");
            return task.instruction.includes("SPECIALIST REPORTS") ? "Manager used partial reports" : "Useful specialist report";
        }
    });
    assert.match(result, /4 specialist agents completed · 1 unavailable/);
    assert.match(calls.at(-1), /SPECIALIST UNAVAILABLE/);
    assert.match(result, /Manager used partial reports/);
});

test("swarm stops clearly when every specialist fails", async () => {
    const { executeSwarmTask } = require("./worker");
    await assert.rejects(() => executeSwarmTask({ instruction: "Assess this plan" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "test", apiKey: "test" },
        executeText: async () => { throw new Error("offline"); }
    }), /All swarm specialists failed/);
});

test("agent worker resumes from a checkpoint and saves progress after tool results", async () => {
    const { executeAgentTask } = require("./worker");
    const requests = [];
    const checkpoints = [];
    let call = 0;
    const result = await executeAgentTask({ instruction: "Inspect the project", checkpoint: "Previously read package.json." }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "tool-model", apiKey: "test" },
        toolHandler: async (name, args) => ({ name, args, result: "package scripts inspected api_key=supersecret-value" }),
        onCheckpoint: async (checkpoint, progress) => checkpoints.push({ checkpoint, progress }),
        fetch: async (_url, options) => {
            requests.push(JSON.parse(options.body));
            call++;
            if (call === 1) return { ok: true, json: async () => ({ choices: [{ message: { tool_calls: [{ id: "call-checkpoint", type: "function", function: { name: "list_workspaces", arguments: "{}" } }] } }] }) };
            return { ok: true, json: async () => ({ choices: [{ message: { content: "Ready to continue." } }] }) };
        }
    });
    assert.equal(result, "Ready to continue.");
    assert.match(requests[0].messages[1].content, /Previously read package.json/);
    assert.equal(checkpoints.length, 1);
    assert.match(checkpoints[0].checkpoint, /package scripts inspected/);
    assert.doesNotMatch(checkpoints[0].checkpoint, /supersecret-value/);
    assert.ok(checkpoints[0].progress > 0 && checkpoints[0].progress <= 95);
});

test("build worker uses the staged-edit agent workflow", async () => {
    const { executeBuildTask } = require("./worker");
    let sent;
    const result = await executeBuildTask({ instruction: "Fix a failing test" }, {
        config: { baseUrl: "http://127.0.0.1:11434/v1", model: "test", apiKey: "test" },
        toolHandler: async () => ({ ok: true }),
        fetch: async (url, options) => {
            sent = JSON.parse(options.body);
            return { ok: true, json: async () => ({ choices: [{ message: { content: "Inspected the project and staged the fix for review." } }] }) };
        }
    });
    assert.match(sent.messages[0].content, /Trust5 Build Agent/);
    assert.match(sent.messages[0].content, /never apply edits yourself/);
    assert.ok(sent.tools.some((tool) => tool.function.name === "propose_edit"));
    assert.equal(result, "Inspected the project and staged the fix for review.");
});

test("keyless remote endpoints omit the Authorization header", async () => {
    let requestHeaders;
    const result = await executeTextTask({ instruction: "hello" }, {
        config: { baseUrl: "https://public.example/v1", model: "public-model", apiKey: "" },
        fetch: async (_url, options) => {
            requestHeaders = options.headers;
            return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "public result" } }] }) };
        }
    });
    assert.equal(result, "public result");
    assert.equal(requestHeaders.authorization, undefined);
});
