const { unzipSync } = require("fflate");

const MAX_INPUT_BYTES = 25 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 100;
const MAX_ARCHIVE_ENTRY_BYTES = 15 * 1024 * 1024;
const MAX_ARCHIVE_EXPANDED_BYTES = 50 * 1024 * 1024;
const MAX_EXTRACTED_TEXT_CHARS = 2 * 1024 * 1024;

function ensureInputSize(bytes, label = "File") {
    if (!bytes || typeof bytes.length !== "number") throw new Error(label + " could not be read.");
    if (bytes.length > MAX_INPUT_BYTES) {
        throw new Error(label + " exceeds the 25 MB import limit.");
    }
}

/**
 * Inspect ZIP central-directory metadata before extraction. fflate's filter runs
 * before each entry is inflated, so oversized archives are rejected without
 * allocating their decompressed contents.
 */
function unzipWithLimits(bytes) {
    ensureInputSize(bytes, "Archive");
    let entryCount = 0;
    let expandedBytes = 0;
    return unzipSync(bytes, {
        filter(file) {
            entryCount += 1;
            if (entryCount > MAX_ARCHIVE_ENTRIES) {
                throw new Error("Archive contains more than 100 files.");
            }
            const originalSize = Number(file.originalSize);
            if (!Number.isSafeInteger(originalSize) || originalSize < 0) {
                throw new Error("Archive contains an invalid entry size.");
            }
            if (originalSize > MAX_ARCHIVE_ENTRY_BYTES) {
                throw new Error("An archive entry exceeds the 15 MB extraction limit.");
            }
            expandedBytes += originalSize;
            if (expandedBytes > MAX_ARCHIVE_EXPANDED_BYTES) {
                throw new Error("Archive expands beyond the 50 MB extraction limit.");
            }
            return true;
        },
    });
}

function ensureExtractedTextSize(text) {
    if (String(text || "").length > MAX_EXTRACTED_TEXT_CHARS) {
        throw new Error("Extracted text exceeds the 2 MB import limit.");
    }
    return text;
}

module.exports = {
    MAX_INPUT_BYTES,
    MAX_ARCHIVE_ENTRIES,
    MAX_ARCHIVE_ENTRY_BYTES,
    MAX_ARCHIVE_EXPANDED_BYTES,
    MAX_EXTRACTED_TEXT_CHARS,
    ensureInputSize,
    ensureExtractedTextSize,
    unzipWithLimits,
};
