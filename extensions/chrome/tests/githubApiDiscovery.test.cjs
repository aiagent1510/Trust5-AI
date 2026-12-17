const test = require("node:test");
const assert = require("node:assert/strict");
const { parsePublicGitHubRepoUrl, findOpenApiSpecCandidates } = require("../src/services/ai/githubApiDiscovery.cjs");

test("GitHub discovery accepts only an explicit public repository root", () => {
    assert.deepEqual(parsePublicGitHubRepoUrl("https://github.com/example/project.git"), {
        owner: "example", repo: "project", apiBase: "https://api.github.com/repos/example/project", htmlUrl: "https://github.com/example/project",
    });
    for (const unsafe of ["http://github.com/example/project", "https://github.com.evil.test/example/project", "https://user:pass@github.com/example/project", "https://github.com/search?q=openapi", "https://github.com/example/project/tree/main"]) {
        assert.throws(() => parsePublicGitHubRepoUrl(unsafe));
    }
});

test("GitHub discovery lists only recognized root JSON specs hosted on raw.githubusercontent.com", () => {
    const candidates = findOpenApiSpecCandidates([
        { type: "file", name: "openapi.json", path: "openapi.json", download_url: "https://raw.githubusercontent.com/example/repo/main/openapi.json" },
        { type: "file", name: "swagger.json", path: "swagger.json", download_url: "https://raw.githubusercontent.com/example/repo/main/swagger.json" },
        { type: "file", name: "README.md", path: "README.md", download_url: "https://raw.githubusercontent.com/example/repo/main/README.md" },
        { type: "dir", name: "api", path: "api" },
        { type: "file", name: "openapi.json", path: "openapi.json", download_url: "https://evil.test/openapi.json" },
    ]);
    assert.deepEqual(candidates.map((item) => item.name), ["openapi.json", "swagger.json"]);
    assert.deepEqual(findOpenApiSpecCandidates({ files: [] }), []);
});
