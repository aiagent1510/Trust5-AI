const ALLOWED_IMAGE_MIME_TYPES = Object.freeze(["image/jpeg", "image/png", "image/webp"]);
const MAX_IMAGES_PER_MESSAGE = 3;
const MAX_IMAGE_BASE64_LENGTH = 5 * 1024 * 1024;

function normalizeImageAttachments(images) {
    if (images === undefined || images === null) return [];
    if (!Array.isArray(images)) throw new Error("Image attachments must be an array.");
    if (images.length > MAX_IMAGES_PER_MESSAGE) {
        throw new Error("A message can include no more than " + MAX_IMAGES_PER_MESSAGE + " images.");
    }

    return images.map((image, index) => {
        if (!image || typeof image !== "object") {
            throw new Error("Image attachment " + (index + 1) + " is invalid.");
        }
        const mimeType = String(image.mimeType || "").toLowerCase();
        const data = String(image.data || "").trim();
        if (!ALLOWED_IMAGE_MIME_TYPES.includes(mimeType)) {
            throw new Error("Image attachment " + (index + 1) + " must be JPEG, PNG or WebP.");
        }
        if (!data || data.length > MAX_IMAGE_BASE64_LENGTH || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
            throw new Error("Image attachment " + (index + 1) + " is empty, too large or not valid base64 data.");
        }
        return { mimeType, data };
    });
}

function imagesForOllama(message) {
    const images = normalizeImageAttachments(message.images);
    const result = { role: message.role, content: message.content };
    if (images.length) result.images = images.map((image) => image.data);
    return result;
}

function imagesForOpenAI(message) {
    const images = normalizeImageAttachments(message.images);
    if (!images.length) return { role: message.role, content: message.content };
    return {
        role: message.role,
        content: [
            ...images.map((image) => ({
                type: "image_url",
                image_url: { url: "data:" + image.mimeType + ";base64," + image.data, detail: "high" },
            })),
            { type: "text", text: message.content },
        ],
    };
}

function imagesForAnthropic(message) {
    const images = normalizeImageAttachments(message.images);
    if (!images.length) return { role: message.role, content: message.content };
    return {
        role: message.role,
        content: [
            ...images.map((image) => ({
                type: "image",
                source: { type: "base64", media_type: image.mimeType, data: image.data },
            })),
            { type: "text", text: message.content },
        ],
    };
}

function imagesForGemini(message) {
    const images = normalizeImageAttachments(message.images);
    return {
        role: message.role === "assistant" ? "model" : "user",
        parts: [
            ...images.map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.data } })),
            { text: message.content },
        ],
    };
}

function hasImageAttachments(messages) {
    return Array.isArray(messages) && messages.some((message) => (
        message && Array.isArray(message.images) && message.images.length > 0
    ));
}

module.exports = {
    ALLOWED_IMAGE_MIME_TYPES,
    MAX_IMAGES_PER_MESSAGE,
    MAX_IMAGE_BASE64_LENGTH,
    normalizeImageAttachments,
    imagesForOllama,
    imagesForOpenAI,
    imagesForAnthropic,
    imagesForGemini,
    hasImageAttachments,
};
