// The Free API Directory — every service we know of that WANTS you to use
// its API free: keyless public endpoints, officially-free tiers, public
// demo keys and free-trial keys. This is the curated, legitimate half of
// "every free API on the planet": services that publish their own free
// access for people like you to build and test with.
//
// What deliberately does NOT belong here: leaked keys other people's repos
// republish. Those aren't "people letting you use them" — they're stolen,
// providers revoke them within hours, and using them is someone else's
// bill. Scout hunts free APIs; it does not loot them.
//
// Fields:
//   id, name        stable identity
//   category        "ai" | "weather" | "geo" | "finance" | "data" |
//                   "search" | "tools" | "media" | "infra"
//   keyless         true = works with NO key at all
//   api             the endpoint to call
//   signupUrl       where a free key comes from ("" when keyless)
//   freeWhat        what you actually get free
//   tags            search helpers

export const FREE_API_DIRECTORY = [
  // ── AI / LLM inference ───────────────────────────────────────────────
  { id: "pollinations-text", name: "Pollinations text", category: "ai", keyless: true, api: "https://text.pollinations.ai/openai", signupUrl: "", freeWhat: "Keyless OpenAI-compatible chat models. No signup, no key, no card — add it as a provider and go.", tags: ["llm", "chat", "keyless", "community"] },
  { id: "groq", name: "Groq free tier", category: "ai", keyless: false, api: "https://api.groq.com/openai/v1", signupUrl: "https://console.groq.com/keys", freeWhat: "~1,000 requests/day at LPU speed. Llama, Qwen, DeepSeek distills; tool calling works.", tags: ["llm", "chat", "free", "fast"] },
  { id: "gemini", name: "Google AI Studio (Gemini)", category: "ai", keyless: false, api: "https://generativelanguage.googleapis.com/v1beta/openai", signupUrl: "https://aistudio.google.com/apikey", freeWhat: "Gemini Flash + Gemma free, big daily allowance, no card. Best single free key for an agent.", tags: ["llm", "chat", "free", "vision"] },
  { id: "cerebras", name: "Cerebras free tier", category: "ai", keyless: false, api: "https://api.cerebras.ai/v1", signupUrl: "https://cloud.cerebras.ai", freeWhat: "~1M tokens/day free on the fastest inference anywhere.", tags: ["llm", "chat", "free", "fast"] },
  { id: "openrouter-free", name: "OpenRouter :free models", category: "ai", keyless: false, api: "https://openrouter.ai/api/v1", signupUrl: "https://openrouter.ai/keys", freeWhat: "Every model tagged ':free' costs nothing — dozens. ~50 req/day free, 1,000/day after a one-time $10 top-up.", tags: ["llm", "router", "free"] },
  { id: "github-models", name: "GitHub Models", category: "ai", keyless: false, api: "https://models.inference.ai.azure.com", signupUrl: "https://github.com/settings/tokens", freeWhat: "GPT-4o / Llama / DeepSeek free with just a GitHub PAT.", tags: ["llm", "chat", "free"] },
  { id: "cloudflare-ai", name: "Cloudflare Workers AI", category: "ai", keyless: false, api: "https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1", signupUrl: "https://developers.cloudflare.com/workers-ai/", freeWhat: "10,000 neurons/day free — Llama, Gemma, Qwen, embeddings.", tags: ["llm", "free", "edge"] },
  { id: "mistral-free", name: "Mistral Experiment tier", category: "ai", keyless: false, api: "https://api.mistral.ai/v1", signupUrl: "https://console.mistral.ai", freeWhat: "Free Experiment tier (~1B tokens/month) with a free API key.", tags: ["llm", "chat", "free"] },
  { id: "nvidia-nim", name: "NVIDIA NIM", category: "ai", keyless: false, api: "https://integrate.api.nvidia.com/v1", signupUrl: "https://build.nvidia.com", freeWhat: "Free evaluation tier on NVIDIA's cloud — DeepSeek, Llama, Nemotron.", tags: ["llm", "free"] },
  { id: "sambanova", name: "SambaNova free tier", category: "ai", keyless: false, api: "https://api.sambanova.ai/v1", signupUrl: "https://cloud.sambanova.ai", freeWhat: "Free tier + $5 signup credit; Llama 405B served fast.", tags: ["llm", "free", "fast"] },
  { id: "chutes", name: "Chutes", category: "ai", keyless: false, api: "https://llm.chutes.ai/v1", signupUrl: "https://chutes.ai", freeWhat: "Free community inference on Bittensor — open models, free key from chutes.ai, no card.", tags: ["llm", "community", "free"] },
  { id: "zhipu-glm-flash", name: "Zhipu GLM-4-Flash", category: "ai", keyless: false, api: "https://open.bigmodel.cn/api/paas/v4", signupUrl: "https://open.bigmodel.cn", freeWhat: "GLM-4-Flash is completely FREE for every registered account; GLM-4V-Flash vision model free too.", tags: ["llm", "cn", "free"] },
  { id: "cohere-trial", name: "Cohere trial keys", category: "ai", keyless: false, api: "https://api.cohere.ai/compatibility/v1", signupUrl: "https://dashboard.cohere.com/api-keys", freeWhat: "Free trial keys; OpenAI-compatible endpoint included.", tags: ["llm", "free"] },
  { id: "huggingface-inference", name: "Hugging Face Inference", category: "ai", keyless: false, api: "https://router.huggingface.co/v1", signupUrl: "https://huggingface.co/settings/tokens", freeWhat: "Free monthly inference credits across thousands of open models.", tags: ["llm", "free", "models"] },
  { id: "modelscope", name: "ModelScope", category: "ai", keyless: false, api: "https://api-inference.modelscope.cn/v1", signupUrl: "https://modelscope.cn", freeWhat: "Hundreds of open models, free inference with a ModelScope token.", tags: ["llm", "cn", "free"] },

  // ── Weather ──────────────────────────────────────────────────────────
  { id: "open-meteo", name: "Open-Meteo", category: "weather", keyless: true, api: "https://api.open-meteo.com", signupUrl: "", freeWhat: "KEYLESS weather forecast API — global, hourly, no key for non-commercial use.", tags: ["weather", "keyless"] },
  { id: "openweathermap", name: "OpenWeatherMap", category: "weather", keyless: false, api: "https://api.openweathermap.org/data/2.5", signupUrl: "https://home.openweathermap.org/api_keys", freeWhat: "Free key: 60 calls/min current weather + forecast + geocoding.", tags: ["weather", "free"] },
  { id: "tomorrow-io", name: "Tomorrow.io", category: "weather", keyless: false, api: "https://api.tomorrow.io/v4", signupUrl: "https://app.tomorrow.io", freeWhat: "Free key with generous hourly limits; hyperlocal forecasts.", tags: ["weather", "free"] },
  { id: "met-norway", name: "MET Norway", category: "weather", keyless: true, api: "https://api.met.no/weatherapi/locationforecast/2.0", signupUrl: "https://api.met.no/weatherapi/documentation", freeWhat: "KEYLESS (identify with a User-Agent) — Norwegian Met Institute global forecasts.", tags: ["weather", "keyless", "eu"] },
  { id: "nasa", name: "NASA public APIs", category: "weather", keyless: true, api: "https://api.nasa.gov", signupUrl: "https://api.nasa.gov", freeWhat: "APOD imagery, Mars weather, NEO — the DEMO_KEY is officially published for anyone, and free personal keys are one click.", tags: ["space", "keyless", "demo"] },

  // ── Geo / IP ─────────────────────────────────────────────────────────
  { id: "nominatim", name: "OpenStreetMap Nominatim", category: "geo", keyless: true, api: "https://nominatim.openstreetmap.org", signupUrl: "https://nominatim.org/release-docs/latest/api/Overview/", freeWhat: "KEYLESS forward/reverse geocoding on the planet's open map.", tags: ["geo", "keyless"] },
  { id: "ip-api", name: "ip-api.com", category: "geo", keyless: true, api: "http://ip-api.com/json", signupUrl: "https://ip-api.com", freeWhat: "KEYLESS IP geolocation for non-commercial use, 45 req/min.", tags: ["ip", "geo", "keyless"] },
  { id: "ipwhois", name: "ipwho.is", category: "geo", keyless: true, api: "https://ipwho.is", signupUrl: "", freeWhat: "KEYLESS IP lookup — country, city, ASN, with an HTTPS endpoint.", tags: ["ip", "geo", "keyless"] },
  { id: "opencage", name: "OpenCage geocoder", category: "geo", keyless: false, api: "https://api.opencagedata.com/geocode/v1", signupUrl: "https://opencagedata.com/api", freeWhat: "Free key: 1 request/second, worldwide geocoding.", tags: ["geo", "free"] },

  // ── Finance ──────────────────────────────────────────────────────────
  { id: "frankfurter", name: "Frankfurter", category: "finance", keyless: true, api: "https://api.frankfurter.app", signupUrl: "https://frankfurter.dev", freeWhat: "KEYLESS ECB exchange rates — /latest, time series, no signup.", tags: ["currency", "keyless"] },
  { id: "coingecko", name: "CoinGecko", category: "finance", keyless: true, api: "https://api.coingecko.com/api/v3", signupUrl: "https://www.coingecko.com/en/api", freeWhat: "Public crypto prices free without a key (rate-limited); free demo key raises limits.", tags: ["crypto", "free", "keyless"] },
  { id: "alphavantage", name: "Alpha Vantage", category: "finance", keyless: false, api: "https://www.alphavantage.co/query", signupUrl: "https://www.alphavantage.co/support/", freeWhat: "Free key: 25 requests/day stocks, forex, crypto indicators.", tags: ["stocks", "free"] },

  // ── Data / knowledge ─────────────────────────────────────────────────
  { id: "wikipedia", name: "Wikimedia REST", category: "data", keyless: true, api: "https://en.wikipedia.org/api/rest_v1", signupUrl: "https://api.wikimedia.org", freeWhat: "KEYLESS summaries, pageviews, search across every Wikipedia.", tags: ["data", "keyless", "encyclopedia"] },
  { id: "hackernews", name: "Hacker News API", category: "data", keyless: true, api: "https://hacker-news.firebaseio.com/v0", signupUrl: "https://github.com/HackerNews/API", freeWhat: "KEYLESS — every story, comment and user, real-time.", tags: ["news", "keyless"] },
  { id: "openlibrary", name: "Open Library", category: "data", keyless: true, api: "https://openlibrary.org", signupUrl: "https://openlibrary.org/developers/api", freeWhat: "KEYLESS book data, covers, full-text search.", tags: ["books", "keyless"] },
  { id: "restcountries", name: "REST Countries", category: "data", keyless: true, api: "https://restcountries.com/v3.1", signupUrl: "", freeWhat: "KEYLESS country data — capitals, currencies, flags, populations.", tags: ["data", "keyless"] },
  { id: "pokeapi", name: "PokéAPI", category: "data", keyless: true, api: "https://pokeapi.co/api/v2", signupUrl: "https://pokeapi.co", freeWhat: "KEYLESS Pokémon data — the classic demo API.", tags: ["data", "keyless", "games"] },
  { id: "dictionary", name: "Free Dictionary API", category: "data", keyless: true, api: "https://api.dictionaryapi.dev", signupUrl: "", freeWhat: "KEYLESS English definitions, phonetics, audio.", tags: ["data", "keyless", "language"] },
  { id: "jikan", name: "Jikan", category: "data", keyless: true, api: "https://api.jikan.moe/v4", signupUrl: "https://jikan.moe", freeWhat: "KEYLESS MyAnimeList data — anime, manga, people.", tags: ["data", "keyless", "anime"] },
  { id: "tmdb", name: "TMDB", category: "data", keyless: false, api: "https://api.themoviedb.org/3", signupUrl: "https://www.themoviedb.org/settings/api", freeWhat: "Free key: movie and TV metadata, posters, search (the data IMDb charges for).", tags: ["movies", "free"] },
  { id: "omdb", name: "OMDb", category: "data", keyless: false, api: "https://www.omdbapi.com", signupUrl: "https://www.omdbapi.com/apikey", freeWhat: "Free key: 1,000/day movie info.", tags: ["movies", "free"] },
  { id: "github-public", name: "GitHub public REST", category: "data", keyless: true, api: "https://api.github.com", signupUrl: "https://github.com/settings/tokens", freeWhat: "KEYLESS for public data at 60 req/hr; add a free PAT → 5,000/hr.", tags: ["data", "code", "keyless"] },
  { id: "census", name: "US Census Bureau", category: "data", keyless: false, api: "https://api.census.gov", signupUrl: "https://api.census.gov/data/key_signup.html", freeWhat: "Free key: every US dataset — population, income, housing.", tags: ["data", "free", "government"] },
  { id: "datagov", name: "api.data.gov", category: "data", keyless: false, api: "https://api.data.gov", signupUrl: "https://api.data.gov/signup/", freeWhat: "One free key unlocks 100+ US federal APIs (NREL, FDA, NIH…).", tags: ["data", "free", "government"] },
  { id: "newsdata", name: "NewsData.io", category: "data", keyless: false, api: "https://api.newsdata.io/v2", signupUrl: "https://newsdata.io", freeWhat: "Free key: 200 news credits/day, 150+ countries.", tags: ["news", "free"] },

  // ── Search ───────────────────────────────────────────────────────────
  { id: "searxng", name: "SearXNG", category: "search", keyless: true, api: "https://github.com/searxng/searxng", signupUrl: "https://searx.space", freeWhat: "Open-source metasearch — public instances are keyless (JSON API), or self-host unlimited.", tags: ["search", "keyless", "selfhost"] },
  { id: "wikipedia-search", name: "Wikipedia search", category: "search", keyless: true, api: "https://en.wikipedia.org/w/api.php?action=query&list=search&format=json", signupUrl: "", freeWhat: "KEYLESS full-text search over the encyclopedia.", tags: ["search", "keyless"] },

  // ── Dev tools ────────────────────────────────────────────────────────
  { id: "jsonplaceholder", name: "JSONPlaceholder", category: "tools", keyless: true, api: "https://jsonplaceholder.typicode.com", signupUrl: "", freeWhat: "KEYLESS fake REST API — the standard for testing clients.", tags: ["test", "keyless"] },
  { id: "httpbin", name: "httpbin", category: "tools", keyless: true, api: "https://httpbin.org", signupUrl: "", freeWhat: "KEYLESS HTTP request/response inspection echo service.", tags: ["test", "keyless"] },
  { id: "libretranslate", name: "LibreTranslate", category: "tools", keyless: true, api: "https://libretranslate.com/translate", signupUrl: "https://libretranslate.com", freeWhat: "Open machine translation — public instance rate-limits keyless; self-host free.", tags: ["language", "keyless", "selfhost"] },
  { id: "cloudflare-dns", name: "Cloudflare DNS JSON", category: "tools", keyless: true, api: "https://cloudflare-dns.com/dns-query", signupUrl: "https://developers.cloudflare.com/1.1.1.1/", freeWhat: "KEYLESS DNS-over-HTTPS JSON — resolve anything, fast.", tags: ["dns", "keyless"] },

  // ── Media ────────────────────────────────────────────────────────────
  { id: "pollinations-image", name: "Pollinations image", category: "media", keyless: true, api: "https://image.pollinations.ai/prompt/{prompt}", signupUrl: "", freeWhat: "KEYLESS image generation: GET a URL with your prompt, get a picture back.", tags: ["image", "keyless", "generation"] },
  { id: "picsum", name: "Picsum", category: "media", keyless: true, api: "https://picsum.photos", signupUrl: "https://picsum.photos", freeWhat: "KEYLESS placeholder images.", tags: ["image", "keyless"] },
  { id: "youtube", name: "YouTube Data API", category: "media", keyless: false, api: "https://www.googleapis.com/youtube/v3", signupUrl: "https://console.cloud.google.com", freeWhat: "Free key with a 10,000-unit/day quota — search, captions, stats.", tags: ["video", "free"] },
  { id: "spotify", name: "Spotify Web API", category: "media", keyless: false, api: "https://api.spotify.com/v1", signupUrl: "https://developer.spotify.com/dashboard", freeWhat: "Free app key: search, previews, playlists (dev mode: 25 users).", tags: ["music", "free"] },
  { id: "deezer", name: "Deezer public API", category: "media", keyless: true, api: "https://api.deezer.com", signupUrl: "https://developers.deezer.com/api", freeWhat: "KEYLESS search + 30-second previews, no key needed.", tags: ["music", "keyless"] },

  // ── Infra / platform free tiers ──────────────────────────────────────
  { id: "supabase", name: "Supabase", category: "infra", keyless: false, api: "https://supabase.com", signupUrl: "https://supabase.com/dashboard", freeWhat: "Free project forever: Postgres, auth, storage, edge functions.", tags: ["database", "infra", "free"] },
  { id: "firebase", name: "Firebase Spark", category: "infra", keyless: false, api: "https://firebase.google.com", signupUrl: "https://console.firebase.google.com", freeWhat: "Spark tier: Firestore, auth, hosting, 10GB storage, no card.", tags: ["database", "infra", "free"] },
  { id: "cloudflare-workers", name: "Cloudflare Workers", category: "infra", keyless: false, api: "https://workers.cloudflare.com", signupUrl: "https://dash.cloudflare.com", freeWhat: "100,000 requests/day free serverless compute + KV + R2.", tags: ["infra", "compute", "free"] },
];

/**
 * Terms-everywhere search over the directory, keyless entries first.
 * Mirrors searchCatalog's shape so one search box serves both.
 */
export function searchDirectory(query) {
  const terms = String(query || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!terms.length) return sortKeylessFirst([...FREE_API_DIRECTORY]);
  const hits = FREE_API_DIRECTORY.filter((p) => {
    const hay = [p.id, p.name, p.category, p.freeWhat, p.api, (p.tags || []).join(" ")]
      .join(" ")
      .toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
  return sortKeylessFirst(hits);
}

function sortKeylessFirst(list) {
  return [...list].sort((a, b) => (b.keyless ? 1 : 0) - (a.keyless ? 1 : 0));
}

export function directoryCount() {
  return FREE_API_DIRECTORY.length;
}

/** The text tool result Scout's model sees for a directory search. */
export function formatDirectoryHits(hits) {
  if (!hits || !hits.length) return "free-API directory: no matches.";
  return hits
    .map((h) =>
      [
        `DIRECTORY: ${h.name} [${h.category}]${h.keyless ? " [NO KEY NEEDED]" : ""}`,
        `  api: ${h.api}`,
        h.signupUrl ? `  get access: ${h.signupUrl}` : "",
        `  free: ${h.freeWhat}`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n");
}
