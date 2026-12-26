// Re-exports used by the desktop server, kept in one place for tests.
export { collectCandidates, validateCandidate } from "./api-discovery.mjs";
export { discoverNetwork, authoriseDevice, runAuthorisedSsh } from "./network-discovery.mjs";
