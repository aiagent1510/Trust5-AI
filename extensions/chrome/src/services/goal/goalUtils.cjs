"use strict";

/**
 * Pure helpers for the Trust5 persistent goal (ChatGPT "Goal" parity).
 * A goal is a short directive that stays attached to every request until it
 * is cleared, so long-running intentions survive conversation turns.
 */

const MAX_GOAL_CHARS = 2000;

function normalizeGoalText(value) {
    return String(value || "").trim().slice(0, MAX_GOAL_CHARS);
}

function formatGoalDirective(goal) {
    const text = normalizeGoalText(goal);
    if (!text) return "";
    return "CURRENT GOAL (set by the user; keep every answer working towards it until the user changes or clears it):\n" + text;
}

function goalProgressSummary(goal, userMessages = 0) {
    const text = normalizeGoalText(goal);
    if (!text) return "";
    return "Goal in progress: " + text.slice(0, 120) + (text.length > 120 ? "…" : "") + " · " + userMessages + " messages so far";
}

module.exports = {
    MAX_GOAL_CHARS,
    normalizeGoalText,
    formatGoalDirective,
    goalProgressSummary,
};
