"use strict";
const CANDIDATE_NAMES = new Set(["openapi.json", "swagger.json", "api-spec.json"]);
function parsePublicGitHubRepoUrl(value) {
    let url;
    try { url = new URL(String(value || "")); } catch (_) { throw new Error("Enter a GitHub repository URL such as https://github.com/owner/repository."); }
    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "github.com" || url.username || url.password || url.search || url.hash) {
        throw new Error("Only public repository URLs on https://github.com are supported.");
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 2 || !/^[A-Za-z0-9_.-]{1,100}$/.test(parts[0]) || !/^[A-Za-z0-9_.-]{1,100}$/.test(parts[1])) {
        throw new Error("Enter a repository root URL, not a GitHub search, file, organization, or pull request URL.");
    }
    const repo = parts[1].replace(/\.git$/i, "");
    if (!repo) throw new Error("Repository name is missing.");
    return { owner: parts[0], repo, apiBase: `https://api.github.com/repos/${encodeURIComponent(parts[0])}/${encodeURIComponent(repo)}`, htmlUrl: `https://github.com/${encodeURIComponent(parts[0])}/${encodeURIComponent(repo)}` };
}
function findOpenApiSpecCandidates(contents) {
    if (!Array.isArray(contents)) return [];
    return contents.filter((entry) => entry?.type === "file" && CANDIDATE_NAMES.has(String(entry.name || "").toLowerCase()))
        .map((entry) => {
            let download;
            try { download = new URL(entry.download_url); } catch (_) { return null; }
            if (download.protocol !== "https:" || download.hostname !== "raw.githubusercontent.com") return null;
            return { name: String(entry.name).slice(0, 120), path: String(entry.path || entry.name).slice(0, 300), downloadUrl: download.toString() };
        }).filter(Boolean).slice(0, 10);
}
module.exports = { parsePublicGitHubRepoUrl, findOpenApiSpecCandidates };
