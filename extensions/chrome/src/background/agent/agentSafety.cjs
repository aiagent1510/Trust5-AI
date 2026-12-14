/**
 * Safety limits for browser-agent execution.
 * Kept free of browser APIs so the policy can be regression-tested in Node.
 */
const MAX_AGENT_ITERATIONS = 30;

const APPROVAL_REQUIRED_ACTIONS = new Set([
    "type", "key", "hold_key", "left_click", "double_click", "triple_click",
    "right_click", "middle_click", "left_click_drag", "left_mouse_down", "left_mouse_up",
]);

function requiresUserApproval(actionName) {
    return APPROVAL_REQUIRED_ACTIONS.has(String(actionName || "").toLowerCase());
}

function hasReachedAgentIterationLimit(iterationCount, limit = MAX_AGENT_ITERATIONS) {
    return Number.isInteger(iterationCount) &&
        Number.isInteger(limit) &&
        limit > 0 &&
        iterationCount >= limit;
}

module.exports = { MAX_AGENT_ITERATIONS, APPROVAL_REQUIRED_ACTIONS, requiresUserApproval, hasReachedAgentIterationLimit };
