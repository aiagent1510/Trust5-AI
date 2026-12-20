const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const listing = fs.readFileSync(path.join(root, "store", "LISTING.md"), "utf8");
const privacy = fs.readFileSync(path.join(root, "store", "PRIVACY.md"), "utf8");
const checklist = fs.readFileSync(path.join(root, "store", "SUBMIT-CHECKLIST.md"), "utf8");

test("store listing keeps the short description inside the 132 character limit", () => {
    const match = listing.match(/## Short description[^\n]*\n\n([^\n]+)/);
    assert.ok(match, "short description paragraph is missing");
    assert.ok(match[1].length <= 132, "short description is " + match[1].length + " characters");
    assert.ok(match[1].length >= 40, "short description is too short");
});

test("every manifest permission has a store justification and a privacy entry", () => {
    for (const permission of manifest.permissions) {
        assert.ok(listing.includes("`" + permission + "`"), "LISTING.md has no justification for " + permission);
        assert.ok(privacy.includes("`" + permission + "`"), "PRIVACY.md does not mention " + permission);
    }
    for (const origin of manifest.optional_host_permissions) {
        assert.ok(listing.includes("`" + origin + "`"), "LISTING.md has no justification for " + origin);
    }
});

test("store pack states the key privacy and remote code facts", () => {
    assert.match(listing, /Remote code[\s\S]*No, I am not using remote code/);
    assert.match(privacy, /does not sell or rent your data/i);
    assert.match(privacy, /no analytics/i);
    assert.match(privacy, /does not load or run remote code/i);
    assert.match(privacy, /Last updated: \d{1,2} \w+ \d{4}/);
    assert.match(listing, /Reviewer notes/);
    assert.match(checklist, /Submit for review/);
    assert.match(checklist, /CHROME_WEBSTORE_EXTENSION_ID/);
});

test("store image names in LISTING.md match SCREENSHOTS.md", () => {
    const shots = fs.readFileSync(path.join(root, "store", "SCREENSHOTS.md"), "utf8");
    for (const name of ["trust5-store-settings-1280x800.png", "trust5-store-side-panel-1280x800.png", "trust5-store-promo-440x280.png"]) {
        assert.ok(listing.includes(name), "LISTING.md is missing " + name);
        assert.ok(shots.includes(name), "SCREENSHOTS.md is missing " + name);
    }
    assert.match(shots, /1280×800/);
    assert.match(shots, /440×280/);
});
