const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { selectKnowledgeSourceContext } = require("../src/services/files/knowledgeSourceView.cjs");

test("knowledge source view returns only the selected excerpt and adjacent extracted context", () => {
    const document = { id: "d1", name: "report.pdf", type: "pdf", size: 99, characterCount: 100 };
    const chunks = [0, 1, 2, 3].map((index) => ({ documentId: "d1", index, startChar: index * 20, endChar: index * 20 + 19, content: "Excerpt " + index, embedding: [1, 2, 3] }));
    const view = selectKnowledgeSourceContext(document, chunks.reverse(), 2);
    assert.deepEqual(view, {
        document: { id: "d1", name: "report.pdf", type: "pdf", characterCount: 100 },
        selectedChunkIndex: 2,
        totalChunks: 4,
        chunks: [
            { index: 1, startChar: 20, endChar: 39, content: "Excerpt 1", selected: false },
            { index: 2, startChar: 40, endChar: 59, content: "Excerpt 2", selected: true },
            { index: 3, startChar: 60, endChar: 79, content: "Excerpt 3", selected: false },
        ],
    });
});

test("evidence buttons route to the packaged options page source viewer with document and chunk IDs", () => {
    const userMessage = fs.readFileSync(path.join(__dirname, "../src/chat/UserMessage.jsx"), "utf8");
    const chat = fs.readFileSync(path.join(__dirname, "../src/chat/ChatApp.jsx"), "utf8");
    const options = fs.readFileSync(path.join(__dirname, "../src/options/index.js"), "utf8");
    assert.match(userMessage, /chrome\.runtime\.getManifest\(\)\.options_ui\?\.page/);
    assert.match(userMessage, /sourceDocument/);
    assert.match(userMessage, /sourceChunk/);
    assert.match(chat, /documentId: item\.documentId, chunkIndex: item\.chunkIndex/);
    assert.match(options, /KnowledgeSourceViewer/);
});

test("knowledge source view fails closed for deleted documents, missing chunks, or invalid index", () => {
    assert.equal(selectKnowledgeSourceContext(null, [], 0), null);
    assert.equal(selectKnowledgeSourceContext({ id: "d1" }, [{ id: "other:0", documentId: "other", index: 0 }], 0), null);
    assert.equal(selectKnowledgeSourceContext({ id: "d1" }, [{ documentId: "d1", index: 0 }], -1), null);
});
