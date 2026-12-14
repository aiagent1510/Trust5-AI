const test = require("node:test");
const assert = require("node:assert/strict");
const { isRuntimeEvaluationHealthy } = require("../src/utils/cdpHealthUtils.cjs");

// Regression test for the Stage 1 audit false-negative: chrome.debugger
// sendCommand resolves with the CDP envelope { result: { value } }, and the
// old health check compared that envelope directly to 2, so every healthy
// debugger was reported unhealthy and torn down unnecessarily.

test("healthy CDP responses are recognised through the response envelope", () => {
    assert.equal(isRuntimeEvaluationHealthy({ result: { type: "number", value: 2, description: "2" } }), true);
    assert.equal(isRuntimeEvaluationHealthy({ result: { value: 2 } }, 2), true);
    assert.equal(isRuntimeEvaluationHealthy({ result: { value: 7 } }, 7), true);
});

test("unhealthy or malformed CDP responses are still reported unhealthy", () => {
    assert.equal(isRuntimeEvaluationHealthy({ result: { type: "number", value: 3 } }), false);
    assert.equal(isRuntimeEvaluationHealthy({ result: { type: "object", value: {} } }), false);
    assert.equal(isRuntimeEvaluationHealthy({ result: undefined }), false);
    assert.equal(isRuntimeEvaluationHealthy({}), false);
    assert.equal(isRuntimeEvaluationHealthy(null), false);
    assert.equal(isRuntimeEvaluationHealthy(undefined), false);
    // A raw value (no envelope) must not be mistaken for a healthy response.
    assert.equal(isRuntimeEvaluationHealthy(2), false);
    assert.equal(isRuntimeEvaluationHealthy({ result: 2 }), false);
});
