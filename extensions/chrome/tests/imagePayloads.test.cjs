const test = require("node:test");
const assert = require("node:assert/strict");
const {
    normalizeImageAttachments,
    imagesForOllama,
    imagesForOpenAI,
    imagesForAnthropic,
    imagesForGemini,
    hasImageAttachments,
} = require("../src/services/ai/imagePayloads.cjs");

const image = { mimeType: "image/jpeg", data: "aGVsbG8=" };

test("image attachments are validated and normalized without changing their bytes", () => {
    assert.deepEqual(normalizeImageAttachments([image]), [image]);
    assert.deepEqual(normalizeImageAttachments(undefined), []);
    assert.throws(() => normalizeImageAttachments([{ mimeType: "image/svg+xml", data: "aGVsbG8=" }]), /JPEG, PNG or WebP/);
    assert.throws(() => normalizeImageAttachments([{ mimeType: "image/jpeg", data: "not base64!" }]), /valid base64/);
    assert.throws(() => normalizeImageAttachments(Array.from({ length: 4 }, () => image)), /no more than 3 images/);
});

test("Ollama receives raw base64 image data in its images array", () => {
    assert.deepEqual(imagesForOllama({ role: "user", content: "Read this", images: [image] }), {
        role: "user", content: "Read this", images: ["aGVsbG8="],
    });
});

test("OpenAI chat completions receives a data URL image content block", () => {
    const message = imagesForOpenAI({ role: "user", content: "Read this", images: [image] });
    assert.equal(message.content[0].type, "image_url");
    assert.equal(message.content[0].image_url.url, "data:image/jpeg;base64,aGVsbG8=");
    assert.deepEqual(message.content[1], { type: "text", text: "Read this" });
});

test("Anthropic receives a base64 image block and text block", () => {
    const message = imagesForAnthropic({ role: "user", content: "Read this", images: [image] });
    assert.deepEqual(message.content[0], {
        type: "image", source: { type: "base64", media_type: "image/jpeg", data: "aGVsbG8=" },
    });
    assert.deepEqual(message.content[1], { type: "text", text: "Read this" });
});

test("Gemini receives inlineData before the prompt text", () => {
    const message = imagesForGemini({ role: "user", content: "Read this", images: [image] });
    assert.deepEqual(message, {
        role: "user",
        parts: [{ inlineData: { mimeType: "image/jpeg", data: "aGVsbG8=" } }, { text: "Read this" }],
    });
    assert.equal(imagesForGemini({ role: "assistant", content: "Hello" }).role, "model");
});

test("image detection is true only when a message actually contains images", () => {
    assert.equal(hasImageAttachments([{ role: "user", content: "Hello" }]), false);
    assert.equal(hasImageAttachments([{ role: "user", content: "Read this", images: [image] }]), true);
});
