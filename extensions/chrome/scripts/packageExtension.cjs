"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { zipSync } = require("fflate");

function collectFiles(root, current = root, result = {}) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
        const absolute = path.join(current, entry.name);
        if (entry.isDirectory()) collectFiles(root, absolute, result);
        else if (entry.isFile()) {
            const relative = path.relative(root, absolute).split(path.sep).join("/");
            result[relative] = new Uint8Array(fs.readFileSync(absolute));
        }
    }
    return result;
}

function packageExtension(distDir, outputPath) {
    if (!fs.existsSync(path.join(distDir, "manifest.json"))) throw new Error("Built extension folder must contain manifest.json at its root.");
    const files = collectFiles(distDir);
    if (!Object.keys(files).length) throw new Error("Built extension folder is empty.");
    const stableMtime = new Date(Date.UTC(1980, 0, 1, 0, 0, 0));
    const reproducibleFiles = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, data]) => [name, [data, { mtime: stableMtime }]]));
    const archive = zipSync(reproducibleFiles, { level: 6 });
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, archive);
    return { outputPath, fileCount: Object.keys(files).length, bytes: archive.byteLength };
}

if (require.main === module) {
    const root = path.resolve(__dirname, "..");
    const output = path.resolve(root, "../../artifacts/Trust5-Chrome-Extension-Test.zip");
    const result = packageExtension(path.join(root, "dist"), output);
    console.log(`Packaged ${result.fileCount} extension files (${result.bytes} bytes): ${result.outputPath}`);
}
module.exports = { collectFiles, packageExtension };
