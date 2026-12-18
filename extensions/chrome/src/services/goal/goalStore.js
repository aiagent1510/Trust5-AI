import { StorageCategoryEnum } from "../storage/enums";
import storageManager from "../storage/storageManager";
import { normalizeGoalText } from "./goalUtils.cjs";

const GOAL_KEY = "assistantGoal";

export async function getGoal() {
    const value = await storageManager.getValue(StorageCategoryEnum.Preferences, GOAL_KEY);
    return normalizeGoalText(value);
}

export async function setGoal(goal) {
    const text = normalizeGoalText(goal);
    await storageManager.setValue(StorageCategoryEnum.Preferences, GOAL_KEY, text);
    return text;
}

export async function clearGoal() {
    await storageManager.setValue(StorageCategoryEnum.Preferences, GOAL_KEY, "");
    return "";
}
