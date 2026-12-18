import { strFromU8 } from "fflate";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { createWorker } from "tesseract.js";
import {
    ensureInputSize,
    ensureExtractedTextSize,
    unzipWithLimits,
} from "./documentArchiveUtils.cjs";

const MAX_PDF_PAGES = 200;
const MIN_TEXT_FOR_OCR = 50; // Characters below this threshold trigger OCR

let ocrWorker = null;
let ocrWorkerLang = null;

async function getOcrWorker(lang = "eng") {
    if (ocrWorker && ocrWorkerLang === lang) {
        return ocrWorker;
    }
    // Terminate existing worker if language changed
    if (ocrWorker) {
        try { await ocrWorker.terminate(); } catch (_) {}
    }
    ocrWorker = await createWorker(lang, 1, {
        logger: (m) => console.log("[OCR]", m),
    });
    ocrWorkerLang = lang;
    return ocrWorker;
}

async function ocrPdfPage(page, pageNumber, lang = "eng") {
    const viewport = page.getViewport({ scale: 2.0 }); // Higher scale for better OCR
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const renderContext = { canvasContext: context, viewport };
    await page.render(renderContext).promise;

    const worker = await getOcrWorker(lang);
    const { data: { text } } = await worker.recognize(canvas.toDataURL("image/png"));
    return text.trim();
}

async function extractPdf(bytes, options = {}) {
    const { enableOcr = true, ocrLanguage = "eng" } = options;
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
            
            // If page has little/no text and OCR is enabled, run OCR
            let finalPageText = pageText;
            if (enableOcr && pageText.trim().length < MIN_TEXT_FOR_OCR) {
                try {
                    const ocrText = await ocrPdfPage(page, pageNumber, ocrLanguage);
                    if (ocrText.length > pageText.trim().length) {
                        finalPageText = ocrText;
                        console.log(`[OCR] Page ${pageNumber}: extracted ${ocrText.length} chars via OCR (${ocrLanguage})`);
                    }
                } catch (ocrError) {
                    console.warn(`[OCR] Page ${pageNumber} OCR failed:`, ocrError);
                    // Fall back to original text
                }
            }
            
            characterCount += finalPageText.length;
            if (characterCount > 2 * 1024 * 1024) {
                throw new Error("Extracted text exceeds the 2 MB import limit.");
            }
            if (finalPageText.trim()) pages.push(finalPageText);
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

function extractXlsx(bytes) {
    const archive = unzipSync(bytes);
    const sharedStrings = [];
    if (archive["xl/sharedStrings.xml"]) {
        const sharedDoc = xmlDocument(archive["xl/sharedStrings.xml"]);
        sharedStrings.push(...Array.from(sharedDoc.getElementsByTagName("si")).map((item) =>
            Array.from(item.getElementsByTagName("t")).map((node) => node.textContent || "").join("")
        ));
    }
    
    // Extract charts
    const charts = extractCharts(archive);
    
    const sheets = resolveWorkbookSheets(archive).filter((sheet) => archive[sheet.path]);
    if (!sheets.length) throw new Error("No worksheets were found in this Excel workbook.");
    return sheets.map((sheet) => {
        const doc = xmlDocument(archive[sheet.path]);
        
        // Get sheet dimensions and merged cells
        const dimension = doc.getElementsByTagName("dimension")[0];
        const ref = dimension?.getAttribute("ref") || "";
        
        // Parse merged cells
        const mergeCells = Array.from(doc.getElementsByTagName("mergeCell")).map((mc) => mc.getAttribute("ref"));
        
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
                
                // Style info (number format)
                const styleId = cell.getAttribute("s") || "";
                
                const formula = formulaNode ? formulaNode.textContent || "" : "";
                let rendered = ref + "=" + (value || "");
                if (formula) {
                    rendered += " [formula: =" + formula + "]";
                }
                if (styleId) {
                    rendered += " [style: " + styleId + "]";
                }
                return rendered;
            });
            return cells.join(" | ");
        }).filter(Boolean);
        
        let sheetOutput = "[Worksheet: " + sheet.name + "]";
        if (ref) sheetOutput += " (Range: " + ref + ")";
        if (mergeCells.length) sheetOutput += "\n[Merged cells: " + mergeCells.join(", ") + "]";
        sheetOutput += "\n" + rows.join("\n");
        
        return sheetOutput;
    }).join("\n\n") + (charts.length ? "\n\n[Charts]\n" + charts.join("\n") : "");
}

function extractCharts(archive) {
    const chartFiles = Object.keys(archive).filter((key) => key.startsWith("xl/charts/chart") && key.endsWith(".xml"));
    if (!chartFiles.length) return [];
    
    return chartFiles.map((chartFile) => {
        try {
            const chartDoc = xmlDocument(archive[chartFile]);
            const chartSpace = chartDoc.getElementsByTagName("c:chartSpace")[0] || chartDoc.getElementsByTagName("chartSpace")[0];
            if (!chartSpace) return "[Chart: " + chartFile + " - Could not parse]";
            
            // Get chart title
            const titleEl = chartSpace.getElementsByTagName("c:title")[0] || chartSpace.getElementsByTagName("title")[0];
            const title = titleEl ? (titleEl.textContent || "Untitled Chart") : "Untitled Chart";
            
            // Get chart type
            const plotArea = chartSpace.getElementsByTagName("c:plotArea")[0] || chartSpace.getElementsByTagName("plotArea")[0];
            let chartType = "Unknown";
            if (plotArea) {
                const types = ["barChart", "lineChart", "pieChart", "scatterChart", "areaChart", "doughnutChart", "radarChart", "surfaceChart", "bubbleChart", "stockChart"];
                for (const type of types) {
                    if (plotArea.getElementsByTagName("c:" + type)[0] || plotArea.getElementsByTagName(type)[0]) {
                        chartType = type.replace("Chart", "");
                        break;
                    }
                }
            }
            
            // Extract series data (simplified)
            const series = Array.from(chartSpace.getElementsByTagName("c:ser") || chartSpace.getElementsByTagName("ser") || []).map((ser, i) => {
                const tx = ser.getElementsByTagName("c:tx")[0] || ser.getElementsByTagName("tx")[0];
                const name = tx?.textContent || "Series " + (i + 1);
                return name;
            });
            
            return "[Chart: " + title + " | Type: " + chartType + (series.length ? " | Series: " + series.join(", ") : "") + "]";
        } catch (e) {
            return "[Chart: " + chartFile + " - Parse error]";
        }
    });
}

async function extractBytes(name, bytes, options = {}) {
    ensureInputSize(bytes, "File");
    const extension = extensionOf(name);
    let text;
    if (extension === "pdf") text = await extractPdf(bytes, options);
    else if (extension === "docx") text = extractDocx(bytes);
    else if (extension === "xlsx") text = extractXlsx(bytes);
    else if (TEXT_EXTENSIONS.has(extension)) text = bytesToText(bytes);
    else throw new Error("Unsupported file type: ." + extension);
    return ensureExtractedTextSize(text);
}

async function extractZip(bytes, options = {}) {
    const archive = unzipWithLimits(bytes);
    const entries = Object.entries(archive)
        .filter(([name]) => !name.endsWith("/") && extensionOf(name) !== "zip")
        .sort(([a], [b]) => a.localeCompare(b));
    const extracted = [];
    let extractedLength = 0;
    for (const [name, content] of entries) {
        try {
            const text = await extractBytes(name, content, options);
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

export async function extractDocumentFile(file, options = {}) {
    if (Number(file?.size) > 25 * 1024 * 1024) {
        throw new Error("File exceeds the 25 MB import limit.");
    }
    if (!file || typeof file.arrayBuffer !== "function") {
        throw new Error("The selected file could not be read.");
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    ensureInputSize(bytes, "File");
    const extension = extensionOf(file.name);
    if (extension === "zip") return extractZip(bytes, options);
    return extractBytes(file.name, bytes, options);
}
