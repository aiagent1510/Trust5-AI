# Trust5 AI Assistant — Chrome Web Store listing pack

Copy these texts into the Chrome Web Store Developer Dashboard. Keep the wording exact so the listing matches the code and the privacy policy.

## Store name

Trust5 AI Assistant

## Short description (max 132 characters)

Private AI side panel for chat, browser help and local models. You choose the provider and keep your keys.

Length: 109 characters.

## Detailed description

Trust5 is a private AI assistant that lives in the Chrome side panel. Ask questions, work with the current page, and keep your own model and keys.

**Use local or online models**

- Run a local model with Ollama or LM Studio. Nothing leaves your computer.
- Or connect your own account with OpenAI, Anthropic Claude, Google Gemini, OpenRouter, Groq, DeepSeek, Mistral, xAI Grok, Meta Muse, Z.ai, Together AI, Fireworks AI, Cerebras, Perplexity, OVHcloud or any OpenAI-compatible endpoint.
- Discover the model list from your account, test the connection and switch profiles.
- Add Meta Muse in one step: save your Meta Model API key and pick `muse-spark-1.3`, `muse-wonder-1.0` or `muse-ember-1.1` in the settings page.
- Optional failover to backup providers. Cloud backup stays off unless you turn it on.

**Chat with context**

- Chat in the side panel with Markdown answers, stopping a reply, and retrying.
- When a reasoning model sends its thinking, Trust5 shows it in a collapsible "Thinking" block above the answer.
- Voice chat lets you talk back and forth: Trust5 speaks each reply aloud, then listens for your next sentence. It uses Chrome's built-in speech recognition and voices. You can also pick your own OpenAI TTS or ElevenLabs voice.
- Live voice can talk directly to Meta Muse Realtime Voice or xAI Grok Voice with your own key, as well as the optional GPT-Live session server.
- Turn on Web search to let OpenAI, Meta Muse, xAI Grok, Anthropic and Gemini ground answers in live web results. Source links are added at the end of the answer.
- Add the current webpage, or attach text, code, PDF, DOCX, XLSX and ZIP files.
- Build a local knowledge library and local memory notes you control.
- Saved workflows, skills, assistant profiles and reminders help you repeat common tasks.

**Browser Agent mode**

- Separate mode for page tasks. You grant access to one website at a time.
- Trust5 reads the page and acts only on the site you allowed.
- Screen Vision sends one still image only after you pick a screen in Chrome's own prompt.

**Privacy first**

- No Trust5 server, no analytics and no ads.
- Your chats, keys, memory and documents stay in your Chrome profile.
- Messages go directly to the AI provider you pick.

**What you need**

- For local use: Ollama or another local model server on your computer. No account needed.
- For cloud use: your own API key from a provider. Several providers offer a free tier.
- Optional: the Trust5 Windows Companion for desktop actions and signed updates.

Trust5 is open source under Apache-2.0.

## Category and details

- Category: Productivity
- Language: English
- Search terms idea: AI assistant, side panel, local model, Ollama, privacy, browser agent

## Single purpose statement (Privacy practices tab)

Trust5 is a single-purpose AI assistant: it lets the user chat with an AI model they choose (local or their own cloud account) inside Chrome's side panel, with optional help on the current webpage and optional local files the user adds.

## Permission justifications

| Permission | Why Trust5 asks for it |
| --- | --- |
| `storage` | Saves the user's settings, chats, memory, knowledge library index and update state in the Chrome profile. |
| `sidePanel` | Shows the Trust5 chat panel in Chrome's side panel. |
| `debugger` | Lets the browser agent read the page and click or type through the Chrome DevTools Protocol when the user starts a browser task. The agent is a separate, off-by-default mode. |
| `activeTab` | Reads the current tab's address and basic tab info when the user opens Trust5 or asks about the current page. |
| `tabs` | Finds the active tab and links each conversation to its tab, so replies do not mix between tabs. |
| `scripting` | Injects the page controller into a website only after the user grants access to that website, and reads the current page when the user chooses Add current webpage. |
| `alarms` | Runs the periodic update check and scheduled reminder checks while Chrome is open. |
| `downloads` | Saves a verified update package to the Downloads folder when the user presses Update on an unpacked install. |
| Optional host permissions `http://*/*`, `https://*/*` | Requested per website at runtime. Trust5 has no website access until the user grants it for one site. Local providers also use local addresses such as `http://127.0.0.1:11434`. |

## Remote code

Choose **No, I am not using remote code.** All JavaScript is bundled in the package: `dist/*.bundle.js`, the PDF worker `dist/pdf.worker.mjs` and the icon images. The extension does not fetch scripts, eval remote strings or load remote modules. Release data and update packages are data files only, and update packages are checked before use.

## Data use disclosures (Privacy practices tab)

Answer for each data type:

| Data type | Handled? | Notes |
| --- | --- | --- |
| Personally identifiable information | No | Trust5 has no accounts and no developer server. |
| Health information | No | Not requested or stored by Trust5. |
| Financial and payment information | No | Provider billing stays with the provider. Trust5 never asks for card data. |
| Authentication information | Yes — stored locally only, not sent to the developer | The user's provider API keys are stored in the Chrome profile to call that provider. |
| Personal communications | Yes — not sent to the developer | Chat text is stored locally and sent only to the AI provider the user chose. |
| Location | No | Trust5 does not read or store location. |
| Web history | Yes — local processing only, not sent to the developer | The browser agent reads the current tab address and page content when the user runs a task or adds the page. |
| User activity | Yes — local processing only, not sent to the developer | Clicks and typing on a page happen only in Browser Agent mode on a site the user allowed. |
| Website content | Yes — not sent to the developer | Page text goes to the AI provider the user chose only when the user asks Trust5 about that page. |

Certify all three statements: data is **not** sold to third parties; data is **not** used or transferred for purposes unrelated to the single purpose; data is **not** used or transferred to determine creditworthiness or for lending.

## Privacy policy URL

Publish `PRIVACY.md` from this folder at a public HTTPS URL and paste that URL in the dashboard. Good choices:

- `https://trust5.ae/privacy` if the Trust5 website is updated with the same text.
- A GitHub Pages page for this repository, for example `https://aiagent1510.github.io/Trust5-AI/privacy.html`.

The URL must open without a login.

## Reviewer notes (test instructions)

Trust5 needs no Trust5 account and no test credentials. It uses the user's own model or local model.

1. Install Trust5. On first install, the settings page opens.
2. Pick a provider:
   - Local, no key: run Ollama at `http://127.0.0.1:11434` and add an Ollama profile, or
   - Cloud: add a provider API key in **API keys** and save. Google Gemini and OpenRouter offer free-tier keys.
3. Press **Add model**, then **Discover available models**, select a model, press **Test model connection**, and save.
4. Click the Trust5 toolbar icon or press Alt+Shift+T to open the side panel.
5. Type a message in **Assistant** mode.
6. Browser Agent mode asks for access to the current website. Grant or refuse as you wish.

The Windows Companion, the local voice server and update checks are optional and not needed to review the extension.

## Images for the dashboard

- Store icon (128×128): use `extensions/chrome/images/icon128.png`.
- Screenshot 1 (1280×800): `trust5-store-settings-1280x800.png`. A real screenshot of the built extension settings page with the default local model card.
- Screenshot 2 (1280×800): `trust5-store-side-panel-1280x800.png`. A real screenshot of the built side panel page, placed on a Trust5 background.
- Small promo tile (440×280): `trust5-store-promo-440x280.png`. The Trust5 logo and one line of text.

These three PNG files come with the Trust5 store pack. `SCREENSHOTS.md` records how they were captured and how to capture new ones after a UI change. No people, awards, ratings or fake chat replies appear in the images.
