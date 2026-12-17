import { unzipSync, strFromU8 } from "fflate";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";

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
    const sheets = resolveWorkbookSheets(archive).filter((sheet) => archive[sheet.path]);
    if (!sheets.length) throw new Error("No worksheets were found in this Excel workbook.");
    return sheets.map((sheet) => {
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
                const rendered = ref + "=" + value;
                return formula ? rendered + " [formula: =" + formula + "]" : rendered;
            });
            return cells.join(" | ");
        }).filter(Boolean);
        return "[Worksheet: " + sheet.name + "]\n" + rows.join("\n");
    }).join("\n\n");
}

async function extractPdf(bytes) {
    if (typeof chrome !== "undefined" && chrome.runtime?.getURL && pdfjsLib.GlobalWorkerOptions) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.mjs");
    }
    const loadingTask = pdfjsLib.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true });
    const pdf = await loadingTask.promise;
    const pages = [];
    let totalCharacters = 0;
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
        const text = lines.join("\n");
        totalCharacters += text.length;
        if (text) pages.push("[PDF page " + pageNumber + "]\n" + text);
        page.cleanup?.();
    }
    if (!totalCharacters) throw new Error("This PDF has no selectable text. It may be a scanned image; OCR is not available for scanned PDFs yet.");
    return pages.join("\n\n");
}

async function extractBytes(name, bytes) {
    const extension = extensionOf(name);
    if (extension === "pdf") return extractPdf(bytes);
    if (extension === "docx") return extractDocx(bytes);
    if (extension === "xlsx") return extractXlsx(bytes);
    if (TEXT_EXTENSIONS.has(extension)) return bytesToText(bytes);
    throw new Error("Unsupported file type: ." + extension);
}

async function extractZip(bytes) {
    const archive = unzipSync(bytes);
    const entries = Object.entries(archive)
        .filter(([name]) => !name.endsWith("/") && extensionOf(name) !== "zip")
        .sort(([a], [b]) => a.localeCompare(b));
    const extracted = [];
    for (const [name, content] of entries) {
        try {
            const text = await extractBytes(name, content);
            if (text.trim()) extracted.push("----- ARCHIVE FILE: " + name + " -----\n" + text);
        } catch (_) {
            // Skip binaries and unsupported entries; continue with readable documents.
        }
    }
    if (!extracted.length) throw new Error("No supported text, PDF, Word or Excel files were found in this archive.");
    return extracted.join("\n\n");
}

export async function extractDocumentFile(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const extension = extensionOf(file.name);
    if (extension === "zip") return extractZip(bytes);
    return extractBytes(file.name, bytes);
}
