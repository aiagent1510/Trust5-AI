# Trust5 Network Scanner
Discovers candidate devices on a bounded private network and scans only machines explicitly enrolled in the authorised-machine registry.

Discovery is RFC1918 IPv4 only, prefixes /16 through /30, maximum 256 hosts per run. It checks TCP 22 (SSH) and 43127 (Trust5 Companion) only. Discovery does not authenticate, inspect devices, or enrol candidates automatically.

SSH requires an OpenSSH identity inside the current user's .ssh directory and a host key already trusted in OpenSSH known_hosts. StrictHostKeyChecking=yes and BatchMode=yes are always enabled. Unknown or changed host keys are rejected. Inventory runs a fixed Python 3 script and reports basic host/OS/CPU/disk/GPU metadata. No user files, browser data, credentials, environment values or process memory are inspected.

Companion scans call the existing authenticated /v1/system/scan endpoint. The remote Companion must be deliberately made reachable on the LAN. By default it binds to loopback only. On a remote Windows PC, set TRUST5_COMPANION_BIND to its private LAN address, retain a random 64+ character TRUST5_COMPANION_TOKEN, and restrict inbound TCP 43127 in Windows Firewall to the coordinator or trusted management subnet. Never expose it to the public internet. Companion tokens are supplied per scan and are not persisted.

Limitations: IPv4 RFC1918 only; max 256 hosts per run; SSH currently requires Python 3 as python3 on the remote host; SSH host keys must be verified out of band; Companion pairing tokens are requested each scan. No remote installation, arbitrary commands, configuration changes or desktop control are performed.

API: GET /v1/network/machines; POST /v1/network/discover {cidr}; POST /v1/network/machines/ssh {name,address,username,port,identityFile}; POST /v1/network/machines/companion {name,address,port}; POST /v1/network/machines/:id/scan {companionToken}; DELETE /v1/network/machines/:id. All require Companion bearer authentication and allowlisted extension origin.