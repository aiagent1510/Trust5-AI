/**
 * Browser helper that builds a real completion function for the swarm engine
 * on top of the existing provider router. The engine calls this with structured
 * arguments; this adapts it to chatCompletionStream and accumulates the stream.
 */
import { chatCompletionStream } from "../ai/providerRouter.js";
import usageTracker from "../ai/usageTracker.js";

export function createSwarmComplete({ usageTracker: tracker = usageTracker } = {}) {
    return async function complete({ messages, specialistId, subtask, round = 1, sharedContext } = {}) {
        const promptText = (messages || []).map((m) => (m.content || "")).join("\n");
        let text = "";
        await chatCompletionStream(messages || [], (chunk) => { text += chunk; }, {});
        if (tracker) {
            tracker.record({
                specialistId: specialistId || "unknown",
                promptTokens: tracker.estimateTokens(promptText),
                completionTokens: tracker.estimateTokens(text),
                round,
                at: new Date().toISOString(),
            });
        }
        return text;
    };
}

export default createSwarmComplete;