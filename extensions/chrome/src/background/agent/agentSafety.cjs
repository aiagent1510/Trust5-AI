/**
 * Safety limits for browser-agent execution.
 * Kept free of browser APIs so the policy can be regression-tested in Node.
 */
const MAX_AGENT_ITERATIONS = 30;

function hasReachedAgentIterationLimit(iterationCount, limit = MAX_AGENT_ITERATIONS) {
    return Number.isInteger(iterationCount) &&
        Number.isInteger(limit) &&
        limit > 0 &&
        iterationCount >= limit;
}

module.exports = { MAX_AGENT_ITERATIONS, hasReachedAgentIterationLimit };
