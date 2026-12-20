# Trust5 Super Assistant Architecture (`trustfive.co.uk`)

Goal: give every user of `trustfive.co.uk` a personal AI workspace assistant inside Chrome (and on the web) that helps with day-to-day work—emails, calendar, documents, summaries, and web tasks—starting with **£0 infrastructure cost** and a **bring-your-own-key** model.

---

## 1. Free Database & Backend Options

| Option | Free Tier | Best For |
| --- | --- | --- |
| **Supabase (Recommended)** | 500 MB Postgres, 50k monthly active users, built-in Auth, Row-Level Security (RLS) | User accounts, saved prompts, chat history, workspace settings |
| **Cloudflare D1 + Workers** | 5 GB SQLite storage, 100k requests/day | Lightweight API proxy, rate limiting, edge webhooks |
| **Firebase Spark** | 1 GiB Firestore, Auth, Hosting | Quick prototyping with Google sign-in |

**Recommended starting stack:**
- **Auth + Database:** Supabase Free Tier (Postgres + RLS so each user can only access their own rows).
- **Suggested minimal tables:**
  - `profiles` (`id`, `email`, `display_name`, `created_at`)
  - `assistant_settings` (`user_id`, `default_provider`, `default_model`, `system_prompt`, `updated_at`)
  - `saved_prompts` (`id`, `user_id`, `title`, `body`, `category`, `created_at`)
  - `conversations` (`id`, `user_id`, `title`, `messages_json`, `updated_at`)
- **Security rule:** Never store raw third-party API keys in plaintext on shared servers if the user brings their own key. Keep BYO keys in `chrome.storage.local` (or encrypt per-user if cloud sync is explicitly enabled).

---

## 2. Google Free API & Easy Onboarding

- **LLM Brain:** Google AI Studio **Gemini API** (free tier).
- **1-click user onboarding flow:**
  1. User clicks **"Get a free Gemini API key"** -> opens `https://aistudio.google.com/apikey`.
  2. User pastes the key into Trust5 Options (saved locally in `chrome.storage.local`).
  3. Trust5 runs a quick test ping and shows **Connected**.

---

## 3. Google Workspace Integration (Day-to-Day Work)

Use **Google OAuth 2.0** (`chrome.identity.launchWebAuthFlow` or web OAuth on `trustfive.co.uk`) so each user connects **their own** Google account:
- **Gmail API:** read, summarize, draft, and reply to emails (always ask user confirmation before sending).
- **Google Calendar API:** view upcoming schedule, suggest free slots, create events.
- **Google Drive & Docs API:** summarize docs, create drafts/notes.

**Testing strategy:** Keep the Google Cloud OAuth consent screen in **Testing** mode while testing with your own email account. Submit for Google OAuth verification before opening Gmail/Drive scopes to the public.

---

## 4. Using Google Colab to Improve Trust5

See `colab/Trust5-Colab-Lab.ipynb` to:
- Test and refine Trust5 system prompts against `gemini-2.5-flash`.
- Run repeatable benchmarks for email triage, page summarization, and daily planning.
- Experiment with new workflows before shipping updates to the Chrome extension.

---

## 5. Phased Rollout

1. **Phase 1 (Now):** Branch `feat/trust5-super-assistant`, Chrome Web Store clean build (`v1.5.1`), Gemini BYO onboarding, and Colab Lab notebook.
2. **Phase 2:** Connect `trustfive.co.uk` login + Supabase Free Tier database for syncing prompts and preferences.
3. **Phase 3:** Add Gmail, Calendar, and Drive OAuth tools (tested privately first, then verified for public launch).
