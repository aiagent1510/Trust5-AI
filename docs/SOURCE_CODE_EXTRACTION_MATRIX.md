# Trust5 Source Code Extraction Matrix

> Architecture rule: **Desktop computer control lives in the Windows Companion**; **browser automation lives in the Chrome MV3 extension**; both report to the same Trust5 manager/workforce with explicit user approval and revocable permissions.

| Project | Repository | Area | License Status | Reuse Decision | Trust5 Destination | Integration Status |
| --- | --- | --- | --- | --- | --- | --- |
| **Open Interpreter** | `OpenInterpreter/open-interpreter` | Local code/terminal execution, approval loop | Verify commit license before copy | Adapt architecture & approval loop | Windows Companion | Not started |
| **Self-Operating Computer** | `OthersideAI/self-operating-computer` | Screenshot capture + multimodal coordinate clicks | Verify commit license before copy | Adapt vision-to-action loop | Windows Companion | Not started |
| **Agent S** | `simular-ai/Agent-S` | GUI grounding, screen perception, multi-step planning | Verify commit license before copy | Adapt planning & grounding patterns | Windows Companion | Not started |
| **UI-TARS Desktop** | `bytedance/UI-TARS-desktop` | Visual GUI automation, coordinate grounding | Verify commit license before copy | Adapt grounding concepts (avoid full framework) | Windows Companion | Not started |
| **Opensky** | Verify upstream source before reuse | Cross-platform desktop agent, voice, MCP | Unverified (directory listing only) | Hold until upstream repo & license verified | Windows Companion | Rejected (unverified) |
| **BrowserBee** | `parsaghaffari/browserbee` | Side-panel UI, task memory, cost tracking, approvals | Verify commit license before copy | Adapt approval prompts & cost tracking | Chrome Extension (`src/`) | Not started |
| **IO Software Browser Agent** | `io-software-ai/browser-agent` | Serverless MV3 DOM interaction, multi-page research | Verify commit license before copy | Adapt DOM inspection & multi-page research | Chrome Extension (`src/`) | Not started |
| **AgentLimb** | `hooosberg/AgentLimb` | Local MCP bridge, background tab control | Verify commit license before copy | Adapt MCP bridge & tab session management | Extension + Companion Bridge | Not started |
| **Autono** | `MatiasV3B/Autono` | MV3 side-panel navigation copilot, MCP | Verify commit license before copy | Verify repo & adapt navigation helpers | Chrome Extension (`src/`) | Not started |
| **OI Browser Agent** | `hvbhanot/OI-Browser-Agent` | Open WebUI side-panel, screenshot vision nav | Verify commit license before copy | Adapt screenshot vision navigation flow | Chrome Extension (`src/`) | Not started |

## Trust5 Branch Inventory (Verified on `origin`)

- `main` — baseline repository layout (`extensions/`, `public/`, `tools/`, `docs/`).
- `integration/best-of-all-branches-2026-12` — dark first-run welcome & starter prompt cards (`ed54cb2`). Base for `feat/trust5-super-assistant`.
- `trust5/zai-free-api-platform` — build & Chrome installation docs (`9c1708f`).
- `zai/always-on-companion` — Z.ai Companion execution & screen vision planning (`e80e93f`).
- `zai/p0-stability-fixes-v3` — permission-based Screen Vision & privacy docs (`6b53bb9`).
- `Trust5-webstore-v1.5.1-clean.zip` — standalone MV3 Chrome Web Store build (uploaded as draft `kephadopoalnodjmibogekilhfcoahbg`).
