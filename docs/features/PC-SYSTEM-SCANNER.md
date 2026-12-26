# Trust5 PC / Laptop System Scanner

## Purpose

The System Scanner inventories the computer running the Windows Companion so Trust5 can understand the local hardware, installed development/AI tools and model servers before assigning work. It is read-only. It is not the network scanner; network-wide discovery and SSH/Companion enrolment are separate.

## User experience

Trust5 Settings gains **System Scanner** with a **Scan PC / Laptop** action. Results include hostname/OS/architecture, CPU/RAM, GPU and disk details where available, common runtimes, known AI applications, local model services/models, and the host's active network interfaces.

## Implementation

- Authenticated `GET /v1/system/scan` on the Windows Companion.
- Extension uses its existing paired loopback Companion client.
- Windows hardware/disk inventory uses fixed, non-interactive PowerShell CIM queries; GPU fallback uses a fixed `nvidia-smi` query.
- Runtime checks use fixed executable names with `where.exe`/`which` and no shell.
- Local AI endpoints are fixed loopback URLs: Ollama `127.0.0.1:11434`, LM Studio `127.0.0.1:1234`, LocalAI `127.0.0.1:8080`, llama.cpp `127.0.0.1:8081`.

## Privacy and safety boundaries

- No API keys, passwords, tokens, browser cookies, environment-variable values or credential files are read or returned.
- No recursive file scan, file-content scan, registry credential scan, process-memory inspection or secret discovery.
- No port-range scan, subnet sweep, remote SSH connection or network-device probing.
- No software is installed, started, stopped, modified or removed.
- No user-supplied command, executable path or URL is accepted.
- Results return to the paired extension; this feature does not upload them to a Trust5 cloud service.

## Limitations

- GPU/disk detail depends on OS tooling; missing tooling returns partial results.
- Installed-app detection checks common locations, not every registry entry or arbitrary drive.
- Local model services must be running to report models.
- Network interface addresses are reported for the local host only; they are not used to discover or connect to other machines.

## Future extension

A separate **Scan Network** feature will enrol individually authorised computers through SSH or Trust5 Companion and maintain a central machine registry. This PC scanner deliberately does not perform network discovery or remote access.

## In the root Trust5 extension (v0.28.0)

The root (plain JavaScript) extension and its local service now have this
scanner too. It uses the same code from GitHub Trust5-AI commit `9d9a878`:
`tools/trust5-companion/src/systemScan.js` and `systemInventory.js`, wrapped by
`service/system-scan.mjs` and exposed as `GET` / `POST /system/scan` on the
local Trust5 service (`service/server.mjs`, bearer token required,
extension-origin CORS allowed).

In Settings, **PC scanner** (card `#sec-pc-scan`) uses the same local service
URL and token as **Key scanner**. Press **Scan this PC / Laptop** to show:

- computer name, operating system, architecture and uptime
- CPU model and logical cores, memory total/available
- GPU, GPU telemetry, volumes, physical disks, storage health and battery
- Windows system event health (last 7 days)
- local AI services and models on fixed loopback addresses
- installed AI/developer apps and developer tools
- network interfaces on this computer

It is read-only and covers this computer only. The same safety boundaries as
above apply. The card works without pairing the Windows Companion, because
the local Trust5 service runs the scanner on the same computer.
