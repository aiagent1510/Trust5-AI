# Trust5 v0.48.0 — End-to-end fixes for startup, scanning and auto-add

This build fixes races and wiring gaps found by running the real browser and Desktop E2E tests.

## Fixed

- **Key scanner controls work during page startup.** Buttons such as Insert example, Clear, Run scan, Scan all PC and Auto scan PC + network attach before slow storage reads. Early clicks are not lost.
- **Late helper startup no longer drops the pending scan.** If Chrome starts before Trust5's helper, opening Settings pairs with the helper and runs the waiting startup scan. It also works when the retry alarm fires first.
- **First auto-added working key becomes active.** A scan result with a working key now selects that provider, instead of leaving a built-in keyless card active.
- **Startup no longer overwrites saved settings.** Migration and built-in setup jobs run one after the other and re-read config before saving. Saved network scan ranges and provider keys stay in place during Chrome startup.
- **Scanner settings read the latest config at change time.** A stale in-memory settings object cannot erase a valid network range.

## Checks run here (Linux VM)

- Root `npm test`: **574 pass, 0 fail**.
- Platform tests: **91 pass, 0 fail, 1 skipped**.
- Browser E2E (real Chromium extension): browser (19), scanner (10), auto-scan (5), auto-keys (6), helper-late (4), inventory (9), PC scan (8), Companion (4), one-click (5), super-agent (13).
- Desktop E2E: 11 checks pass.
- Self-check and doctor pass.
- Fresh unzip checks and secret scan run after the ZIP rebuild.

## Not verified here

- Windows execution of `.cmd`, `.ps1` and `.vbs`, real Windows Ollama/LM Studio, and Chrome Load unpacked were not run on Windows.
- The Desktop UI changes were not viewed by a person here.
- A parallel run of several heavy Chromium E2E tests at once had one timing flake in auto-keys. Run alone, auto-keys passed all 6 checks.
