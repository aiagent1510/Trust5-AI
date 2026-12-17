const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const babel = require("@babel/core");

function loadIngestion(pdfPages, ocrText = "") {
    const source = fs.readFileSync(path.join(__dirname, "../src/services/files/documentIngestion.js"), "utf8");
    const compiled = babel.transformSync(source, { presets: [[require.resolve("@babel/preset-env"), { targets: { node: "current" }, modules: "commonjs" }]] }).code;
    const mod = new Module(path.join(__dirname, "documentIngestion.generated.cjs"), module);
    mod.filename = path.join(__dirname, "documentIngestion.generated.cjs"); mod.paths = module.paths;
    mod.require = (id) => {
        if (id === "fflate") return { unzipSync: () => ({}), strFromU8: (bytes) => new TextDecoder().decode(bytes) };
        if (id === "pdfjs-dist/legacy/build/pdf.mjs") return { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve({ numPages: pdfPages.length, getPage: async (page) => ({ getTextContent: async () => ({ items: pdfPages[page - 1] }), getViewport: () => ({ width: 600, height: 800 }), render: async () => ({ promise: Promise.resolve() }), cleanup() {} }), destroy: async () => {} }) }) };
        if (id === "tesseract.js") return { OEM: { LSTM_ONLY: 1 }, createWorker: async (_language, _oem, options) => ({ options, recognize: async () => ({ data: { text: ocrText } }), terminate: async () => {} }) };
        return require(id);
    };
    mod._compile(compiled, mod.filename);
    return mod.exports;
}

function pdfFile(itemsByPage) {
    return { name: "sample.pdf", arrayBuffer: async () => Uint8Array.from([37, 80, 68, 70]).buffer, itemsByPage };
}

test("spreadsheet extraction labels formula cached results and never implies recalculation", () => {
    const { formatSpreadsheetCell } = loadIngestion([]);
    assert.equal(formatSpreadsheetCell("B2", "42", "SUM(B3:B4)"), "B2=42 [cached result; Trust5 does not recalculate formulas] [formula: =SUM(B3:B4)]");
    assert.equal(formatSpreadsheetCell("C2", "", "A2*B2"), "C2= [cached result unavailable; Trust5 does not calculate formulas] [formula: =A2*B2]");
    assert.equal(formatSpreadsheetCell("A1", "Revenue"), "A1=Revenue");
});

test("Excel chart summaries extract titles, series, formulas, and cached category/value data", () => {
    const { extractChartSummaries } = loadIngestion([]);
    const xml = `<c:chartSpace><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>Quarterly Revenue</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:pt idx="0"><c:v>Sales</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:f>Sheet1!$A$2:$A$3</c:f><c:strCache><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Sheet1!$B$2:$B$3</c:f><c:numCache><c:pt idx="0"><c:v>12</c:v></c:pt><c:pt idx="1"><c:v>18</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const result = extractChartSummaries({ "xl/charts/chart1.xml": new TextEncoder().encode(xml) });
    assert.equal(result.length, 1);
    assert.match(result[0], /Quarterly Revenue/);
    assert.match(result[0], /Series 1: Sales/);
    assert.match(result[0], /categories from Sheet1!\$A\$2:\$A\$3/);
    assert.match(result[0], /categories: Q1, Q2/);
    assert.match(result[0], /values from Sheet1!\$B\$2:\$B\$3/);
    assert.match(result[0], /values: 12, 18/);
});

test("PDF ingestion extracts selectable text page by page and preserves line breaks", async () => {
    const originalChrome = global.chrome;
    const originalDocument = global.document;
    global.chrome = { runtime: { getURL: (asset) => "chrome-extension://trust5/" + asset } };
    global.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) };
    try {
        const extract = loadIngestion([[{ str: "First line", hasEOL: true }, { str: "Second line" }], [{ str: "This is the second page text with enough words." }]]).extractDocumentFile;
        const result = await extract(pdfFile());
        assert.match(result, /\[PDF page 1\]\nFirst line\nSecond line/);
        assert.match(result, /\[PDF page 2\]\nThis is the second page text/);
    } finally { global.chrome = originalChrome; global.document = originalDocument; }
});

test("scanned PDF pages are OCRed locally and returned with page labels", async () => {
    const originalChrome = global.chrome;
    const originalDocument = global.document;
    global.chrome = { runtime: { getURL: (asset) => "chrome-extension://trust5/" + asset } };
    global.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({}) }) };
    try {
        const extract = loadIngestion([[]], "Text recognized offline").extractDocumentFile;
        assert.equal(await extract(pdfFile()), "[PDF page 1]\nText recognized offline");
    } finally { global.chrome = originalChrome; global.document = originalDocument; }
});
