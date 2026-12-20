# Trust5 AI Assistant — Privacy Policy

Last updated: 20 December 2026

Trust5 AI Assistant is a Chrome extension made by the Trust5 project. This policy explains what Trust5 does with your data.

## Short version

- Trust5 has no developer server. The developer does not collect, see or sell your data.
- Trust5 has no analytics, telemetry or advertising code.
- Your chats, settings, API keys, memory notes, knowledge library and work queue stay in your Chrome profile on your computer.
- When you send a message, Trust5 sends it directly to the AI provider you selected. That provider's own privacy policy applies to that request.
- You decide which websites Trust5 can access. It has no website access until you grant it.

## What Trust5 stores on your computer

Trust5 saves these items in your Chrome profile:

- Settings: provider, model, endpoint, system prompt, voice and update preferences.
- API keys for the providers you add. Keys are stored as AES-GCM ciphertext in Chrome local storage. The encryption key is derived from the public extension ID, so this is not a hard security boundary against someone who can open your unlocked Chrome profile.
- Chat history, saved workflows, skills, assistant profiles, reminders and growth summaries.
- Memory notes in IndexedDB. Memory notes are not encrypted at rest.
- The knowledge library in IndexedDB: extracted document text, chunks and search indexes. These are not encrypted at rest.
- The list of websites you allowed Trust5 to access.

You can delete this data at any time in Trust5 settings, or remove it all by removing the extension.

## When data leaves your computer

Trust5 sends data only in these cases, and only when you start the action:

- **AI provider:** the prompt, the chat context, attached text and any screenshot you explicitly send go to the provider you choose in settings, through that provider's API.
- **Web search (off by default):** if you turn on Web search, the provider you chose may send your question and search terms to its own web search service to ground the answer. Those searches leave your browser and are billed by that provider.
- **Automatic failover (off by default):** if you turn it on, Trust5 may send the current prompt to your backup providers.
- **Optional Windows Companion:** if you install and pair it, Trust5 talks to the Companion on your own computer (`http://127.0.0.1:43127`). The Companion is optional and not part of the extension package.
- **Voice chat and voice input (only when you start them):** Trust5 uses Chrome's built-in speech recognition. Chrome sends the microphone audio to Google's speech service to make text. Trust5 does not record or store your audio. Spoken replies use the browser's built-in voice on your computer. If you pick OpenAI TTS or ElevenLabs as your speech provider, Trust5 sends the reply text (not your microphone audio) to that provider to make the audio. The audio is played and not saved by Trust5.
- **Optional local voice server:** if you set up the GPT-Live voice helper, Trust5 talks to a local server you run and that server sends audio to OpenAI for live voice.
- **Direct live voice (Muse Realtime Voice or Grok Voice):** if you pick one of these engines in settings and start Live voice conversation, Trust5 streams your microphone audio directly to Meta or xAI for that session and plays the spoken reply. Trust5 does not record or store the audio. For Grok Voice, Trust5 first asks xAI for a short-lived token using your saved xAI key.
- **Optional MCP servers:** if you add an MCP server in settings, Trust5 sends tool requests to the server address you entered.
- **Optional public API discovery:** if you choose to scan an OpenAPI or public GitHub repository URL, Trust5 sends a read-only request to that address. Trust5 does not attach your provider keys to that request.
- **Update check:** Trust5 asks GitHub for public Trust5 release information. No personal data or keys are sent.

The developer of Trust5 has no server that receives this data.

## Permissions Trust5 asks for

- `storage`: saves your settings, chats, memory and library index in your Chrome profile.
- `sidePanel`: shows the Trust5 chat panel in the side panel.
- `debugger`: lets the browser agent read and act on a page when you start a browser task. This mode is separate and off by default.
- `activeTab`: reads the current tab's address when you open Trust5 or add the page.
- `tabs`: links each conversation to its tab and finds the active tab.
- `scripting`: adds the page controller only to a site you allowed, and reads the current page when you choose Add current webpage.
- `alarms`: runs the update check and reminder checks on a timer.
- `downloads`: saves a verified update package to your Downloads folder when you press Update on an unpacked install.
- Optional website access (`http://*/*`, `https://*/*`): asked one site at a time. Nothing is granted until you approve it.

## Website access and browser control

- Trust5 has no static all-site access and no static content scripts.
- The browser agent asks for access to one website at a time. Chrome shows a permission prompt. If you decline, Trust5 cannot read or change that site.
- The `debugger` permission lets the browser agent read pages and click or type through Chrome DevTools Protocol. It is always shown on the install prompt. If you do not want browser control, leave the browser agent mode off.
- Screen Vision starts only after you choose a screen in Chrome's own screen-sharing dialog. Trust5 sends one still image for that request. It does not record audio or save screenshots in chat history.

## What Trust5 never does

- It does not sell or rent your data.
- It does not use your data for advertising.
- It does not send your data to the developer.
- It does not use your data to decide credit, insurance or employment.
- It does not load or run remote code. All Trust5 code is inside the extension package.

## Your choices and rights

You control your data directly in the extension: delete memories, knowledge documents, chat history, workflows, reminders, saved sites and API keys at any time. Removing the extension deletes its local storage from Chrome. Data held by an AI provider is governed by that provider's account settings and privacy policy.

## Children

Trust5 is not directed to children under 13. You need a provider account and key from the provider's own service to use a cloud provider.

## Changes

If this policy changes, the new version appears in the Trust5 repository and in the next extension release with a new date.

## Contact

Questions about privacy: open an issue at https://github.com/aiagent1510/Trust5-AI/issues or use the support address shown on the Chrome Web Store listing.

## Open source

Trust5 is based on OpenSidekick and is licensed under Apache-2.0. The source code is public at https://github.com/aiagent1510/Trust5-AI.
