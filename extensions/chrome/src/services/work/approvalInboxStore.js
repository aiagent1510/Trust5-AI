import approvalsInbox from "./approvalsInbox.cjs";

const {
    readInbox,
    addInboxRequest,
    removeInboxRequest,
    removeInboxForTask,
    makeParkedRequest,
    matchesParkedGrant,
    parkedTitle,
} = approvalsInbox;

const STORAGE_KEY = "trust5.approvalInbox.v1";

function storage() {
    if (!globalThis.chrome?.storage?.local) {
        throw new Error("Trust5 local storage is unavailable in this context.");
    }
    return globalThis.chrome.storage.local;
}

async function readRaw() {
    const stored = await storage().get(STORAGE_KEY);
    return stored?.[STORAGE_KEY];
}

async function writeInbox(inbox) {
    await storage().set({ [STORAGE_KEY]: inbox });
    return inbox;
}

/** List parked requests; expired entries are dropped on read. */
export async function listInboxItems(options = {}) {
    return readInbox(await readRaw(), options);
}

/** Park one request for a person to approve. One pending request per task. */
export async function parkInboxRequest(item) {
    const next = addInboxRequest(await readRaw(), item);
    await writeInbox(next);
    return next;
}

/** Build and park a request from a task and tool-call details in one step. */
export async function parkForTask({ id, task, details, url, now }) {
    const item = makeParkedRequest({ id, task, details, url, now });
    if (!item) return listInboxItems();
    return parkInboxRequest(item);
}

export async function declineInboxRequest(id) {
    const next = removeInboxRequest(await readRaw(), id);
    await writeInbox(next);
    return next;
}

/**
 * Approve a parked request. Returns the single-use grant for the matching
 * origin + tool + label, or null when the request is gone or expired.
 */
export async function approveInboxRequest(id, options = {}) {
    const inbox = readInbox(await readRaw(), options);
    const parked = inbox.find((item) => item.id === id) || null;
    if (!parked) return null;
    await writeInbox(removeInboxRequest(inbox, id, options));
    return { grant: parked, title: parkedTitle(parked) };
}

export async function clearInboxForTask(taskId) {
    const next = removeInboxForTask(await readRaw(), taskId);
    await writeInbox(next);
    return next;
}

/** True only when the resumed action matches exactly what the user approved. */
export function grantMatchesRequest(parked, request) {
    return matchesParkedGrant(parked, request);
}

export const APPROVAL_INBOX_STORAGE_KEY = STORAGE_KEY;
