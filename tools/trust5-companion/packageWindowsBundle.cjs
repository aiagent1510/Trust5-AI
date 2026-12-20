"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { zipSync } = require("fflate");

const ROOT = __dirname;
const BUNDLE_ROOT = "Trust5-Platform-Companion";
const TOP_LEVEL_FILES = ["README.md", "THIRD_PARTY_NOTICES.md", "package.json", "package-lock.json", "install-startup.ps1", "uninstall-startup.ps1", "update-release.ps1"];

function collectBundleFiles(root = ROOT) {
    const files = {};
    for (const name of TOP_LEVEL_FILES) {
        const filename = path.join(root, name);
        if (!fs.existsSync(filename)) throw new Error("Required Companion bundle file is missing: " + name);
        files[BUNDLE_ROOT + "/" + name] = new Uint8Array(fs.readFileSync(filename));
    }
    const sourceRoot = path.join(root, "src");
    function walk(directory, prefix = "") {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (entry.isSymbolicLink()) throw new Error("Companion bundle refuses symlinks: " + entry.name);
            const absolute = path.join(directory, entry.name);
            const relative = prefix ? prefix + "/" + entry.name : entry.name;
            if (entry.isDirectory()) walk(absolute, relative);
            else if (entry.isFile() && /\.(?:js|cjs)$/.test(entry.name) && !/\.test\.(?:js|cjs)$/.test(entry.name)) {
                files[BUNDLE_ROOT + "/src/" + relative] = new Uint8Array(fs.readFileSync(absolute));
            }
        }
    }
    if (!fs.statSync(sourceRoot).isDirectory()) throw new Error("Companion source directory is missing.");
    walk(sourceRoot);
    if (!files[BUNDLE_ROOT + "/src/server.js"]) throw new Error("Companion server entry point is missing from bundle.");
    return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
}

function packageWindowsBundle(outputPath, options = {}) {
    const files = collectBundleFiles(options.sourceRoot || ROOT);
    const stableMtime = new Date(Date.UTC(1980, 0, 1));
    const entries = Object.fromEntries(Object.entries(files).map(([name, data]) => [name, [data, { mtime: stableMtime }]]));
    const archive = zipSync(entries, { level: 6 });
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, archive);
    return { outputPath, fileCount: Object.keys(files).length, bytes: archive.byteLength };
}

if (require.main === module) {
    const output = path.resolve(ROOT, "../../artifacts/Trust5-Platform-Companion-Windows.zip");
    console.log(JSON.stringify(packageWindowsBundle(output)));
}
module.exports = { BUNDLE_ROOT, collectBundleFiles, packageWindowsBundle };
