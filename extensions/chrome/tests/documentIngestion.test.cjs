const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const babel = require("@babel/core");

function loadIngestion(pdfPages) {
    const source = fs.readFileSync(path.join(__dirname, "../src/services/files/documentIngestion.js"), "utf8");
    const compiled = babel.transformSync(source, { presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" }, modules: "commonjs" }]] }).code;
    const mod = new Module(path.join(__dirname, "documentIngestion.generated.cjs"), module);
    mod.filename = path.join(__dirname, "documentIngestion.generated.cjs"); mod.paths = module.paths;
    mod.require = (id) => {
        if (id === "fflate") return { unzipSync: () => ({}), strFromU8: () => "" };
        if (id === "pdfjs-dist/legacy/build/pdf.mjs") return { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve({ numPages: pdfPages.length, getPage: async (page) => ({ getTextContent: async () => ({ items: pdfPages[page - 1] }), cleanup() {} }) }) }) };
        return require(id);
    };
    mod._compile(compiled, mod.filename);
    return mod.exports.extractDocumentFile;
}

function pdfFile(itemsByPage) {
    return { name: "sample.pdf", arrayBuffer: async () => Uint8Array.from([37, 80, 68, 70]).buffer, itemsByPage };
}

test("PDF ingestion extracts selectable text page by page and preserves line breaks", async () => {
    const extract = loadIngestion([[{ str: "First line", hasEOL: true }, { str: "Second line" }], [{ str: "Page two" }]]);
    const result = await extract(pdfFile());
    assert.match(result, /\[PDF page 1\]\nFirst line\nSecond line/);
    assert.match(result, /\[PDF page 2\]\nPage two/);
});

test("PDF ingestion gives a clear message for scanned PDFs with no text layer", async () => {
    const extract = loadIngestion([[]]);
    await assert.rejects(extract(pdfFile()), /no selectable text.*scanned image.*OCR is not available/i);
});
