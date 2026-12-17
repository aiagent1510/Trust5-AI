const test = require("node:test");
const assert = require("node:assert/strict");
const { verifySbom } = require("../scripts/generateSbom.cjs");

test("SBOM verifier accepts a complete declared-license inventory", () => {
    const summary = verifySbom({
        spdxVersion: "SPDX-2.3",
        packages: [
            { SPDXID: "SPDXRef-a", name: "a", licenseDeclared: "MIT" },
            { SPDXID: "SPDXRef-b", name: "b", licenseDeclared: "Apache-2.0" },
        ],
    });
    assert.deepEqual(summary, { count: 2, licenses: ["Apache-2.0", "MIT"] });
});

test("SBOM verifier rejects empty, unlicensed, or duplicate-ID inventories", () => {
    assert.throws(() => verifySbom({ spdxVersion: "SPDX-2.3", packages: [] }), /non-empty/);
    assert.throws(() => verifySbom({ spdxVersion: "SPDX-2.3", packages: [{ name: "unknown", SPDXID: "SPDXRef-a", licenseDeclared: "NOASSERTION" }] }), /missing or unasserted/);
    assert.throws(() => verifySbom({ spdxVersion: "SPDX-2.3", packages: [{ name: "a", SPDXID: "SPDXRef-a", licenseDeclared: "MIT" }, { name: "b", SPDXID: "SPDXRef-a", licenseDeclared: "MIT" }] }), /duplicate SPDX/);
});
