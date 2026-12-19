"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
function digest(file) { return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"); }
function findFiles(root, predicate, result = []) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        const fullPath = path.join(root, entry.name);
        if (entry.isDirectory()) findFiles(fullPath, predicate, result);
        else if (entry.isFile() && predicate(fullPath)) result.push(fullPath);
    }
    return result.sort();
}
function compareBuildArtifacts(root) {
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error("Downloaded build-artifact directory does not exist.");
    const zips = findFiles(root, (file) => file.endsWith(".zip"));
    if (zips.length < 2) throw new Error("Expected at least two platform ZIP artifacts; found " + zips.length + ".");
    const files = zips.map((file) => ({ file, sha256: digest(file) }));
    const uniqueHashes = new Set(files.map((item) => item.sha256));
    const distDirs = findFiles(root, (file) => path.basename(file) === "manifest.json").map((file) => path.dirname(file)).filter((dir) => path.basename(dir) === "dist");
    const fileDifferences = [];
    if (distDirs.length >= 2) {
        const trees = distDirs.map((dir) => {
            const rootPath = path.resolve(dir);
            return new Map(findFiles(dir, () => true).map((file) => [path.relative(rootPath, file).split(path.sep).join("/"), digest(file)]));
        });
        const names = new Set(trees.flatMap((tree) => [...tree.keys()]));
        for (const name of [...names].sort()) {
            const hashes = trees.map((tree) => tree.get(name) || null);
            if (new Set(hashes).size > 1) fileDifferences.push({ file: name, sha256ByPlatform: hashes });
        }
    }
    const zipIdentical = uniqueHashes.size === 1;
    const payloadIdentical = distDirs.length >= 2 ? fileDifferences.length === 0 : null;
    return { files, identical: zipIdentical, zipIdentical, payloadIdentical, fileDifferences };
}
if (require.main === module) {
    try {
        const report = compareBuildArtifacts(process.argv[2] || "downloads");
        for (const item of report.files) console.log(item.sha256 + "  " + item.file);
        if (!report.identical && report.payloadIdentical === true) {
            console.log("Unpacked extension payloads match across platforms; ZIP container hashes differ, so compare the published ZIP digest after packaging on one canonical runner.");
        } else if (!report.identical) {
            if (report.fileDifferences.length) {
                console.error("Differing unpacked build files:");
                for (const item of report.fileDifferences.slice(0, 100)) {
                    const detail = JSON.stringify(item.sha256ByPlatform);
                    console.error("- " + item.file + " " + detail);
                    if (process.env.GITHUB_ACTIONS === "true") console.log(`::error title=Cross-platform payload mismatch::${item.file} ${detail}`);
                }
                if (report.fileDifferences.length > 100) console.error("... " + (report.fileDifferences.length - 100) + " further differences");
            } else console.error("Unpacked output comparison unavailable; platform build ZIPs differ.");
            console.error("Clean Linux and Windows extension ZIPs differ; investigate before claiming cross-platform reproducibility.");
            process.exitCode = 1;
        } else console.log("Cross-platform clean-build ZIP hashes match.");
    } catch (error) { console.error("Build artifact comparison failed: " + error.message); process.exitCode = 1; }
}
module.exports = { compareBuildArtifacts, findFiles };
