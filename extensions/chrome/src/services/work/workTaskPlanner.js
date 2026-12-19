import { chatCompletion } from "../ai/providerRouter";
import {
    SYSTEM_PROMPT,
    buildPlannerUserPrompt,
    parsePlannerResponse,
    confirmPlannedAction,
    confirmPlan,
} from "./desktopActionPlanner.cjs";

export async function planWorkTaskAction(instruction) {
    const prompt = buildPlannerUserPrompt(instruction);
    const reply = await chatCompletion([{ role: "user", content: prompt }], { systemPrompt: SYSTEM_PROMPT });
    return parsePlannerResponse(reply);
}

export function confirmedActionPayload(action) {
    return confirmPlannedAction(action, true);
}

export function confirmedPlanPayload(actions) {
    return confirmPlan(actions, true);
}
