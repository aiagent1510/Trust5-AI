const test = require("node:test");
const assert = require("node:assert/strict");
const { strToU8, zipSync } = require("fflate");
const {
    MAX_INPUT_BYTES,
    ensureInputSize,
    ensureExtractedTextSize,
    unzipWithLimits,
} = require("../src/services/files/documentArchiveUtils.cjs");

test("file and extracted text limits are explicit", () => {
    assert.equal(ensureInputSize(new Uint8Array([1, 2, 3])), undefined);
    assert.throws(() => ensureInputSize({ length: MAX_INPUT_BYTES + 1 }), /25 MB/);
    assert.equal(ensureExtractedTextSize("short"), "short");
    assert.throws(() => ensureExtractedTextSize("x".repeat(2 * 1024 * 1024 + 1)), /2 MB/);
});

test("ZIP extraction permits small supported archives", () => {
    const archive = zipSync({ "notes.txt": strToU8("hello"), "folder/data.csv": strToU8("a,b") });
    const files = unzipWithLimits(archive);
    assert.equal(new TextDecoder().decode(files["notes.txt"]), "hello");
    assert.equal(new TextDecoder().decode(files["folder/data.csv"]), "a,b");
});

test("ZIP extraction rejects archives with too many entries before unpacking", () => {
    const contents = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`${i}.txt`, new Uint8Array()]));
    const archive = zipSync(contents);
    assert.throws(() => unzipWithLimits(archive), /more than 100 files/);
});

test("ZIP extraction rejects excessive declared expansion before allocating contents", () => {
    const archive = zipSync({ "large.txt": strToU8("x".repeat(16 * 1024 * 1024)) });
    assert.throws(() => unzipWithLimits(archive), /15 MB extraction limit/);
});
