/**
 * Pure helpers for debugger (CDP) health checks shared by the extension and
 * Node tests. Kept free of browser APIs so health-check classification can be
 * regression-tested without launching Chrome.
 */

/**
 * Decide whether a Runtime.evaluate CDP response proves the debugger is alive.
 *
 * chrome.debugger.sendCommand resolves with the full CDP response envelope,
 * e.g. { result: { type: "number", value: 2 } } for expression "1+1".
 * Comparing the envelope itself (or envelope.result) to the expected number
 * always fails, which made healthy debuggers look unhealthy and caused
 * needless detach/re-attach churn.
 *
 * @param {*} cdpResponse - Raw response object resolved by chrome.debugger.sendCommand
 * @param {number} expected - Expected numeric value of the expression (default 2)
 * @returns {boolean} True when the response carries the expected value
 */
function isRuntimeEvaluationHealthy(cdpResponse, expected = 2) {
    const value = cdpResponse && typeof cdpResponse === "object"
        ? cdpResponse.result && typeof cdpResponse.result === "object"
            ? cdpResponse.result.value
            : undefined
        : undefined;
    return value === expected;
}

module.exports = { isRuntimeEvaluationHealthy };

[executed on device: DESKTOP-E6D7TMP (08e7ead1-93fb-4284-9a22-a4c63919de08)]