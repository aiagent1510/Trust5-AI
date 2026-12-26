"use strict";

// Per-agent model profiles: send different kinds of work to different saved
// model profiles. A role profile is only active when its model profile still
// exists and is valid; anything else falls back to the active model profile,
// so a role can never point at a model the user has not configured.
// Adapted from Trust5 root src/common/agent-profiles.js (MIT).

const { normalizeModelProfile } = require("./modelProfiles.cjs");

const AGENT_PROFILE_DEFS = Object.freeze([
    { id: "coding", name: "Coding", note: "Main assistant steps: plans, tools and page work." },
    { id: "research", name: "Research", note: "Delegated research work that searches the web." },
    { id: "vision", name: "Vision", note: "Assistant turns once a screenshot is in the chat." },
]);

function defaultAgentProfiles() {
    return {
        coding: { profileId: "" },
        research: { profileId: "" },
        vision: { profileId: "" },
    };
}

// Tolerant shape for old settings, half-written values and imports.
function normalizeAgentProfiles(raw) {
    const out = defaultAgentProfiles();
    if (!raw || typeof raw !== "object") return out;
    for (const { id } of AGENT_PROFILE_DEFS) {
        const value = raw[id];
        if (value && typeof value === "object") {
            out[id] = { profileId: typeof value.profileId === "string" ? value.profileId.trim() : "" };
        }
    }
    return out;
}

// Valid saved model profiles, the only ones a role may point at.
function assignableProfiles(modelProfiles) {
    if (!Array.isArray(modelProfiles)) return [];
    const out = [];
    for (const profile of modelProfiles) {
        try {
            const normalized = normalizeModelProfile(profile);
            out.push({ id: normalized.id, name: normalized.name, provider: normalized.provider, providerLabel: normalized.providerLabel, model: normalized.model });
        } catch (_) {
            /* invalid saved profile is ignored, not offered */
        }
    }
    return out;
}

// Resolve a role to its saved model profile, or null when unset or no longer
// valid against the configured profiles.
function resolveAgentProfile(settings, roleId) {
    const def = AGENT_PROFILE_DEFS.find((item) => item.id === roleId);
    if (!def || !settings || typeof settings !== "object") return null;
    const roles = normalizeAgentProfiles(settings.agentProfiles);
    const profileId = roles[roleId].profileId;
    if (!profileId) return null;
    const match = assignableProfiles(settings.modelProfiles).find((profile) => profile.id === profileId);
    if (!match) return null;
    return { roleId: def.id, roleName: def.name, profileId: match.id, ...match };
}

// The profile a run of this role should use: the role's valid profile, or the
// active model profile as a safe fallback.
function effectiveProfileForRole(settings, roleId, activeProfile) {
    const matched = resolveAgentProfile(settings, roleId);
    if (matched) return { ...matched, fallback: false };
    if (!activeProfile) return null;
    return { roleId, roleName: (AGENT_PROFILE_DEFS.find((item) => item.id === roleId) || {}).name || roleId, id: activeProfile.id || "", name: activeProfile.name || "", provider: activeProfile.provider || "", model: activeProfile.model || "", fallback: true };
}

module.exports = {
    AGENT_PROFILE_DEFS,
    defaultAgentProfiles,
    normalizeAgentProfiles,
    assignableProfiles,
    resolveAgentProfile,
    effectiveProfileForRole,
};
