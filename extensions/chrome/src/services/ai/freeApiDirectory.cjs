// Trust5 v0.9.9 Free API Directory, ported into the unified Scout runtime.
// This is a discovery index, not a live guarantee. Scout verifies current terms.
const FREE_API_DIRECTORY = [
  {id:"pollinations-text",name:"Pollinations text",category:"ai",keyless:true,api:"https://text.pollinations.ai/openai",signupUrl:"",freeWhat:"Community OpenAI-compatible text inference; availability and limits can change.",tags:["llm","chat","keyless","community"]},
  {id:"groq",name:"Groq",category:"ai",keyless:false,api:"https://api.groq.com/openai/v1",signupUrl:"https://console.groq.com/keys",freeWhat:"Published developer free tier; verify current model and rate limits.",tags:["llm","chat","free","fast"]},
  {id:"gemini",name:"Google AI Studio Gemini",category:"ai",keyless:false,api:"https://generativelanguage.googleapis.com/v1beta/openai",signupUrl:"https://aistudio.google.com/apikey",freeWhat:"Free-tier Gemini and Gemma access subject to current model-specific quotas.",tags:["llm","chat","free","vision"]},
  {id:"cerebras",name:"Cerebras",category:"ai",keyless:false,api:"https://api.cerebras.ai/v1",signupUrl:"https://cloud.cerebras.ai",freeWhat:"Developer access with published limits; check current token and model quotas.",tags:["llm","chat","free","fast"]},
  {id:"openrouter-free",name:"OpenRouter free models",category:"ai",keyless:false,api:"https://openrouter.ai/api/v1",signupUrl:"https://openrouter.ai/keys",freeWhat:"Models tagged free; model availability and request limits vary.",tags:["llm","router","free"]},
  {id:"github-models",name:"GitHub Models",category:"ai",keyless:false,api:"https://models.inference.ai.azure.com",signupUrl:"https://github.com/settings/tokens",freeWhat:"Free developer inference quota with an eligible GitHub token; limits vary.",tags:["llm","chat","free"]},
  {id:"cloudflare-ai",name:"Cloudflare Workers AI",category:"ai",keyless:false,api:"https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1",signupUrl:"https://developers.cloudflare.com/workers-ai/",freeWhat:"Free daily allowance on eligible plans; verify current neuron limits.",tags:["llm","free","edge"]},
  {id:"mistral",name:"Mistral",category:"ai",keyless:false,api:"https://api.mistral.ai/v1",signupUrl:"https://console.mistral.ai",freeWhat:"Experiment/developer access subject to eligibility and rate limits.",tags:["llm","chat","free"]},
  {id:"nvidia-nim",name:"NVIDIA NIM",category:"ai",keyless:false,api:"https://integrate.api.nvidia.com/v1",signupUrl:"https://build.nvidia.com",freeWhat:"Developer evaluation access for selected models; check current terms.",tags:["llm","free"]},
  {id:"sambanova",name:"SambaNova",category:"ai",keyless:false,api:"https://api.sambanova.ai/v1",signupUrl:"https://cloud.sambanova.ai",freeWhat:"Developer free access/credits subject to current account terms.",tags:["llm","free","fast"]},
  {id:"chutes",name:"Chutes",category:"ai",keyless:false,api:"https://llm.chutes.ai/v1",signupUrl:"https://chutes.ai",freeWhat:"Community inference access; check current credits, rate limits and privacy terms.",tags:["llm","community","free"]},
  {id:"zhipu-glm",name:"Zhipu GLM",category:"ai",keyless:false,api:"https://open.bigmodel.cn/api/paas/v4",signupUrl:"https://open.bigmodel.cn",freeWhat:"Selected models may have free access; verify current availability.",tags:["llm","cn","free"]},
  {id:"cohere",name:"Cohere",category:"ai",keyless:false,api:"https://api.cohere.ai/compatibility/v1",signupUrl:"https://dashboard.cohere.com/api-keys",freeWhat:"Trial/developer keys may be available; check current restrictions.",tags:["llm","free"]},
  {id:"huggingface",name:"Hugging Face Inference",category:"ai",keyless:false,api:"https://router.huggingface.co/v1",signupUrl:"https://huggingface.co/settings/tokens",freeWhat:"Limited monthly inference credits on eligible accounts.",tags:["llm","free","models"]},
  {id:"modelscope",name:"ModelScope",category:"ai",keyless:false,api:"https://api-inference.modelscope.cn/v1",signupUrl:"https://modelscope.cn",freeWhat:"Selected hosted model inference with account token; verify quotas.",tags:["llm","cn","free"]},
  {id:"open-meteo",name:"Open-Meteo",category:"weather",keyless:true,api:"https://api.open-meteo.com",signupUrl:"",freeWhat:"Weather forecast API; free access subject to published non-commercial terms.",tags:["weather","keyless"]},
  {id:"openweathermap",name:"OpenWeatherMap",category:"weather",keyless:false,api:"https://api.openweathermap.org/data/2.5",signupUrl:"https://home.openweathermap.org/api_keys",freeWhat:"Free plan with limited current-weather and forecast requests.",tags:["weather","free"]},
  {id:"tomorrow-io",name:"Tomorrow.io",category:"weather",keyless:false,api:"https://api.tomorrow.io/v4",signupUrl:"https://app.tomorrow.io",freeWhat:"Developer tier with request limits; check current plan.",tags:["weather","free"]},
  {id:"met-norway",name:"MET Norway",category:"weather",keyless:true,api:"https://api.met.no/weatherapi/locationforecast/2.0",signupUrl:"https://api.met.no/weatherapi/documentation",freeWhat:"Public forecast API; identify requests with a descriptive User-Agent.",tags:["weather","keyless","eu"]},
  {id:"nasa",name:"NASA APIs",category:"data",keyless:true,api:"https://api.nasa.gov",signupUrl:"https://api.nasa.gov",freeWhat:"Public demo key and free personal API keys with published limits.",tags:["space","keyless","demo"]},
  {id:"nominatim",name:"OpenStreetMap Nominatim",category:"geo",keyless:true,api:"https://nominatim.openstreetmap.org",signupUrl:"https://nominatim.org/release-docs/latest/api/Overview/",freeWhat:"Public geocoding service with strict usage policy and rate limits.",tags:["geo","keyless"]},
  {id:"ip-api",name:"ip-api.com",category:"geo",keyless:true,api:"http://ip-api.com/json",signupUrl:"https://ip-api.com",freeWhat:"Free non-commercial IP geolocation over HTTP; verify current limits.",tags:["ip","geo","keyless"]},
  {id:"ipwhois",name:"ipwho.is",category:"geo",keyless:true,api:"https://ipwho.is",signupUrl:"",freeWhat:"Public IP lookup endpoint; subject to usage terms and limits.",tags:["ip","geo","keyless"]},
  {id:"opencage",name:"OpenCage",category:"geo",keyless:false,api:"https://api.opencagedata.com/geocode/v1",signupUrl:"https://opencagedata.com/api",freeWhat:"Free developer quota with request-rate and daily limits.",tags:["geo","free"]},
  {id:"frankfurter",name:"Frankfurter",category:"finance",keyless:true,api:"https://api.frankfurter.app",signupUrl:"https://frankfurter.dev",freeWhat:"Public ECB exchange-rate data; no API key required.",tags:["currency","keyless"]},
  {id:"coingecko",name:"CoinGecko",category:"finance",keyless:true,api:"https://api.coingecko.com/api/v3",signupUrl:"https://www.coingecko.com/en/api",freeWhat:"Public crypto market data with rate limits; demo key raises limits.",tags:["crypto","free","keyless"]},
  {id:"alphavantage",name:"Alpha Vantage",category:"finance",keyless:false,api:"https://www.alphavantage.co/query",signupUrl:"https://www.alphavantage.co/support/",freeWhat:"Free key with limited daily stock, forex and indicator requests.",tags:["stocks","free"]},
  {id:"wikipedia",name:"Wikimedia REST",category:"data",keyless:true,api:"https://en.wikipedia.org/api/rest_v1",signupUrl:"https://api.wikimedia.org",freeWhat:"Public encyclopedia summaries and page data.",tags:["data","keyless","encyclopedia"]},
  {id:"hackernews",name:"Hacker News API",category:"data",keyless:true,api:"https://hacker-news.firebaseio.com/v0",signupUrl:"https://github.com/HackerNews/API",freeWhat:"Public stories, comments and user data.",tags:["news","keyless"]},
  {id:"openlibrary",name:"Open Library",category:"data",keyless:true,api:"https://openlibrary.org",signupUrl:"https://openlibrary.org/developers/api",freeWhat:"Public book metadata, covers and search.",tags:["books","keyless"]},
  {id:"restcountries",name:"REST Countries",category:"data",keyless:true,api:"https://restcountries.com/v3.1",signupUrl:"",freeWhat:"Public country, currency, capital and population data.",tags:["data","keyless"]},
  {id:"pokeapi",name:"PokéAPI",category:"data",keyless:true,api:"https://pokeapi.co/api/v2",signupUrl:"https://pokeapi.co",freeWhat:"Public Pokémon data API.",tags:["data","keyless","games"]},
  {id:"dictionary",name:"Free Dictionary API",category:"data",keyless:true,api:"https://api.dictionaryapi.dev",signupUrl:"",freeWhat:"Public English definitions, phonetics and audio.",tags:["data","keyless","language"]},
  {id:"jikan",name:"Jikan",category:"data",keyless:true,api:"https://api.jikan.moe/v4",signupUrl:"https://jikan.moe",freeWhat:"Unofficial public MyAnimeList data API.",tags:["data","keyless","anime"]},
  {id:"tmdb",name:"TMDB",category:"data",keyless:false,api:"https://api.themoviedb.org/3",signupUrl:"https://www.themoviedb.org/settings/api",freeWhat:"Developer API access subject to terms and rate limits.",tags:["movies","free"]},
  {id:"omdb",name:"OMDb",category:"data",keyless:false,api:"https://www.omdbapi.com",signupUrl:"https://www.omdbapi.com/apikey",freeWhat:"Free key tier with limited daily requests.",tags:["movies","free"]},
  {id:"github-public",name:"GitHub public REST API",category:"data",keyless:true,api:"https://api.github.com",signupUrl:"https://github.com/settings/tokens",freeWhat:"Unauthenticated public data quota; a user-owned token increases limits.",tags:["data","code","keyless"]},
  {id:"census",name:"US Census Bureau",category:"data",keyless:false,api:"https://api.census.gov",signupUrl:"https://api.census.gov/data/key_signup.html",freeWhat:"Free API key for public demographic datasets.",tags:["data","free","government"]},
  {id:"datagov",name:"api.data.gov",category:"data",keyless:false,api:"https://api.data.gov",signupUrl:"https://api.data.gov/signup/",freeWhat:"One free key for participating US federal APIs.",tags:["data","free","government"]},
  {id:"newsdata",name:"NewsData.io",category:"data",keyless:false,api:"https://api.newsdata.io/v2",signupUrl:"https://newsdata.io",freeWhat:"Free developer credits with daily limits.",tags:["news","free"]},
  {id:"searxng",name:"SearXNG",category:"search",keyless:true,api:"https://github.com/searxng/searxng",signupUrl:"https://searx.space",freeWhat:"Open-source metasearch; public instances vary, self-hosting is available.",tags:["search","keyless","selfhost"]},
  {id:"wikipedia-search",name:"Wikipedia search",category:"search",keyless:true,api:"https://en.wikipedia.org/w/api.php?action=query&list=search&format=json",signupUrl:"",freeWhat:"Public full-text encyclopedia search.",tags:["search","keyless"]},
  {id:"jsonplaceholder",name:"JSONPlaceholder",category:"tools",keyless:true,api:"https://jsonplaceholder.typicode.com",signupUrl:"",freeWhat:"Fake REST API for client testing and prototyping.",tags:["test","keyless"]},
  {id:"httpbin",name:"httpbin",category:"tools",keyless:true,api:"https://httpbin.org",signupUrl:"",freeWhat:"HTTP request/response inspection and echo endpoints.",tags:["test","keyless"]},
  {id:"libretranslate",name:"LibreTranslate",category:"tools",keyless:true,api:"https://libretranslate.com/translate",signupUrl:"https://libretranslate.com",freeWhat:"Open translation software; public instances may rate-limit, self-hosting is free.",tags:["language","keyless","selfhost"]},
  {id:"cloudflare-dns",name:"Cloudflare DNS JSON",category:"tools",keyless:true,api:"https://cloudflare-dns.com/dns-query",signupUrl:"https://developers.cloudflare.com/1.1.1.1/",freeWhat:"Public DNS-over-HTTPS JSON endpoint.",tags:["dns","keyless"]},
  {id:"pollinations-image",name:"Pollinations image",category:"media",keyless:true,api:"https://image.pollinations.ai/prompt/{prompt}",signupUrl:"",freeWhat:"Community image-generation endpoint; availability and privacy terms can change.",tags:["image","keyless","generation"]},
  {id:"picsum",name:"Picsum",category:"media",keyless:true,api:"https://picsum.photos",signupUrl:"https://picsum.photos",freeWhat:"Public placeholder image service.",tags:["image","keyless"]},
  {id:"youtube",name:"YouTube Data API",category:"media",keyless:false,api:"https://www.googleapis.com/youtube/v3",signupUrl:"https://console.cloud.google.com",freeWhat:"Google API quota system with daily unit limits.",tags:["video","free"]},
  {id:"spotify",name:"Spotify Web API",category:"media",keyless:false,api:"https://api.spotify.com/v1",signupUrl:"https://developer.spotify.com/dashboard",freeWhat:"Developer app access subject to current development-mode restrictions.",tags:["music","free"]},
  {id:"deezer",name:"Deezer public API",category:"media",keyless:true,api:"https://api.deezer.com",signupUrl:"https://developers.deezer.com/api",freeWhat:"Public music search and metadata endpoints; verify availability.",tags:["music","keyless"]},
  {id:"supabase",name:"Supabase",category:"infra",keyless:false,api:"https://supabase.com",signupUrl:"https://supabase.com/dashboard",freeWhat:"Free project tier for Postgres, Auth, Storage and Edge Functions, subject to limits.",tags:["database","infra","free"]},
  {id:"firebase",name:"Firebase Spark",category:"infra",keyless:false,api:"https://firebase.google.com",signupUrl:"https://console.firebase.google.com",freeWhat:"No-cost Spark plan for selected Firebase services with usage limits.",tags:["database","infra","free"]},
  {id:"cloudflare-workers",name:"Cloudflare Workers",category:"infra",keyless:false,api:"https://workers.cloudflare.com",signupUrl:"https://dash.cloudflare.com",freeWhat:"Free serverless requests and storage allowances subject to plan limits.",tags:["infra","compute","free"]}
];
function sortKeylessFirst(items) { return [...items].sort((a,b) => Number(b.keyless)-Number(a.keyless)); }
function searchDirectory(query, options = {}) {
  const terms = String(query || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
  const category = String(options.category || "").toLowerCase();
  const limit = Math.max(1, Math.min(60, Number(options.limit) || 40));
  const hits = FREE_API_DIRECTORY.filter((entry) => {
    if (category && entry.category !== category) return false;
    const haystack = [entry.id,entry.name,entry.category,entry.api,entry.signupUrl,entry.freeWhat,(entry.tags||[]).join(" ")].join(" ").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  return sortKeylessFirst(hits).slice(0,limit);
}
function directoryCount() { return FREE_API_DIRECTORY.length; }
function formatDirectoryHits(entries) {
  if (!entries?.length) return "Free API Directory: no matches.";
  return entries.map((entry) => [
    "DIRECTORY: "+entry.name+" ["+entry.category+"]"+(entry.keyless?" [NO KEY REQUIRED]":""),
    "  endpoint: "+entry.api,
    entry.signupUrl ? "  official access: "+entry.signupUrl : "",
    "  free access: "+entry.freeWhat
  ].filter(Boolean).join("\n")).join("\n");
}
const DEFAULT_FREE_API_SOURCE = "https://raw.githubusercontent.com/nejib1/Free-LLM/main/data/providers.json";
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;

function normalizeFreeLlmCatalog(payload, now = Date.now()) {
  if (!payload || payload.name !== "Free-LLM catalog" || !Array.isArray(payload.providers) || payload.providers.length > 500) {
    throw new Error("The Free-LLM directory returned an unsupported catalog format.");
  }
  const generatedAt = Date.parse(payload.generated_at || "");
  if (!Number.isFinite(generatedAt)) throw new Error("The Free-LLM directory has no valid generated date.");
  if (generatedAt > now + 24 * 60 * 60 * 1000) throw new Error("The Free-LLM catalog is dated in the future. Refresh it later rather than trusting future-dated provider or quota claims.");
  const safeHttps = (value) => { try { const url = new URL(String(value || "")); return url.protocol === "https:" ? url.href : ""; } catch (_) { return ""; } };
  const providers = payload.providers.filter((item) => item && typeof item.slug === "string" && typeof item.name === "string").map((item) => {
    const baseUrl = item.openai_base_url || item.base_url || "";
    const models = Array.isArray(item.models) ? item.models.map((model) => typeof model === "string" ? model : model?.id || model?.key || model?.name).filter((model) => typeof model === "string").slice(0, 40) : [];
    const tier = item.free_tier === "truly_free" ? "Listed as ongoing free access" : item.free_tier === "credits" ? "Listed as free credits/trial" : String(item.free_tier || "Free-tier status unspecified");
    const limit = [item.rate_limit, item.daily_limit].filter((value) => typeof value === "string" && value.trim()).join(" · ");
    return {
      id: item.slug.slice(0, 100), name: item.name.slice(0, 120), category: item.category || "ai",
      baseUrl, openAiCompatible: item.openai_compatible === true && /^https:\/\//i.test(baseUrl),
      freeTier: [tier, item.signup_requirement ? "Access: " + item.signup_requirement : "", item.credits ? "Credits: " + item.credits + (item.credits_duration ? " (" + item.credits_duration + ")" : "") : ""].filter(Boolean).join(" · "),
      rateLimits: limit || "Limits not listed", models, verified: item.verified === true,
      signupUrl: safeHttps(item.key_help_url) || safeHttps(item.url) || safeHttps(item.website), docsUrl: safeHttps(item.url),
      source: "nejib1/Free-LLM public catalog", notes: "Community catalog metadata, not an endorsement or guarantee. Confirm the provider's official terms, privacy policy, current pricing and model availability before sending data."
    };
  });
  return { providers, generatedAt: new Date(generatedAt).toISOString(), source: payload.source || "https://free-llm.com" };
}

async function fetchFreeApiDirectory(options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable in this browser.");
  const response = await fetchImpl(DEFAULT_FREE_API_SOURCE, { cache: "no-store", signal: AbortSignal.timeout(15000), headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Free-LLM catalog request failed with HTTP " + response.status + ".");
  const declaredLength = Number(response.headers?.get?.("content-length") || 0);
  if (declaredLength > MAX_CATALOG_BYTES) throw new Error("Free-LLM catalog exceeds the 2 MB safety limit.");
  let text = "";
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value?.byteLength || 0;
      if (bytes > MAX_CATALOG_BYTES) { await reader.cancel(); throw new Error("Free-LLM catalog exceeds the 2 MB safety limit."); }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } else {
    text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_CATALOG_BYTES) throw new Error("Free-LLM catalog exceeds the 2 MB safety limit.");
  }
  let payload;
  try { payload = JSON.parse(text); } catch (_) { throw new Error("Free-LLM catalog was not valid JSON."); }
  return normalizeFreeLlmCatalog(payload, options.now);
}

module.exports={FREE_API_DIRECTORY,searchDirectory,directoryCount,formatDirectoryHits,DEFAULT_FREE_API_SOURCE,normalizeFreeLlmCatalog,fetchFreeApiDirectory};
