import storageManager from "../storage/storageManager";
import { StorageCategoryEnum } from "../storage/enums";
import { API_URL, selectRelease, isUpdateAvailable } from "./releaseFeed.cjs";

const ALARM_NAME = "trust5-stable-update-check";
const PERIOD_MINUTES = 24 * 60;
const LAST_NOTIFIED_KEY = "trust5UpdateLastNotifiedTag";
async function permissionGranted() {
    return new Promise((resolve) => chrome.permissions.contains({ origins: ["https://api.github.com/*"] }, resolve));
}
export async function checkOfficialRelease(fetchImpl = fetch) {
    if (!(await permissionGranted())) return null;
    const channel = await storageManager.getValue(StorageCategoryEnum.Preferences, "updateChannel").catch(() => "stable");
    const response = await fetchImpl(API_URL, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store", credentials: "omit" });
    if (!response.ok) throw new Error("GitHub release check returned HTTP " + response.status + ".");
    const raw = await response.text();
    if (raw.length > 2_000_000) throw new Error("GitHub release metadata exceeded the safe response limit.");
    const release = selectRelease(JSON.parse(raw), channel === "beta" ? "beta" : "stable");
    const currentVersion = chrome.runtime.getManifest().version;
    return release && isUpdateAvailable(currentVersion, release) ? { release, currentVersion } : null;
}
export async function runScheduledUpdateCheck(fetchImpl = fetch) {
    const enabled = await storageManager.getValue(StorageCategoryEnum.Preferences, "updateChecksEnabled").catch(() => false);
    if (!enabled) return null;
    const update = await checkOfficialRelease(fetchImpl);
    if (!update) return null;
    const lastNotified = await new Promise((resolve) => chrome.storage.local.get([LAST_NOTIFIED_KEY], (data) => resolve(data?.[LAST_NOTIFIED_KEY] || "")));
    if (lastNotified === update.release.tag_name) return update;
    await new Promise((resolve) => chrome.notifications.create("trust5-update-available", {
        type: "basic", iconUrl: chrome.runtime.getURL("images/icon128.png"),
        title: "Trust5 update available · " + update.release.tag_name,
        message: "Review the release in Trust5 Settings. Update downloads are verified before saving.",
        buttons: [{ title: "Review update" }], priority: 1,
    }, resolve));
    await new Promise((resolve) => chrome.storage.local.set({ [LAST_NOTIFIED_KEY]: update.release.tag_name }, resolve));
    return update;
}
export async function scheduleUpdateChecks() {
    const enabled = await storageManager.getValue(StorageCategoryEnum.Preferences, "updateChecksEnabled").catch(() => false);
    if (!enabled || !(await permissionGranted())) {
        await chrome.alarms.clear(ALARM_NAME);
        return false;
    }
    await chrome.alarms.create(ALARM_NAME, { delayInMinutes: 1, periodInMinutes: PERIOD_MINUTES });
    return true;
}
export { ALARM_NAME, PERIOD_MINUTES };
