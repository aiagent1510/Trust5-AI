# Using Ollama models on another PC

Trust5 supports one saved Ollama profile per computer. The laptop running Chrome can use models installed on a desktop or another computer on the same trusted private network.

## Connect a second computer

1. On the computer that runs Ollama, find its private LAN IPv4 address (for example, `192.168.1.50`).
2. Configure Ollama on that computer to listen for LAN connections, using `OLLAMA_HOST=0.0.0.0:11434`. This binds Ollama on all network interfaces, so the Windows Firewall restriction in the next step is essential; if you have multiple network interfaces, bind to the trusted LAN address where your Ollama setup supports it.
3. Set `OLLAMA_ORIGINS` on that computer to the exact Trust5 extension origin shown by the extension's 403 guidance. Do not use `*`.
4. Restart Ollama so it inherits the updated environment.
5. In Windows Firewall, allow inbound TCP port `11434` only on the Private profile and only from your trusted LAN/subnet (or the laptop's IP). Do not create a Public-profile rule or router port-forward.
6. In Trust5 Settings → Models & providers, add or duplicate an Ollama profile. Give it a name such as `Desktop Ollama`, and set the server URL to `http://192.168.1.50:11434`.
7. Choose **Discover available models**, select the model installed on that PC, then use **Test model connection** and save.

Use a different named profile for each Ollama computer. Switching profiles changes which machine handles new requests. The model stays on its host PC; prompts and images are sent across the LAN to that Ollama server.

## Important security notes

- This is a direct LAN connection, not a cloud relay.
- Ollama does not provide built-in authentication for its standard HTTP API. The `0.0.0.0` listener is not itself LAN-only. The Windows Firewall must block untrusted interfaces and allow port 11434 only from the laptop or trusted private subnet.
- Never expose port 11434 directly to the public internet or forward it on your router.
- Browser-based discovery cannot safely scan arbitrary LAN address ranges. Trust5 discovers models from the exact endpoint you enter; it does not scan the network.
- The computer hosting Ollama must be awake, connected to the network, and running Ollama.

## Troubleshooting

- **Cannot connect:** confirm both computers are on the same network, Ollama is running, and the host firewall permits the laptop.
- **HTTP 403:** add the exact Trust5 extension origin to `OLLAMA_ORIGINS` on the Ollama host, then fully restart Ollama.
- **No models listed:** check the URL and install at least one model on the host computer.


The Arena development branch runs the Chrome extension regression tests, Companion tests, dependency audit and production build in GitHub Actions from the extension's own directory. The unpacked extension is published as a workflow artifact when that run succeeds.
