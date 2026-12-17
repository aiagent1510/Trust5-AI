const test = require("node:test");
const assert = require("node:assert/strict");
const { getImageAttachmentError, MAX_IMAGE_BYTES, MAX_IMAGES_PER_MESSAGE } = require("../src/chat/imageAttachmentPolicy.cjs");

test("image attachment policy accepts supported, bounded static image types", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp"]) assert.equal(getImageAttachmentError({ type, size: MAX_IMAGE_BYTES }, 0), "");
});

test("image attachment policy rejects SVG, unsupported animation, oversize, empty, and excess images", () => {
    assert.match(getImageAttachmentError({ type: "image/svg+xml", size: 50 }, 0), /Only PNG/);
    assert.match(getImageAttachmentError({ type: "image/gif", size: 50 }, 0), /Only PNG/);
    assert.match(getImageAttachmentError({ type: "image/png", size: MAX_IMAGE_BYTES + 1 }, 0), /3 MB/);
    assert.match(getImageAttachmentError({ type: "image/png", size: 0 }, 0), /3 MB/);
    assert.match(getImageAttachmentError({ type: "image/jpeg", size: 2 }, MAX_IMAGES_PER_MESSAGE), /at most two images/);
});
