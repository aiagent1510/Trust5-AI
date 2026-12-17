"use strict";
const MAX_IMAGE_BYTES = 3_000_000;
const MAX_IMAGES_PER_MESSAGE = 2;
const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
function getImageAttachmentError(file, existingCount = 0) {
    if (!file || !ALLOWED_IMAGE_TYPES.has(file.type)) return "Only PNG, JPEG, and WebP images are supported; SVG and animated image formats are not accepted.";
    if (!Number.isFinite(file.size) || file.size < 1 || file.size > MAX_IMAGE_BYTES) return "Image attachments must be 3 MB or smaller.";
    if (!Number.isInteger(existingCount) || existingCount < 0 || existingCount >= MAX_IMAGES_PER_MESSAGE) return "A message can include at most two images, including a captured screen frame.";
    return "";
}
module.exports = { MAX_IMAGE_BYTES, MAX_IMAGES_PER_MESSAGE, ALLOWED_IMAGE_TYPES, getImageAttachmentError };
