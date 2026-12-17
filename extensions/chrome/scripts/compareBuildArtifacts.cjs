"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function findZipFiles(root) {
    const files = [];
    const walk = (directory) => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const fullPath = path.join(directory, entry.name);
            if (entry.isDirectory()) walk(fullPath);
            else if (entry.isFile() && entry.name.endsWith(".zip")) files.push(fullPath);
        }
    };
    walk(root);
    return files.sort();
}

function compareBuildArtifacts(root) {
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error("Downloaded build-artifact directory does not exist.");
    const files = findZipFiles(root);
    if (files.length < 2) throw new Error("Expected at least two platform ZIP artifacts; found " + files.length + ".");
    const results = files.map((file) => ({ file, sha256: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") }));
    const uniqueHashes = new Set(results.map((item) => item.sha256));
    return { files: results, identical: uniqueHashes.size === 1 };
}

if (require.main === module) {
    try {
        const report = compareBuildArtifacts(process.argv[2] || "downloads");
        for (const item of report.files) console.log(item.sha256 + "  " + item.file);
        if (!report.identical) {
            console.error("Clean Linux and Windows extension ZIPs differ. Compare unpacked outputs before claiming cross-platform reproducibility.");
            process.exitCode = 1;
        } else console.log("Cross-platform clean-build ZIP hashes match.");
    } catch (error) {
        console.error("Build artifact comparison failed: " + error.message);
        process.exitCode = 1;
    }
}

module.exports = { compareBuildArtifacts, findZipFiles };
