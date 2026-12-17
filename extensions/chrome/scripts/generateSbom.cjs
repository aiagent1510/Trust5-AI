"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

function verifySbom(sbom) {
    if (sbom?.spdxVersion !== "SPDX-2.3" || !Array.isArray(sbom.packages) || sbom.packages.length === 0) {
        throw new Error("Expected a non-empty SPDX-2.3 SBOM.");
    }
    const missing = sbom.packages.filter((pkg) => !pkg.licenseDeclared || pkg.licenseDeclared === "NOASSERTION");
    if (missing.length) throw new Error("License metadata is missing or unasserted for: " + missing.map((pkg) => pkg.name).join(", "));
    const ids = new Set();
    for (const pkg of sbom.packages) {
        if (!pkg.SPDXID || ids.has(pkg.SPDXID)) throw new Error("SBOM contains a missing or duplicate SPDX package ID.");
        ids.add(pkg.SPDXID);
    }
    return { count: sbom.packages.length, licenses: [...new Set(sbom.packages.map((pkg) => pkg.licenseDeclared))].sort() };
}

function generateSbom({ cwd = path.resolve(__dirname, ".."), output = path.resolve(__dirname, "../../../artifacts/Trust5-Chrome-Extension-SBOM.spdx.json") } = {}) {
    const npmCli = process.env.npm_execpath;
    if (!npmCli) throw new Error("Run this script through npm so the configured npm CLI can generate the SBOM.");
    const raw = execFileSync(process.execPath, [npmCli, "sbom", "--omit=dev", "--sbom-format=spdx"], { cwd, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
    const sbom = JSON.parse(raw);
    const summary = verifySbom(sbom);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, JSON.stringify(sbom, null, 2) + "\n");
    return { output, ...summary };
}

if (require.main === module) {
    try {
        const summary = generateSbom();
        console.log(`Verified production SPDX SBOM: ${summary.count} packages; declared licenses: ${summary.licenses.join(", ")}`);
        console.log(`Wrote ${summary.output}`);
    } catch (error) {
        console.error("Could not generate/verify SBOM: " + error.message);
        process.exitCode = 1;
    }
}

module.exports = { verifySbom, generateSbom };
