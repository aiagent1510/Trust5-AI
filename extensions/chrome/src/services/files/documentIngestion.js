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

async function extractPdf(bytes) {
    if (pdfjsLib.GlobalWorkerOptions && typeof chrome !== "undefined" && chrome.runtime?.getURL) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdf.worker.mjs");
    }
    const task = pdfjsLib.getDocument({
        data: bytes,
        isEvalSupported: false,
        useWorkerFetch: false,
    });
    const pdf = await task.promise;
    const pages = [];
    try {
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
            const page = await pdf.getPage(pageNumber);
            const content = await page.getTextContent();
            const pageText = content.items
                .filter((item) => typeof item.str === "string")
                .map((item) => item.str + (item.hasEOL ? "\n" : " "))
                .join("")
                .trim();
            pages.push("[Page " + pageNumber + "]\n" + pageText);
            page.cleanup();
        }
    } finally {
        await pdf.destroy();
    }
    return pages.join("\n\n");
}

function extractDocx(bytes) {
    const archive = unzipSync(bytes);
    const documentXml = archive["word/document.xml"];
    if (!documentXml) throw new Error("This ZIP file does not contain a valid Word document.");
    const doc = xmlDocument(documentXml);
    return Array.from(doc.getElementsByTagName("w:p"))
        .map((paragraph) => textNodes(paragraph, "w:t"))
        .filter(Boolean)
        .join("\n");
}

function extractXlsx(bytes) {
    const archive = unzipSync(bytes);
    const sharedStrings = [];
    if (archive["xl/sharedStrings.xml"]) {
        const sharedDoc = xmlDocument(archive["xl/sharedStrings.xml"]);
        sharedStrings.push(...Array.from(sharedDoc.getElementsByTagName("si")).map((item) => textNodes(item, "t")));
    }
    const sheets = Object.keys(archive)
        .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
        .sort((a, b) => Number(a.match(/sheet(\d+)/)[1]) - Number(b.match(/sheet(\d+)/)[1]));
    if (!sheets.length) throw new Error("No worksheets were found in this Excel workbook.");
    return sheets.map((sheetPath, index) => {
        const doc = xmlDocument(archive[sheetPath]);
        const rows = Array.from(doc.getElementsByTagName("row")).map((row) => {
            const cells = Array.from(row.getElementsByTagName("c")).map((cell) => {
                const ref = cell.getAttribute("r") || "";
                const type = cell.getAttribute("t") || "";
                const valueNode = cell.getElementsByTagName("v")[0];
                let value = valueNode ? valueNode.textContent || "" : "";
                if (type === "s") value = sharedStrings[Number(value)] ?? value;
                else if (type === "inlineStr") value = textNodes(cell, "t");
                else if (type === "b") value = value === "1" ? "TRUE" : "FALSE";
                return ref + "=" + value;
            });
            return cells.join(" | ");
        }).filter(Boolean);
        return "[Worksheet " + (index + 1) + "]\n" + rows.join("\n");
    }).join("\n\n");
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
