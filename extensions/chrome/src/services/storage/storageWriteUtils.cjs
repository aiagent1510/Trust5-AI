/**
 * Pure helpers for storage write failures shared by the extension and Node tests.
 * Kept free of browser APIs so silent-failure handling can be regression-tested
 * without launching Chrome.
 */

/**
 * Build a descriptive Error for a failed storage write operation.
 * Storage writes must never resolve silently: the caller needs to know the
 * key, the operation and the underlying reason so user data is not lost
 * without notification.
 *
 * @param {string} key - Storage key the operation targeted
 * @param {string} operation - Operation that failed ("set", "remove", "clear")
 * @param {string|Error} detail - Underlying chrome.runtime.lastError message or thrown error
 * @returns {Error} Error with a human-readable diagnostic message
 */
function storageWriteError(key, operation, detail) {
    const reason = detail instanceof Error ? detail.message : String(detail || "unknown storage failure");
    const target = key ? " for key \"" + key + "\"" : "";
    return new Error(
        "Could not " + String(operation || "write").toLowerCase() + " data" + target +
        " using chrome.storage: " + reason
    );
}

/**
 * Extract the message from a thrown error or rejection value.
 * Keeps diagnostics useful for non-Error rejections (strings, objects).
 *
 * @param {string|Error|*} error - Thrown value
 * @returns {string} Best-effort error message
 */
function describeError(error) {
    if (error instanceof Error) return error.message;
    if (typeof error === "string" && error.trim()) return error;
    if (error === null || error === undefined) return "unknown error";
    try {
        const text = String(error);
        const unhelpful = !text || ["undefined", "null", "[object object]"].includes(text.toLowerCase());
        return unhelpful ? "unknown error" : text;
    } catch (_) {
        return "unknown error";
    }
}

module.exports = { storageWriteError, describeError };
