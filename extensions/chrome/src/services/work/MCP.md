# MCP tool connections

Trust5 currently supports MCP **Streamable HTTP** endpoints and optional Bearer tokens. Server metadata is saved in local extension storage; the token map is saved via the encrypted API-key category. Use HTTPS for remote endpoints. Plain HTTP is limited to loopback URLs. The endpoint must allow requests from the extension's `chrome-extension://` origin via CORS.

Trust5 does not let the model choose or invoke MCP tools. A user must connect a configured server, inspect its tool list and input schema, provide JSON arguments, then confirm a dialog that shows the server, tool, description, exact arguments, and an external/destructive-action warning. The response is displayed as text in Settings and is not automatically passed to the chat model.

Only connect servers you trust: a confirmed tool call sends the provided arguments and saved Bearer credential to that endpoint, and the remote server may perform actions outside Trust5. Removing a server deletes its saved credential from the extension vault. Stdio, legacy SSE transport, OAuth flows, MCP resources/prompts, and model-mediated tool orchestration are not supported in this initial implementation.
