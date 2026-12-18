const test = require("node:test");
const assert = require("node:assert/strict");
const {
    createProjectRecord,
    updateProjectRecord,
    normalizeProjectList,
    createProjectFileRecord,
    normalizeProjectFileList,
    buildProjectContext,
} = require("../src/services/projects/projectUtils.cjs");

test("project records require a name and carry bounded instructions", () => {
    const project = createProjectRecord("  Trust5 rebrand  ", { instructions: "  Use UK spelling.  ", now: "2026-12-16T00:00:00.000Z", id: "p-1" });
    assert.equal(project.name, "Trust5 rebrand");
    assert.equal(project.instructions, "Use UK spelling.");
    assert.equal(project.createdAt, "2026-12-16T00:00:00.000Z");
    assert.throws(() => createProjectRecord("   "), /Enter a project name/);
});

test("project updates keep identity and refresh timestamps", () => {
    const project = createProjectRecord("Alpha", { id: "p-2" });
    const updated = updateProjectRecord(project, { instructions: "Prefer bullet answers." });
    assert.equal(updated.id, "p-2");
    assert.equal(updated.instructions, "Prefer bullet answers.");
    assert.ok(updated.updatedAt >= project.updatedAt);
    assert.throws(() => updateProjectRecord(null, {}), /Select a project/);
    assert.throws(() => updateProjectRecord({ ...project, name: "x" }, { name: " " }), /needs a name/);
});

test("project list normalization drops junk and caps the collection", () => {
    const projects = Array.from({ length: 25 }, (_, index) => createProjectRecord("Project " + index));
    const normalized = normalizeProjectList([...projects, null, { id: "x" }, { id: "y", name: "" }]);
    assert.equal(normalized.length, 20);
    normalized.forEach((project) => assert.ok(project.id && project.name));
    assert.deepEqual(normalizeProjectList("not-a-list"), []);
});

test("project files require text, truncate at the limit and cap the list", () => {
    const file = createProjectFileRecord("p-1", "  notes.md  ", "Hello world");
    assert.equal(file.projectId, "p-1");
    assert.equal(file.name, "notes.md");
    assert.throws(() => createProjectFileRecord("", "f", "text"), /belongs to/);
    assert.throws(() => createProjectFileRecord("p-1", "", "text"), /needs a name/);
    assert.throws(() => createProjectFileRecord("p-1", "empty.md", "   "), /no readable text/);
    const bigFile = createProjectFileRecord("p-1", "big.txt", "x".repeat(45000));
    assert.equal(bigFile.text.length < 45000, true);
    assert.match(bigFile.text, /truncated after/);
    const files = Array.from({ length: 50 }, (_, index) => createProjectFileRecord("p-1", "f" + index + ".txt", "body"));
    assert.equal(normalizeProjectFileList(files).length, 40);
    assert.deepEqual(normalizeProjectFileList(null), []);
});

test("project context assembles name, instructions and owned files only", () => {
    const project = createProjectRecord("Trust5 Rebrand", { instructions: "Keep the Trust5 voice.", id: "p-9" });
    const owned = createProjectFileRecord("p-9", "palette.txt", "Navy #1B2A4A");
    const foreign = createProjectFileRecord("p-8", "other.txt", "Not part of this project");
    const context = buildProjectContext(project, [owned, foreign]);
    assert.match(context, /ACTIVE PROJECT: Trust5 Rebrand/);
    assert.match(context, /PROJECT INSTRUCTIONS/);
    assert.match(context, /PROJECT FILE: palette\.txt/);
    assert.doesNotMatch(context, /other\.txt/);
    assert.equal(buildProjectContext(null, [owned]), "");
});

test("project memory notes are bounded, normalized and included in shared project context", () => {
    const { createProjectMemoryRecord, normalizeProjectMemoryList, buildProjectContext } = require("../src/services/projects/projectUtils.cjs");
    const note = createProjectMemoryRecord("p1", "Architecture", "Use a local-first design.", { id: "m1", now: "2026-12-18T00:00:00Z" });
    assert.equal(note.projectId, "p1");
    assert.equal(normalizeProjectMemoryList([note, null]).length, 1);
    assert.throws(() => createProjectMemoryRecord("", "Title", "Content"), /Select a project/);
    const context = buildProjectContext({ id: "p1", name: "Trust5" }, [], [note]);
    assert.match(context, /SHARED PROJECT MEMORY/);
    assert.match(context, /Use a local-first design/);
    assert.doesNotMatch(buildProjectContext({ id: "p2", name: "Other" }, [], [note]), /Architecture/);
});
