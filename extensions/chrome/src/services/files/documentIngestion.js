import { strFromU8 } from "fflate";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import {
    ensureInputSize,
    ensureExtractedTextSize,
    unzipWithLimits,
} from "./documentArchiveUtils.cjs";

const MAX_PDF_PAGES = 200;

async function extractPdf(bytes) {
    if (typeof chrome !== "undefined" && chrome.runtime?.getURL) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.mjs");
    }
    const loadingTask = pdfjsLib.getDocument({ data: bytes });
    try {
        const pdf = await loadingTask.promise;
        if (pdf.numPages > MAX_PDF_PAGES) {
            throw new Error("PDF exceeds the 200-page import limit.");
        }
        const pages = [];
        let characterCount = 0;
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            const content = await page.getTextContent();
            const pageText = content.items.map((item) => item.str || "").join(" ");
            characterCount += pageText.length;
            if (characterCount > 2 * 1024 * 1024) {
                throw new Error("Extracted text exceeds the 2 MB import limit.");
            }
            if (pageText.trim()) pages.push(pageText);
        }
        return pages.join("\n\n");
    } finally {
        await loadingTask.destroy();
    }
}

const TEXT_EXTENSIONS = new Set([
    "txt", "md", "markdown", "csv", "tsv", "json", "xml", "html", "htm",
    "js", "jsx", "ts", "tsx", "css", "py", "sql", "log", "yaml", "yml",
    "toml", "ini", "sh", "ps1", "java", "cs", "cpp", "h", "go", "rs",
    "php", "rb", "swift", "kt", "vue", "svelte", "env", "conf", "properties"
]);

const extensionOf = (name) => String(name || "").split(".").pop().toLowerCase();
const bytesToText = (bytes) => new TextDecoder("utf-8").decode(bytes);

function xmlDocument(bytes) {
    const xml = strFromU8(bytes);
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    if (doc.querySelector("parsererror")) throw new Error("The document contains invalid XML.");
    return doc;
}

function textNodes(element, tagName) {
    return Array.from(element.getElementsByTagName(tagName)).map((node) => node.textContent || "").join("");
}

function paragraphText(paragraph) {
    return Array.from(paragraph.childNodes).map((node) => {
        if (node.nodeType !== 1) return "";
        const name = node.localName;
        if (name === "r") return Array.from(node.childNodes).map((part) => {
            if (part.nodeType !== 1) return "";
            if (part.localName === "t" || part.localName === "delText") return part.textContent || "";
            if (part.localName === "tab") return "\t";
            if (part.localName === "br" || part.localName === "cr") return "\n";
            return "";
        }).join("");
        if (name === "hyperlink" || name === "smartTag" || name === "sdt") return textNodes(node, "w:t");
        if (name === "pPr") return "";
        return "";
    }).join("").trim();
}

function extractDocx(bytes) {
    const archive = unzipSync(bytes);
    const documentXml = archive["word/document.xml"];
    if (!documentXml) throw new Error("This ZIP file does not contain a valid Word document.");
    const doc = xmlDocument(documentXml);
    const body = doc.getElementsByTagName("w:body")[0];
    if (!body) throw new Error("The Word document has no readable body.");
    const blocks = [];
    Array.from(body.childNodes).forEach((node) => {
        if (node.nodeType !== 1) return;
        if (node.localName === "p") {
            const value = paragraphText(node);
            if (value) blocks.push(value);
        } else if (node.localName === "tbl") {
            const rows = Array.from(node.getElementsByTagName("w:tr")).map((row) =>
                Array.from(row.getElementsByTagName("w:tc")).map((cell) =>
                    Array.from(cell.getElementsByTagName("w:p")).map(paragraphText).filter(Boolean).join(" / ")
                )
            );
            if (rows.length) {
                blocks.push("[Word table]");
                rows.forEach((row) => blocks.push(row.join(" | ")));
            }
        }
    });
    return blocks.join("\n");
}

function resolveWorkbookSheets(archive) {
    const workbookBytes = archive["xl/workbook.xml"];
    if (!workbookBytes) return [];
    const workbook = xmlDocument(workbookBytes);
    const relBytes = archive["xl/_rels/workbook.xml.rels"];
    const relationships = new Map();
    if (relBytes) {
        const relDoc = xmlDocument(relBytes);
        Array.from(relDoc.getElementsByTagName("Relationship")).forEach((rel) => {
            relationships.set(rel.getAttribute("Id"), rel.getAttribute("Target"));
        });
    }
    const sheetNodes = Array.from(workbook.getElementsByTagName("sheet"));
    return sheetNodes.map((sheet, index) => {
        const relId = sheet.getAttribute("r:id") || sheet.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
        const target = relationships.get(relId);
        const cleanTarget = target && target.startsWith("./") ? target.slice(2) : target;
        let path = target ? (target.startsWith("/") ? target.slice(1) : "xl/" + cleanTarget) : "xl/worksheets/sheet" + (index + 1) + ".xml";
        const parts = [];
        path.split("/").forEach((part) => {
            if (part === "..") parts.pop();
            else if (part !== ".") parts.push(part);
        });
        return { name: sheet.getAttribute("name") || "Sheet " + (index + 1), path: parts.join("/") };
    });
}

function xmlBlocks(xml, name) {
    const pattern = new RegExp(`<(?:(?:[\\w.-]+):)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:(?:[\\w.-]+):)?${name}\\s*>`, "gi");
    return [...String(xml || "").matchAll(pattern)].map((match) => match[1]);
}

function decodeXmlText(value) {
    return String(value || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

export function extractChartSummaries(archive) {
    return Object.entries(archive || {}).filter(([name]) => /^xl\/charts\/chart\d+\.xml$/i.test(name)).sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes], chartIndex) => {
        const xml = strFromU8(bytes);
        const titleBlock = xmlBlocks(xml, "title")[0] || "";
        const title = xmlBlocks(titleBlock, "t").map(decodeXmlText).join(" ").trim() || `Chart ${chartIndex + 1}`;
        const series = xmlBlocks(xml, "ser").map((ser, seriesIndex) => {
            const title = xmlBlocks(ser, "tx")[0] || "";
            const seriesName = xmlBlocks(title, "v").map(decodeXmlText).join(" ").trim() || `Series ${seriesIndex + 1}`;
            const category = xmlBlocks(ser, "cat")[0] || xmlBlocks(ser, "xVal")[0] || "";
            const values = xmlBlocks(ser, "val")[0] || xmlBlocks(ser, "yVal")[0] || "";
            const categoryFormula = xmlBlocks(category, "f").map(decodeXmlText).join(", ");
            const valueFormula = xmlBlocks(values, "f").map(decodeXmlText).join(", ");
            const categoryValues = xmlBlocks(category, "v").map(decodeXmlText).filter(Boolean);
            const dataValues = xmlBlocks(values, "v").map(decodeXmlText).filter(Boolean);
            return `Series ${seriesIndex + 1}: ${seriesName}${categoryFormula ? `; categories from ${categoryFormula}` : ""}${categoryValues.length ? `; categories: ${categoryValues.slice(0, 40).join(", ")}` : ""}${valueFormula ? `; values from ${valueFormula}` : ""}${dataValues.length ? `; values: ${dataValues.slice(0, 40).join(", ")}` : ""}`;
        });
        return `[Embedded chart: ${title} (${name})]\n${series.length ? series.join("\n") : "Chart layout found; no cached series data was available."}`;
    });
}

export function formatSpreadsheetCell(ref, value, formula = "") {
    const rendered = String(ref || "") + "=" + String(value ?? "");
    if (!formula) return rendered;
    return rendered + (value === "" || value === null || value === undefined
        ? " [cached result unavailable; Trust5 does not calculate formulas]"
        : " [cached result; Trust5 does not recalculate formulas]") + " [formula: =" + String(formula) + "]";
}

function extractXlsx(bytes) {
    const archive = unzipSync(bytes);
    const sharedStrings = [];
    if (archive["xl/sharedStrings.xml"]) {
        const sharedDoc = xmlDocument(archive["xl/sharedStrings.xml"]);
        sharedStrings.push(...Array.from(sharedDoc.getElementsByTagName("si")).map((item) =>
            Array.from(item.getElementsByTagName("t")).map((node) => node.textContent || "").join("")
        ));
    }
    const sheets = resolveWorkbookSheets(archive).filter((sheet) => archive[sheet.path]);
    if (!sheets.length) throw new Error("No worksheets were found in this Excel workbook.");
    const sheetTexts = sheets.map((sheet) => {
        const doc = xmlDocument(archive[sheet.path]);
        const rows = Array.from(doc.getElementsByTagName("row")).map((row) => {
            const cells = Array.from(row.getElementsByTagName("c")).map((cell) => {
                const ref = cell.getAttribute("r") || "";
                const type = cell.getAttribute("t") || "";
                const valueNode = cell.getElementsByTagName("v")[0];
                const formulaNode = cell.getElementsByTagName("f")[0];
                let value = valueNode ? valueNode.textContent || "" : "";
                if (type === "s") value = sharedStrings[Number(value)] ?? value;
                else if (type === "inlineStr") value = textNodes(cell, "t");
                else if (type === "b") value = value === "1" ? "TRUE" : "FALSE";
                const formula = formulaNode ? formulaNode.textContent || "" : "";
                return formatSpreadsheetCell(ref, value, formula);
            });
            return cells.join(" | ");
        }).filter(Boolean);
        return "[Worksheet: " + sheet.name + "]\n" + rows.join("\n");
    }).join("\n\n");
    return [sheetTexts, ...extractChartSummaries(archive)].filter(Boolean).join("\n\n");
}

async function extractPdf(bytes) {
    if (typeof chrome !== "undefined" && chrome.runtime?.getURL && pdfjsLib.GlobalWorkerOptions) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.mjs");
    }
    const loadingTask = pdfjsLib.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true });
    const pdf = await loadingTask.promise;
    const pages = [];
    let totalCharacters = 0;
    let ocrPages = 0;
    let ocrWorker = null;
    const maxOcrPages = 100;
    try {
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            const content = await page.getTextContent();
            let line = "";
            const lines = [];
            for (const item of content.items || []) {
                if (typeof item.str !== "string") continue;
                line += item.str;
                if (item.hasEOL) { if (line.trim()) lines.push(line.trim()); line = ""; }
            }
            if (line.trim()) lines.push(line.trim());
            let text = lines.join("\n");
            // OCR short/empty text layers: these pages are commonly scans or image-only forms.
            if (text.replace(/\s/g, "").length < 24) {
                if (ocrPages >= maxOcrPages) throw new Error(`This PDF needs OCR on more than ${maxOcrPages} pages. Split it into smaller PDFs and retry.`);
                if (!ocrWorker) {
                    if (typeof document === "undefined" || typeof chrome === "undefined" || !chrome.runtime?.getURL) throw new Error("Local OCR requires the Trust5 Chrome extension page.");
                    ocrWorker = await createWorker("eng", OEM.LSTM_ONLY, {
                        workerPath: chrome.runtime.getURL("tesseract/worker.min.js"),
                        corePath: chrome.runtime.getURL("tesseract/tesseract-core-simd-lstm.wasm.js"),
                        langPath: chrome.runtime.getURL("tesseract/lang-data"),
                        workerBlobURL: false,
                        gzip: true,
                        cacheMethod: "none",
                        logger: () => {},
                    });
                }
                const viewport = page.getViewport({ scale: 1 });
                const scale = Math.min(2, 2200 / Math.max(viewport.width, viewport.height, 1));
                const renderViewport = page.getViewport({ scale: Math.max(0.5, scale) });
                const canvas = document.createElement("canvas");
                canvas.width = Math.ceil(renderViewport.width);
                canvas.height = Math.ceil(renderViewport.height);
                const context = canvas.getContext("2d", { willReadFrequently: true });
                if (!context) throw new Error("Could not create a canvas for local PDF OCR.");
                await page.render({ canvasContext: context, viewport: renderViewport }).promise;
                const recognized = await ocrWorker.recognize(canvas);
                text = String(recognized?.data?.text || "").trim() || text;
                canvas.width = 0; canvas.height = 0;
                ocrPages += 1;
            }
            totalCharacters += text.replace(/\s/g, "").length;
            if (text) pages.push("[PDF page " + pageNumber + "]\n" + text);
            page.cleanup?.();
        }
    } finally {
        if (ocrWorker) await ocrWorker.terminate();
        await pdf.destroy?.();
    }
    if (!totalCharacters) throw new Error("No readable text was extracted from this PDF. For scanned pages, local English OCR ran but could not recognize text.");
    return pages.join("\n\n");
}

async function extractBytes(name, bytes) {
    ensureInputSize(bytes, "File");
    const extension = extensionOf(name);
    let text;
    if (extension === "pdf") text = await extractPdf(bytes);
    else if (extension === "docx") text = extractDocx(bytes);
    else if (extension === "xlsx") text = extractXlsx(bytes);
    else if (TEXT_EXTENSIONS.has(extension)) text = bytesToText(bytes);
    else throw new Error("Unsupported file type: ." + extension);
    return ensureExtractedTextSize(text);
}

async function extractZip(bytes) {
    const archive = unzipWithLimits(bytes);
    const entries = Object.entries(archive)
        .filter(([name]) => !name.endsWith("/") && extensionOf(name) !== "zip")
        .sort(([a], [b]) => a.localeCompare(b));
    const extracted = [];
    let extractedLength = 0;
    for (const [name, content] of entries) {
        try {
            const text = await extractBytes(name, content);
            if (text.trim()) {
                extractedLength += text.length;
                if (extractedLength > 2 * 1024 * 1024) {
                    throw new Error("Extracted text exceeds the 2 MB import limit.");
                }
                extracted.push("----- ARCHIVE FILE: " + name + " -----\n" + text);
            }
        } catch (error) {
            if (/2 MB import limit/.test(error.message)) throw error;
            // Skip binaries and unsupported entries; continue with readable documents.
        }
    }
    if (!extracted.length) throw new Error("No supported text, PDF, Word or Excel files were found in this archive.");
    return extracted.join("\n\n");
}

export async function extractDocumentFile(file) {
    if (Number(file?.size) > 25 * 1024 * 1024) {
        throw new Error("File exceeds the 25 MB import limit.");
    }
    if (!file || typeof file.arrayBuffer !== "function") {
        throw new Error("The selected file could not be read.");
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    ensureInputSize(bytes, "File");
    const extension = extensionOf(file.name);
    if (extension === "zip") return extractZip(bytes);
    return extractBytes(file.name, bytes);
}
