#!/usr/bin/env node
"use strict";

// Build the machine-readable Trust5 release manifest (trust5.release-manifest.v1)
// from the packaged assets. The release workflow attaches it to the GitHub
// Release as trust5-release-manifest.json. It contains no secrets: only
// versions, public HTTPS asset URLs, sizes and SHA-256 checksums.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const SCHEMA = "trust5.release-manifest.v1";
const CHANNELS = ["stable", "beta", "dev"];
const REPOSITORY = "aiagent1510/Trust5-AI";
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA_RE = /^[a-f0-9]{64}$/i;

function sha256File(file) {
    const hash = crypto.createHash("sha256");
    const data = fs.readFileSync(file);
    hash.update(data);
    return { sha256: hash.digest("hex"), size: data.length };
}

function cleanVersion(value, label) {
    const text = String(value || "").trim().replace(/^v/i, "");
    if (!VERSION_RE.test(text)) throw new Error(label + " must be a semantic version, for example 1.2.3 or 1.2.3-beta.1.");
    return text;
}

function channelForVersion(version, requested) {
    const explicit = String(requested || "").trim().toLowerCase();
    if (explicit) {
        if (!CHANNELS.includes(explicit)) throw new Error("channel must be stable, beta or dev.");
        return explicit;
    }
    if (/-dev\./i.test(version)) return "dev";
    if (/-/.test(version)) return "beta";
    return "stable";
}

function assetUrl(repository, tag, fileName) {
    return "https://github.com/" + repository + "/releases/download/" + encodeURIComponent(tag) + "/" + encodeURIComponent(fileName);
}

// Build the manifest object. `releaseAsset` and `chromeAsset` are file paths;
// `signatureName` is the detached signature asset name of the release ZIP.
function buildReleaseManifest(options = {}) {
    const version = cleanVersion(options.version, "version");
    const channel = channelForVersion(version, options.channel);
    const extensionVersion = String(options.extensionVersion || version.split("-")[0]);
    if (!/^\d+\.\d+\.\d+$/.test(extensionVersion)) throw new Error("extensionVersion must be a numeric Chrome version such as 1.2.3.");
    const companionVersion = cleanVersion(options.companionVersion || version, "companionVersion");
    const minSupportedVersion = options.minSupportedVersion ? cleanVersion(options.minSupportedVersion, "minSupportedVersion") : "0.1.0";
    const repository = String(options.repository || REPOSITORY);
    const tag = String(options.tag || "v" + version);
    if (!options.releaseAsset || !options.chromeAsset) throw new Error("releaseAsset and chromeAsset paths are required.");
    const releaseInfo = sha256File(options.releaseAsset);
    const chromeInfo = sha256File(options.chromeAsset);
    const releaseName = path.basename(options.releaseAsset);
    const chromeName = path.basename(options.chromeAsset);
    const signatureName = String(options.signatureName || releaseName + ".sig");
    const notes = String(options.notes || "").trim().slice(0, 4000);
    const migrations = Array.isArray(options.migrations) ? options.migrations.filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim().slice(0, 200)) : [];
    return {
        schema: SCHEMA,
        version,
        channel,
        publishedAt: options.publishedAt ? new Date(options.publishedAt).toISOString() : new Date().toISOString(),
        minSupportedVersion,
        extensionVersion,
        companionVersion,
        notes,
        migrations,
        compatibility: {
            chromeManifestVersion: 3,
            minimumCompanionVersion: "0.1.0",
            extensionStoragePreserved: true,
        },
        packages: {
            release: {
                name: releaseName,
                url: assetUrl(repository, tag, releaseName),
                size: releaseInfo.size,
                sha256: releaseInfo.sha256,
                signatureUrl: assetUrl(repository, tag, signatureName),
            },
            chrome: {
                name: chromeName,
                url: assetUrl(repository, tag, chromeName),
                size: chromeInfo.size,
                sha256: chromeInfo.sha256,
            },
        },
    };
}

function writeReleaseManifest(outPath, manifest) {
    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    const temp = outPath + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(manifest, null, 2) + "\n");
    fs.renameSync(temp, outPath);
    return outPath;
}

function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i++) {
        const key = argv[i];
        if (!key.startsWith("--")) continue;
        const name = key.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) args[name] = true;
        else {
            args[name] = next;
            i++;
        }
    }
    return args;
}

if (require.main === module) {
    try {
        const args = parseArgs(process.argv.slice(2));
        const notes = args.notesFile ? fs.readFileSync(args.notesFile, "utf8") : args.notes || "";
        const manifest = buildReleaseManifest({
            version: args.version,
            channel: args.channel,
            extensionVersion: args.extensionVersion,
            companionVersion: args.companionVersion,
            minSupportedVersion: args.minSupportedVersion,
            releaseAsset: args.releaseAsset,
            chromeAsset: args.chromeAsset,
            signatureName: args.signatureName,
            notes,
            repository: args.repository,
            tag: args.tag,
            publishedAt: args.publishedAt,
        });
        const out = args.out || "trust5-release-manifest.json";
        writeReleaseManifest(out, manifest);
        process.stdout.write("Wrote " + out + " for Trust5 " + manifest.version + " (" + manifest.channel + ").\n");
    } catch (error) {
        process.stderr.write("Release manifest failed: " + error.message + "\n");
        process.exitCode = 1;
    }
}

module.exports = { SCHEMA, CHANNELS, REPOSITORY, buildReleaseManifest, writeReleaseManifest, sha256File, parseArgs };
