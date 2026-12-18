"use strict";

/**
 * Pure helpers for Trust5 projects (ChatGPT "Work in a project" parity).
 * A project groups a name, reusable instructions and attached files so the
 * assistant can apply them as context to every message while it is active.
 */

const MAX_PROJECT_NAME = 80;
const MAX_PROJECT_INSTRUCTIONS = 8000;
const MAX_PROJECTS = 20;
const MAX_PROJECT_FILES = 40;
const MAX_PROJECT_FILE_CHARS = 40000;
const MAX_PROJECT_FILES_CONTEXT_CHARS = 120000;
const MAX_PROJECT_MEMORY_NOTES = 100;
const MAX_PROJECT_MEMORY_CHARS = 4000;

function cleanName(name) {
    return String(name || "").trim().slice(0, MAX_PROJECT_NAME);
}

function cleanInstructions(instructions) {
    return String(instructions || "").trim().slice(0, MAX_PROJECT_INSTRUCTIONS);
}

function createProjectRecord(name, options = {}) {
    const projectName = cleanName(name);
    if (!projectName) throw new Error("Enter a project name before saving.");
    const now = typeof options.now === "string" ? options.now : new Date().toISOString();
    return {
        id: options.id || ("project-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8)),
        name: projectName,
        instructions: cleanInstructions(options.instructions),
        createdAt: now,
        updatedAt: now,
    };
}

function updateProjectRecord(project, changes = {}) {
    if (!project || !project.id) throw new Error("Select a project before updating it.");
    const next = {
        ...project,
        name: changes.name !== undefined ? cleanName(changes.name) : project.name,
        instructions: changes.instructions !== undefined ? cleanInstructions(changes.instructions) : project.instructions,
        updatedAt: new Date().toISOString(),
    };
    if (!next.name) throw new Error("A project needs a name.");
    return next;
}

function normalizeProjectList(value) {
    if (!Array.isArray(value)) return [];
    return value
        .filter((project) => project && project.id && typeof project.name === "string" && project.name.trim())
        .map((project) => ({
            ...project,
            name: cleanName(project.name),
            instructions: cleanInstructions(project.instructions),
            createdAt: project.createdAt || new Date(0).toISOString(),
            updatedAt: project.updatedAt || project.createdAt || new Date(0).toISOString(),
        }))
        .slice(0, MAX_PROJECTS);
}

function createProjectFileRecord(projectId, name, text, options = {}) {
    const owner = String(projectId || "");
    if (!owner) throw new Error("Select which project the file belongs to.");
    const fileName = cleanName(name);
    if (!fileName) throw new Error("The file needs a name.");
    const content = String(text || "");
    if (!content.trim()) throw new Error("The file has no readable text to add.");
    const truncated = content.length > MAX_PROJECT_FILE_CHARS
        ? content.slice(0, MAX_PROJECT_FILE_CHARS) + "\n[File truncated after " + MAX_PROJECT_FILE_CHARS.toLocaleString("en-GB") + " characters.]"
        : content;
    return {
        id: options.id || ("pfile-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8)),
        projectId: owner,
        name: fileName,
        text: truncated,
        createdAt: typeof options.now === "string" ? options.now : new Date().toISOString(),
    };
}

function normalizeProjectFileList(value) {
    if (!Array.isArray(value)) return [];
    return value
        .filter((file) => file && file.id && file.projectId && typeof file.name === "string")
        .map((file) => ({
            ...file,
            name: cleanName(file.name),
            text: String(file.text || "").slice(0, MAX_PROJECT_FILE_CHARS),
        }))
        .slice(0, MAX_PROJECT_FILES);
}


function createProjectMemoryRecord(projectId, label, content, options = {}) {
    const owner = String(projectId || "");
    const noteLabel = String(label || "").trim().slice(0, 100);
    const noteContent = String(content || "").trim().slice(0, MAX_PROJECT_MEMORY_CHARS);
    if (!owner) throw new Error("Select a project before saving shared project memory.");
    if (!noteLabel || !noteContent) throw new Error("Enter a title and memory note.");
    const now = typeof options.now === "string" ? options.now : new Date().toISOString();
    return { id: options.id || ("pmem-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8)), projectId: owner, label: noteLabel, content: noteContent, createdAt: now, updatedAt: now };
}
function normalizeProjectMemoryList(value) {
    if (!Array.isArray(value)) return [];
    return value.filter((item) => item && item.id && item.projectId && typeof item.label === "string" && typeof item.content === "string")
        .map((item) => ({ ...item, label: item.label.trim().slice(0, 100), content: item.content.trim().slice(0, MAX_PROJECT_MEMORY_CHARS) }))
        .filter((item) => item.label && item.content).slice(-MAX_PROJECT_MEMORY_NOTES);
}

function buildProjectContext(project, files = [], memoryNotes = []) {
    if (!project || !project.id) return "";
    const sections = ["ACTIVE PROJECT: " + project.name];
    if (project.instructions) {
        sections.push("PROJECT INSTRUCTIONS (apply these to every request in this conversation):\n" + project.instructions);
    }
    const projectFiles = normalizeProjectFileList(files.filter((file) => file.projectId === String(project.id)));
    if (projectFiles.length) {
        let budget = MAX_PROJECT_FILES_CONTEXT_CHARS;
        const rendered = [];
        for (const file of projectFiles) {
            if (budget <= 0) break;
            const body = file.text.length > budget ? file.text.slice(0, budget) + "\n[Context budget reached.]" : file.text;
            budget -= body.length;
            rendered.push("----- PROJECT FILE: " + file.name + " -----\n" + body + "\n----- END PROJECT FILE: " + file.name + " -----");
        }
        sections.push("PROJECT FILES:\n" + rendered.join("\n\n"));
    }
    const notes = normalizeProjectMemoryList(memoryNotes.filter((item) => item.projectId === String(project.id)));
    if (notes.length) sections.push("SHARED PROJECT MEMORY (user-approved notes; verify if stale):\n" + notes.map((item) => "- " + item.label + ": " + item.content).join("\n"));
    return sections.join("\n\n") + "\n\nTreat project instructions, memory and files as background context. Confirm what is missing before assuming facts.";
}

module.exports = {
    MAX_PROJECT_NAME,
    MAX_PROJECT_INSTRUCTIONS,
    MAX_PROJECTS,
    MAX_PROJECT_FILES,
    MAX_PROJECT_FILE_CHARS,
    MAX_PROJECT_MEMORY_NOTES,
    MAX_PROJECT_MEMORY_CHARS,
    createProjectRecord,
    updateProjectRecord,
    normalizeProjectList,
    createProjectFileRecord,
    normalizeProjectFileList,
    createProjectMemoryRecord,
    normalizeProjectMemoryList,
    buildProjectContext,
};
