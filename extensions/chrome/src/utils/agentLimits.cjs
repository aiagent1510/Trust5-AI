/**
 * Pure helpers for browser-agent iteration limits shared by the extension and
 * Node tests. Kept free of browser APIs so runaway-task protection can be
 * regression-tested without launching Chrome.
 */

const AGENT_MAX_STEPS_DEFAULT = 50;
const AGENT_MAX_STEPS_MIN = 1;
const AGENT_MAX_STEPS_MAX = 500;

/**
 * Normalise the configured maximum browser-agent iteration count.
 * Invalid, missing or out-of-range values fall back to the default so a
 * corrupted preference can never disable the safety limit or produce an
 * unusable value of 0.
 *
 * @param {*} value - Stored preference value (agentMaxSteps)
 * @returns {number} Integer between 1 and 500 (default 50)
 */
function normalizeAgentMaxSteps(value) {
    const parsed = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(parsed)) return AGENT_MAX_STEPS_DEFAULT;
    const integer = Math.floor(parsed);
    if (integer < AGENT_MAX_STEPS_MIN) return AGENT_MAX_STEPS_DEFAULT;
    if (integer > AGENT_MAX_STEPS_MAX) return AGENT_MAX_STEPS_MAX;
    return integer;
}

/**
 * Build the side-panel message shown when a browser task hits its step limit.
 *
 * @param {number} maxSteps - Effective maximum steps
 * @returns {string} Clear user-facing explanation
 */
function describeIterationLimit(maxSteps) {
    return "The browser task reached its safety limit of " + maxSteps +
        " steps and stopped without completing everything. Give it a more specific instruction, " +
        "or raise the step limit in Trust5 settings (Browser agent safety section).";
}

module.exports = {
    AGENT_MAX_STEPS_DEFAULT,
    AGENT_MAX_STEPS_MIN,
    AGENT_MAX_STEPS_MAX,
    normalizeAgentMaxSteps,
    describeIterationLimit,
};
