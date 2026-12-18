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