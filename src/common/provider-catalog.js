// Provider catalog: 100+ real endpoints you can get an API key for, with the
// cheap / free / hidden-gem ones flagged. Nothing here auto-sends anything —
// it only fills the Add-provider form. Research pass: December 2026.
//
// Fields:
//   id      unique slug
//   name    display name
//   type    "openai" (chat/completions) | "anthropic" (messages)
//   baseUrl endpoint for chat completions ("" = varies, see note)
//   keyUrl  where you sign up / get the key
//   tags    free / cheap / gem / router / local / eu / cn / community / enterprise / fast
//   note    one line of why-you-care
//
// "free"  = permanent free tier. "cheap" = reliably under list price.
// "gem"   = lesser-known and worth knowing. Double-check current pricing —
// it moves fast; a few entries mark "check site" where the endpoint
// varies by account/region.

import { FREE_LLM_PROVIDERS } from "./free-llm-sources.js";
import { KAGGLE_CATALOG_ID, KAGGLE_DEFAULT_MODEL, KAGGLE_MODEL_LABEL, KAGGLE_PROVIDER_NAME } from "./kaggle-provider.js";
import { COLAB_NOTEBOOK_URL, KAGGLE_QWEN_NOTEBOOK_URL } from "./gpu-endpoint-finder.js";

const BASE_PROVIDER_CATALOG = [
  // ── Direct, first-party ──────────────────────────────────────────────
  { id: "openai", name: "OpenAI", type: "openai", baseUrl: "https://api.openai.com/v1", keyUrl: "https://platform.openai.com/api-keys", tags: ["direct"], note: "GPT family, tools + vision." },
  { id: "anthropic", name: "Anthropic (Claude)", type: "anthropic", baseUrl: "https://api.anthropic.com/v1", keyUrl: "https://console.anthropic.com/settings/keys", tags: ["direct"], note: "Claude direct. Best-in-class computer use." },
  { id: "google", name: "Google AI Studio (Gemini)", type: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyUrl: "https://aistudio.google.com/apikey", defaultModel: "gemini-3.5-flash-lite", tags: ["direct", "free", "gem"], note: "FREE tier. No card. Gemini + Gemma. Data used to improve Google outside EU/UK. Starting model: gemini-3.5-flash-lite (gemini-2.5-flash stopped for new users)." },
  { id: "xai", name: "xAI (Grok)", type: "openai", baseUrl: "https://api.x.ai/v1", keyUrl: "https://console.x.ai", tags: ["direct", "cheap"], note: "Grok models; generous image-gen credits each month." },
  { id: "deepseek", name: "DeepSeek", type: "openai", baseUrl: "https://api.deepseek.com/v1", keyUrl: "https://platform.deepseek.com/api_keys", tags: ["direct", "cheap", "gem"], note: "Famously cheap R1-class reasoning; OpenAI-compatible." },
  { id: "mistral", name: "Mistral", type: "openai", baseUrl: "https://api.mistral.ai/v1", keyUrl: "https://console.mistral.ai", tags: ["direct", "free"], note: "Free Experiment tier (~1B tokens/mo). Data training applies." },
  { id: "cohere", name: "Cohere", type: "openai", baseUrl: "https://api.cohere.com/compatibility/v1", keyUrl: "https://dashboard.cohere.com/api-keys", tags: ["direct", "free"], note: "Trial keys: ~1,000 calls/mo free. Command R+." },
  { id: "perplexity", name: "Perplexity", type: "openai", baseUrl: "https://api.perplexity.ai", keyUrl: "https://www.perplexity.ai/settings/api", tags: ["direct"], note: "Sonar models with built-in web research." },
  { id: "ai21", name: "AI21 (Jamba)", type: "openai", baseUrl: "https://api.ai21.com/studio/v1", keyUrl: "https://studio.ai21.com/api-key", tags: ["direct", "gem"], note: "Hybrid SSM-transformer Jamba models." },
  { id: "writer", name: "Writer", type: "openai", baseUrl: "https://api.writer.com/v1", keyUrl: "https://writer.com/api", tags: ["direct", "enterprise"], note: "Palmyra enterprise models." },

  // ── Aggregators / routers — one key, many providers ──────────────────
  { id: "openrouter", name: "OpenRouter", type: "openai", baseUrl: "https://openrouter.ai/api/v1", keyUrl: "https://openrouter.ai/keys", tags: ["router", "free", "gem"], note: "THE aggregator. 25+ models with ':free' suffix; 50 req/day free, 1,000/day after $10 top-up." },
  { id: "requesty", name: "Requesty", type: "openai", baseUrl: "https://router.requesty.ai/v1", keyUrl: "https://app.requesty.ai/api-keys", tags: ["router", "gem"], note: "Unified key over 300+ models, auto model routing, 5% gateway fee. You asked for this one by name." },
  { id: "teamorouter", name: "TeamoRouter", type: "openai", baseUrl: "https://api.teamorouter.com/v1", keyUrl: "https://teamorouter.com", tags: ["router", "cheap", "gem"], note: "Up to 90% off Claude / GPT — the cheap Claude Code hack. Also Anthropic-native at https://api.teamorouter.com (no /v1)." },
  { id: "cheaprouter", name: "CheapRouter", type: "openai", baseUrl: "", keyUrl: "https://cheaprouter.dev", tags: ["router", "cheap", "gem"], note: "Discount router for agents. No fixed base URL — copy yours from their site after signup." },
  { id: "crazyrouter", name: "CrazyRouter", type: "openai", baseUrl: "", keyUrl: "https://crazyrouter.com/en", tags: ["router", "cheap", "gem"], note: "CN aggregator, 300+ models via one OpenAI-compatible key. No fixed base URL — copy yours from their console after signup." },
  { id: "catrouter", name: "CatRouter", type: "openai", baseUrl: "", keyUrl: "https://ai.catrouter.net", tags: ["router", "cheap", "cn", "gem"], note: "Claude/GPT/Gemini pricing in CNY at a discount. No fixed base URL — copy yours from their console after signup." },
  { id: "morph", name: "Morph", type: "openai", baseUrl: "https://api.morphllm.com/v1", keyUrl: "https://www.morphllm.com", tags: ["router", "cheap", "gem"], note: "Their own models undercut everyone — morph-dsv4flash is among the cheapest anywhere (~$0.14/$0.40 per 1M)." },
  { id: "302ai", name: "302.AI", type: "openai", baseUrl: "https://api.302.ai/v1", keyUrl: "https://302.ai", tags: ["router", "cheap", "gem"], note: "Popular pay-as-you-go aggregator, hundreds of models, OpenAI-compatible." },
  { id: "aihubmix", name: "AiHubMix", type: "openai", baseUrl: "https://aihubmix.com/v1", keyUrl: "https://aihubmix.com", tags: ["router", "cheap", "cn"], note: "CN aggregator; cheap GPT/Claude/Gemini relays." },
  { id: "unify", name: "Unify AI", type: "openai", baseUrl: "https://api.unify.ai/v1", keyUrl: "https://unify.ai", tags: ["router", "gem"], note: "Routes per-task to the best model; live benchmark data behind each choice." },
  { id: "martian", name: "Martian", type: "openai", baseUrl: "https://api.martian.dev", keyUrl: "https://withmartian.com", tags: ["router", "gem"], note: "Model-router that picks per prompt — often cheaper and as good." },
  { id: "braintrust", name: "Braintrust", type: "openai", baseUrl: "https://api.braintrust.dev/v1", keyUrl: "https://www.braintrust.dev", tags: ["router", "gem"], note: "Gateway + eval tooling; routes to major labs." },
  { id: "glama", name: "Glama", type: "openai", baseUrl: "", keyUrl: "https://glama.ai/api", tags: ["router", "gem"], note: "Aggregator with per-model transparency. No fixed base URL — copy the gateway URL from your Glama settings." },
  { id: "portkey", name: "Portkey", type: "openai", baseUrl: "https://api.portkey.ai/v1", keyUrl: "https://portkey.ai", tags: ["router", "enterprise"], note: "AI gateway: caching, fallbacks, observability on top of your keys." },
  { id: "helicone", name: "Helicone", type: "openai", baseUrl: "https://api.helicone.ai/v1", keyUrl: "https://www.helicone.ai", tags: ["router"], note: "Logging/rate-limit gateway — mostly BYOK relay." },
  { id: "nanogpt", name: "NanoGPT", type: "openai", baseUrl: "https://api.nano-gpt.com/api/v1", keyUrl: "https://nano-gpt.com/api", tags: ["router", "cheap", "gem"], note: "Prepaid aggregator with near-zero markup on 1,300+ models. OpenAI-compatible API at api.nano-gpt.com." },

  // ── Fast / open-weight inference ─────────────────────────────────────
  { id: "groq", name: "Groq", type: "openai", baseUrl: "https://api.groq.com/openai/v1", keyUrl: "https://console.groq.com/keys", tags: ["fast", "free"], note: "FREE tier: 30 RPM / 1,000 req/day. Insanely fast LPU inference." },
  { id: "cerebras", name: "Cerebras", type: "openai", baseUrl: "https://api.cerebras.ai/v1", keyUrl: "https://cloud.cerebras.ai", tags: ["fast", "free", "gem"], note: "FREE tier, ~1M tokens/day. The fastest tokens-per-second you can get." },
  { id: "sambanova", name: "SambaNova", type: "openai", baseUrl: "https://api.sambanova.ai/v1", keyUrl: "https://cloud.sambanova.ai", tags: ["fast", "free"], note: "Free tier + $5 signup credit. Llama 405B served fast." },
  { id: "chutes", name: "Chutes", type: "openai", baseUrl: "https://llm.chutes.ai/v1", keyUrl: "https://chutes.ai", tags: ["fast", "free", "community", "gem"], note: "Community-run open-weight hosting, free tier, decentralized GPUs." },
  { id: "featherless", name: "Featherless", type: "openai", baseUrl: "https://api.featherless.ai/v1", keyUrl: "https://featherless.ai", tags: ["cheap", "gem"], note: "FLAT-RATE subscription: unlimited use of thousands of open models. The 'all you can eat' option." },
  { id: "novita", name: "Novita AI", type: "openai", baseUrl: "https://api.novita.ai/v3/openai", keyUrl: "https://novita.ai", tags: ["cheap", "gem"], note: "200+ open models, aggressive pricing, deepseek/qwen/llama." },
  { id: "together", name: "Together AI", type: "openai", baseUrl: "https://api.together.xyz/v1", keyUrl: "https://api.together.ai/settings/keys", tags: ["cheap"], note: "Big open-weight catalogue; trial credit at signup." },
  { id: "fireworks", name: "Fireworks AI", type: "openai", baseUrl: "https://api.fireworks.ai/inference/v1", keyUrl: "https://fireworks.ai/account/api-keys", tags: ["fast", "cheap"], note: "Fast fine-tuned + open models, cheap batching." },
  { id: "deepinfra", name: "DeepInfra", type: "openai", baseUrl: "https://api.deepinfra.com/v1/openai", keyUrl: "https://deepinfra.com/dash", tags: ["cheap", "gem"], note: "Often the absolute cheapest per-token host for big open models." },
  { id: "hyperbolic", name: "Hyperbolic", type: "openai", baseUrl: "https://api.hyperbolic.xyz/v1", keyUrl: "https://app.hyperbolic.xyz", tags: ["cheap"], note: "Cheap open-weight GPUs, some free credits." },
  { id: "nebius", name: "Nebius AI Studio", type: "openai", baseUrl: "https://api.studio.nebius.ai/v1", keyUrl: "https://nebius.ai/studio", tags: ["cheap", "eu", "gem"], note: "$1 signup credit; consistently cheap open models; EU-hosted." },
  { id: "lambda", name: "Lambda Labs", type: "openai", baseUrl: "https://api.lambda.ai/v1", keyUrl: "https://cloud.lambdalabs.com", tags: ["cheap"], note: "OpenAI-compatible inference from the GPU-cloud folks." },
  { id: "arliai", name: "ArliAI", type: "openai", baseUrl: "https://api.arliai.com/v1", keyUrl: "https://arliai.com", tags: ["cheap", "gem"], note: "Dirt-cheap open models with a free daily allowance." },
  { id: "kluster", name: "Kluster AI", type: "openai", baseUrl: "https://api.kluster.ai/v1", keyUrl: "https://www.kluster.ai", tags: ["cheap", "gem"], note: "Free trial credits; budget hosting for Llama/Mistral." },
  { id: "siliconflow", name: "SiliconFlow", type: "openai", baseUrl: "https://api.siliconflow.com/v1", keyUrl: "https://cloud.siliconflow.cn", tags: ["cheap", "cn"], note: "CN aggregator of open models, some fully free tiers." },
  { id: "ppio", name: "PPIO", type: "openai", baseUrl: "https://api.ppinfra.com/v3/openai", keyUrl: "https://ppinfra.com", tags: ["cheap", "gem"], note: "Cheap GPU network; open models at very low $/token." },
  { id: "baseten", name: "Baseten", type: "openai", baseUrl: "https://inference.baseten.co/v1", keyUrl: "https://www.baseten.co", tags: ["gem"], note: "$30 signup credit; model APIs + dedicated GPUs." },
  { id: "lepton", name: "Lepton AI", type: "openai", baseUrl: "https://api.lepton.ai/api/v1", keyUrl: "https://www.lepton.ai", tags: ["gem"], note: "Fast open-model API from ex-Alibaba team." },
  { id: "venice", name: "Venice AI", type: "openai", baseUrl: "https://api.venice.ai/api/v1", keyUrl: "https://venice.ai/settings/api", tags: ["cheap", "gem"], note: "Privacy-first: frontier + open models, no-logs." },
  { id: "aimlapi", name: "AI/ML API", type: "openai", baseUrl: "https://api.aimlapi.com/v1", keyUrl: "https://aimlapi.com", defaultModel: "alibaba/qwen3.7-max", models: ["alibaba/qwen3.7-max", "aimlapi/muse-glimmer-1.5-30b-uncensored"], tags: ["router", "cheap", "gem"], note: "1,500+ models behind one OpenAI-compatible key. Starting models: alibaba/qwen3.7-max and aimlapi/muse-glimmer-1.5-30b-uncensored (free, needs at least $1 balance). Fetch models pulls the full list." },
  { id: "inference-net", name: "Inference.net", type: "openai", baseUrl: "https://api.inference.net/v1", keyUrl: "https://inference.net", tags: ["cheap", "gem"], note: "Budget open-model hosting with an OpenAI-compatible endpoint at api.inference.net." },

  // ── Free community gateways (the real hidden gems) ────────────────────
  { id: "llm7", name: "LLM7.io", type: "openai", baseUrl: "https://api.llm7.io/v1", keyUrl: "https://llm7.io", defaultModel: "default", models: ["default"], tags: ["router", "cheap", "gem"], note: "Not a free provider: some models need paid credits. Base URL is https://api.llm7.io/v1 and model `default` answers. Fetch models pulls the full list." },
  { id: "a4f", name: "A4F", type: "openai", baseUrl: "https://api-llm.a4f.co/v1", keyUrl: "https://www.a4f.co", tags: ["free", "gem", "community"], note: "Free aggregator popular in indie projects. Check current status on signup." },
  { id: "zukijourney", name: "Zukijourney", type: "openai", baseUrl: "https://api.zukijourney.xyz/v1", keyUrl: "https://zukijourney.xyz", tags: ["free", "gem", "community"], note: "Community-run free/cheap multi-model gateway — Discord signup, generous trial." },
  { id: "electronhub", name: "ElectronHub", type: "openai", baseUrl: "https://electronhub.xyz/v1", keyUrl: "https://electronhub.xyz", tags: ["free", "gem", "community"], note: "Community gateway with free starter credits across many models." },
  { id: "chatanywhere", name: "ChatAnywhere", type: "openai", baseUrl: "https://api.chatanywhere.tech/v1", keyUrl: "https://chatanywhere.tech", tags: ["free", "gem"], note: "Free GPT-class access daily via GitHub login. Endpoint variants on site." },
  { id: "pollinations", name: "Pollinations (no key)", type: "openai", baseUrl: "https://text.pollinations.ai/openai", keyUrl: "", tags: ["free", "community", "gem"], note: "NO KEY, NO SIGNUP: add it and chat immediately — free community text models, OpenAI-compatible. Some models are rate-limited; a seed/referrer may be asked for busy periods." },

  // ── Cloud platforms with free tiers ───────────────────────────────────
  { id: "cloudflare", name: "Cloudflare Workers AI", type: "openai", baseUrl: "https://api.cloudflare.com/client/v4/accounts/{account-id}/ai/v1", keyUrl: "https://dash.cloudflare.com/?to=/:account/ai", tags: ["free", "gem", "eu"], note: "FREE 10k neurons/day. Replace {account-id} with yours. 20+ models incl. Llama, Gemma." },
  { id: "github-models", name: "GitHub Models", type: "openai", baseUrl: "https://models.github.ai/inference", keyUrl: "https://github.com/settings/personal-access-tokens/new", tags: ["free", "gem"], note: "FREE GPT-4o / Claude / Llama with a GitHub PAT. 15 RPM, 150–1,000 req/day." },
  { id: "vercel-gateway", name: "Vercel AI Gateway", type: "openai", baseUrl: "https://gateway.ai-sdk.com/v1", keyUrl: "https://vercel.com/ai", tags: ["free", "gem"], note: "$5 of free gateway credit every month; BYOK mode too." },
  { id: "huggingface", name: "Hugging Face Router", type: "openai", baseUrl: "https://router.huggingface.co/v1", keyUrl: "https://huggingface.co/settings/tokens", tags: ["cheap", "gem"], note: "One key over many inference partners; PRO gets $2/mo credit." },
  { id: "nvidia", name: "NVIDIA NIM", type: "openai", baseUrl: "https://integrate.api.nvidia.com/v1", keyUrl: "https://build.nvidia.com", tags: ["free", "gem"], note: "Free eval tier — Nemotron, DeepSeek, Llama on NVIDIA's own silicon." },
  { id: "replicate", name: "Replicate", type: "openai", baseUrl: "https://api.replicate.com/v1", keyUrl: "https://replicate.com/account/api-tokens", tags: ["gem"], note: "Huge open-model catalogue. Chat models that are OpenAI-compatible use https://api.replicate.com/v1/chat/completions; image and video models use /predictions." },
  { id: "friendli", name: "FriendliAI", type: "openai", baseUrl: "https://api.friendli.ai/serverless/v1", keyUrl: "https://console.friendli.ai", tags: ["fast", "cheap", "gem"], note: "Fast serverless serving of open models (Llama, Qwen, DeepSeek)." },
  { id: "sensenova", name: "SenseNova (SenseTime)", type: "openai", baseUrl: "https://api.sensenova.cn/compatible-mode/v1", keyUrl: "https://platform.sensenova.cn", tags: ["cheap", "cn", "gem"], note: "SenseTime multimodal models via an OpenAI-compatible endpoint." },
  { id: "internlm", name: "InternLM (Shanghai AI Lab)", type: "openai", baseUrl: "https://internlm.intern-ai.org.cn/api/v1", keyUrl: "https://internlm.intern-ai.org.cn", tags: ["free", "cn", "gem", "open"], note: "Open-weight InternLM models with a free quota on signup." },

  // ── Local / self-hosted ──────────────────────────────────────────────
  { id: "openjarvis", name: "OpenJarvis (local agent)", type: "openai", baseUrl: "http://localhost:8000/v1", keyUrl: "", tags: ["local", "free", "gem", "open"], note: "Local-first personal AI framework (Apache-2.0) from github.com/open-jarvis/OpenJarvis. Run jarvis serve, then add this preset. Exposes /v1/chat/completions, /v1/models and /health." },
  { id: "ollama", name: "Ollama (local)", type: "openai", baseUrl: "http://localhost:11434/v1", keyUrl: "", tags: ["local", "free"], note: "Runs on your machine, no key. Set OLLAMA_ORIGINS=chrome-extension://* and restart." },
  { id: "lmstudio", name: "LM Studio (local)", type: "openai", baseUrl: "http://localhost:1234/v1", keyUrl: "", tags: ["local", "free"], note: "Local server, no key needed." },
  { id: "jan", name: "Jan (local)", type: "openai", baseUrl: "http://localhost:1337/v1", keyUrl: "", tags: ["local", "free"], note: "Open-source desktop app; OpenAI-compatible server." },
  { id: "localai", name: "LocalAI (local)", type: "openai", baseUrl: "http://localhost:8080/v1", keyUrl: "", tags: ["local", "free"], note: "Self-hosted drop-in OpenAI replacement." },
  { id: "llamacpp", name: "llama.cpp server (local)", type: "openai", baseUrl: "http://localhost:8080/v1", keyUrl: "", tags: ["local", "free"], note: "`llama-server` ships OpenAI-compatible endpoints." },
  { id: "vllm", name: "vLLM (local)", type: "openai", baseUrl: "http://localhost:8000/v1", keyUrl: "", tags: ["local", "free"], note: "Production-grade local serving engine." },
  { id: "tgi", name: "TGI (local)", type: "openai", baseUrl: "http://localhost:8091/v1", keyUrl: "", tags: ["local", "free"], note: "Hugging Face text-generation-inference." },
  { id: "openllm", name: "OpenLLM (local)", type: "openai", baseUrl: "http://localhost:3000/v1", keyUrl: "", tags: ["local", "free"], note: "Bentoml's local LLM server." },
  { id: "oobabooga", name: "text-generation-webui (local)", type: "openai", baseUrl: "http://localhost:5000/v1", keyUrl: "", tags: ["local", "free"], note: "Oobabooga's OpenAI-compatible API extension." },
  { id: "litellm", name: "LiteLLM proxy (local)", type: "openai", baseUrl: "http://localhost:4000/v1", keyUrl: "https://docs.litellm.ai", tags: ["local", "free", "router"], note: "Self-host gateway to 100+ upstreams — `litellm --config` then point Trust5 here." },
  {
    id: "colab-muse",
    name: "Google Colab · Muse",
    type: "openai",
    baseUrl: "",
    keyUrl: COLAB_NOTEBOOK_URL,
    defaultModel: "Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf",
    models: ["Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf"],
    tags: ["free", "temporary", "gem", "open"],
    note: "Temporary GPU endpoint from a Google Colab notebook (llama.cpp + ngrok). Open the Colab notebook in a Chrome tab, run the server cell, then press Find server on the provider card: Trust5 reads the HTTPS address that ends in /v1 and the TRUST5_API_KEY value from the notebook output. Colab is temporary: if the runtime stops, start it again and press Find server.",
  },
  {
    id: KAGGLE_CATALOG_ID,
    name: KAGGLE_PROVIDER_NAME,
    type: "openai",
    baseUrl: "",
    keyUrl: KAGGLE_QWEN_NOTEBOOK_URL,
    defaultModel: KAGGLE_DEFAULT_MODEL,
    models: [KAGGLE_DEFAULT_MODEL],
    tags: ["free", "temporary", "gem", "open"],
    note: `Temporary GPU endpoint from a Kaggle notebook: ${KAGGLE_MODEL_LABEL}. Turn on Kaggle GPU access, open the notebook in a Chrome tab, run the server cell, then press Find server on the provider card: Trust5 reads the HTTPS tunnel address (ngrok or cloudflared) that ends in /v1 and the temporary API key from the notebook output. Kaggle sessions stop and the tunnel address changes: start the notebook again and press Find server.`,
  },
  { id: "openwebui", name: "Open WebUI (local)", type: "openai", baseUrl: "http://localhost:3000/v1", keyUrl: "", tags: ["local", "free"], note: "If you run Open WebUI it exposes /v1 with its own keys." },

  // ── China-based (cheap, some with free quota) ────────────────────────
  { id: "zai", name: "Z.ai (GLM)", type: "openai", baseUrl: "https://api.z.ai/api/paas/v4", keyUrl: "https://z.ai/manage-apikey", tags: ["cheap", "gem", "cn"], note: "GLM-4.7/4.6 — huge capability for the money; free GLM access for free-tier users. You asked for this by name." },
  { id: "zai-anthropic", name: "Z.ai (Anthropic-compatible)", type: "anthropic", baseUrl: "https://api.z.ai/api/anthropic", keyUrl: "https://z.ai/manage-apikey", tags: ["cheap", "gem", "cn"], note: "Same Z.ai key, Claude-Code-style /messages endpoint — useful for GLM in Anthropic-shaped clients." },
  { id: "bigmodel", name: "Zhipu BigModel (CN)", type: "openai", baseUrl: "https://open.bigmodel.cn/api/paas/v4", keyUrl: "https://bigmodel.cn", tags: ["cheap", "cn"], note: "Zhipu's CN endpoint; free GLM-4-Flash tier." },
  { id: "moonshot-intl", name: "Kimi (Moonshot, intl)", type: "openai", baseUrl: "https://api.moonshot.ai/v1", keyUrl: "https://platform.moonshot.ai", tags: ["cheap", "gem"], note: "Kimi K2 — one of the best agentic open models, cheap." },
  { id: "moonshot-cn", name: "Moonshot (CN)", type: "openai", baseUrl: "https://api.moonshot.cn/v1", keyUrl: "https://platform.moonshot.cn", tags: ["cheap", "cn"], note: "CN endpoint, often with free starter quota." },
  { id: "qwen-cn", name: "Alibaba Qwen (DashScope CN)", type: "openai", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", keyUrl: "https://bailian.console.aliyun.com", tags: ["free", "cheap", "cn", "gem"], note: "FREE quota every new user. Qwen-VL = best cheap tools+vision combo." },
  { id: "qwen-intl", name: "Alibaba Qwen (intl)", type: "openai", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", keyUrl: "https://modelstudio.alibaba.com", tags: ["free", "cheap", "gem"], note: "International endpoint, also free starter quota." },
  { id: "minimax", name: "MiniMax", type: "openai", baseUrl: "https://api.minimaxi.com/v1", keyUrl: "https://www.minimax.io", tags: ["cheap", "gem"], note: "MiniMax-M2 agentic model — very cheap for its class." },
  { id: "baidu", name: "Baidu Qianfan (ERNIE)", type: "openai", baseUrl: "https://qianfan.baidubce.com/v2", keyUrl: "https://console.bce.baidu.com/iam", tags: ["cheap", "cn"], note: "ERNIE family via OpenAI-compatible v2 API." },
  { id: "baichuan", name: "Baichuan", type: "openai", baseUrl: "https://api.baichuan-ai.com/v1", keyUrl: "https://platform.baichuan-ai.com", tags: ["cheap", "cn"], note: "Strong CN models, free quota on signup." },
  { id: "stepfun", name: "StepFun", type: "openai", baseUrl: "https://api.stepfun.com/v1", keyUrl: "https://platform.stepfun.com", tags: ["cheap", "cn"], note: "Step models; verify current endpoint on their console." },
  { id: "yi", name: "01.AI (Yi)", type: "openai", baseUrl: "https://api.lingyiwanwu.com/v1", keyUrl: "https://platform.lingyiwanwu.com", tags: ["free", "cheap", "gem", "cn"], note: "Yi models with a free daily quota — hidden gem." },
  { id: "modelscope", name: "ModelScope (Aliyun)", type: "openai", baseUrl: "https://api-inference.modelscope.cn/v1", keyUrl: "https://modelscope.cn/my/myaccesstoken", tags: ["free", "gem", "cn"], note: "FREE inference on hundreds of open models with a ModelScope token." },
  { id: "gitee", name: "Gitee AI (serverless)", type: "openai", baseUrl: "https://ai.gitee.com/v1", keyUrl: "https://ai.gitee.com/serverless-api", tags: ["free", "gem", "cn"], note: "FREE serverless API for Qwen/DeepSeek/GLM etc. Rate-limited but real." },
  { id: "volcano", name: "Volcano Engine (Doubao)", type: "openai", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", keyUrl: "https://console.volcengine.com/ark", tags: ["cheap", "cn"], note: "ByteDance's Doubao models, dirt cheap at scale." },
  { id: "hunyuan", name: "Tencent Hunyuan", type: "openai", baseUrl: "https://api.hunyuan.cloud.tencent.com/v1", keyUrl: "https://console.cloud.tencent.com/hunyuan", tags: ["cheap", "cn"], note: "Tencent's models via OpenAI-compatible endpoint." },
  { id: "spark", name: "iFlytek Spark", type: "openai", baseUrl: "https://spark-api-open.xf-yun.com/v1", keyUrl: "https://console.xfyun.cn", tags: ["free", "cn", "gem"], note: "Spark models, free quota, OpenAI-compatible." },

  // ── Regional / niche gems ─────────────────────────────────────────────
  { id: "upstage", name: "Upstage", type: "openai", baseUrl: "https://api.upstage.ai/v1", keyUrl: "https://upstage.ai", tags: ["cheap", "gem"], note: "Korean; Solar models, document AI, low prices." },
  { id: "sarvam", name: "Sarvam AI", type: "openai", baseUrl: "https://api.sarvam.ai/v1", keyUrl: "https://dashboard.sarvam.ai", tags: ["free", "gem"], note: "Indian LLMs with a free tier; strong on Hindi/Indic." },
  { id: "scaleway", name: "Scaleway", type: "openai", baseUrl: "https://generative-ai.scaleway.com/v1", keyUrl: "https://console.scaleway.com/iam/api-keys", tags: ["eu", "cheap", "gem"], note: "EU (Paris) hosted open models, GDPR-clean." },
  { id: "ovh", name: "OVHcloud AI Endpoints", type: "openai", baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", keyUrl: "https://endpoints.ai.cloud.ovh.net", tags: ["eu", "cheap", "gem"], note: "EU-hosted open models at aggressive prices." },
  { id: "ai04", name: "AI04", type: "openai", baseUrl: "", keyUrl: "https://ai04.dev", tags: ["eu", "cheap", "gem"], note: "German open-model host with flat monthly plans. Copy the base URL from your account page." },
  { id: "reka", name: "Reka AI", type: "openai", baseUrl: "https://api.reka.ai/v1", keyUrl: "https://platform.reka.ai", tags: ["gem"], note: "Reka Core/Flash multimodal models." },
  { id: "alephalpha", name: "Aleph Alpha", type: "openai", baseUrl: "https://api.aleph-alpha.com/v1", keyUrl: "https://docs.aleph-alpha.com/docs/account/introduction", tags: ["eu", "enterprise"], note: "German sovereign AI. Key console on their site." },

  // ── Enterprise / hyperscaler platforms (bring your deployment) ────────
  { id: "azure", name: "Azure OpenAI", type: "openai", baseUrl: "https://{resource}.openai.azure.com/openai/v1", keyUrl: "https://portal.azure.com", tags: ["enterprise"], note: "Azure's v1 API is OpenAI-compatible. Replace {resource} and {deployment} in the URL with your own names." },
  { id: "vertex", name: "Google Vertex AI", type: "openai", baseUrl: "https://{location}-aiplatform.googleapis.com/v1beta1/projects/{project}/locations/{location}/endpoints/openapi", keyUrl: "https://console.cloud.google.com", tags: ["enterprise"], note: "Fill in {location} and {project}; use a Google OAuth access token as the key." },
  { id: "bedrock", name: "AWS Bedrock", type: "openai", baseUrl: "https://bedrock-runtime.{region}.amazonaws.com", keyUrl: "https://console.aws.amazon.com/bedrock", tags: ["enterprise"], note: "Needs AWS SigV4 signing — the easiest route is a LiteLLM proxy (above) with Trust5 pointed at the proxy." },
  { id: "watsonx", name: "IBM watsonx", type: "openai", baseUrl: "https://{region}.ml.cloud.ibm.com/ml/v1", keyUrl: "https://dataplatform.cloud.ibm.com", tags: ["enterprise"], note: "Put your region in the URL (for example us-south) and use your IBM Cloud API key." },
  { id: "oci", name: "Oracle OCI Generative AI", type: "openai", baseUrl: "https://inference.generativeai.us-ashburn-1.oci.oraclecloud.com/ocigeapis/openai/v1", keyUrl: "https://cloud.oracle.com", tags: ["enterprise", "gem"], note: "Underrated: OpenAI-compatible, generous free credits, cheap after." },
  { id: "databricks", name: "Databricks Model Serving", type: "openai", baseUrl: "https://{workspace}.cloud.databricks.com/serving-endpoints", keyUrl: "https://docs.databricks.com/en/generative-ai/serving-endpoints.html", tags: ["enterprise"], note: "OpenAI-compatible gateway on your own Databricks workspace; replace {workspace} with your workspace host." },
  { id: "opencode-zen", name: "OpenCode Zen", type: "openai", baseUrl: "https://opencode.ai/zen/v1", keyUrl: "https://opencode.ai/auth", tags: ["router", "cheap", "gem"], note: "Curated coding models from the OpenCode team, OpenAI-compatible." },
  { id: "gigachat", name: "Sber GigaChat", type: "openai", baseUrl: "https://gigachat.devices.sberbank.ru/api/v1", keyUrl: "https://developers.sber.ru/gigachat", tags: ["cheap", "gem", "ru"], note: "Russia's leading LLM, OpenAI-compatible; OAuth token via Sber ID. Hidden gem if you can read Russian." },
];

// Free-mode local router helpers and the Free-LLM catalogue snapshot merge in
// here. Exact base-URL duplicates are skipped so the same endpoint is not
// listed twice; existing catalog entries always win.
const LOCAL_FREE_HELPERS = [
  {
    id: "free-llm-router",
    name: "Free-LLM Router (local helper)",
    type: "openai",
    baseUrl: "http://localhost:4000/v1",
    keyUrl: "https://github.com/nejib1/Free-LLM",
    defaultModel: "auto",
    tags: ["local", "free", "router", "community"],
    note: "Bundled MIT router, started by Trust5's PC helper. Stacks your free provider keys behind one local OpenAI/Anthropic-compatible endpoint with automatic failover. The helper fills in the router key for you.",
  },
  {
    id: "freellmapi",
    name: "FreeLLMAPI (local helper)",
    type: "openai",
    baseUrl: "http://localhost:3001/v1",
    keyUrl: "https://github.com/tashfeenahmed/freellmapi/releases",
    defaultModel: "auto",
    tags: ["local", "free", "router", "community"],
    note: "Open-source local router that puts many free LLM providers behind one /v1 endpoint with failover and key budgets. Install from its releases page; paste its unified API key here.",
  },
];

function mergeCatalog() {
  const seenBase = new Set();
  const seenId = new Set();
  const out = [];
  const add = (p, allowBaseDup = false) => {
    if (!p || seenId.has(p.id)) return;
    const base = String(p.baseUrl || "").toLowerCase().replace(/\/+$/, "");
    if (base && !allowBaseDup && seenBase.has(base)) return;
    seenId.add(p.id);
    if (base) seenBase.add(base);
    out.push(p);
  };
  BASE_PROVIDER_CATALOG.forEach((p) => add(p));
  // Local router helpers keep their own preset even when a generic local
  // provider already uses the same localhost port (for example LiteLLM).
  LOCAL_FREE_HELPERS.forEach((p) => add(p, true));
  FREE_LLM_PROVIDERS.forEach((p) => add(p));
  return out;
}

export const PROVIDER_CATALOG = mergeCatalog();

// ── Search ────────────────────────────────────────────────────────────
// Type-to-search over name, id, tags and note. Case-insensitive, every
// whitespace-separated term must match somewhere (AND), so "cheap vision eu"
// narrows progressively like every other search box in the app.
export function searchCatalog(query) {
  const terms = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return PROVIDER_CATALOG;
  return PROVIDER_CATALOG.filter((p) => {
    const hay = [p.id, p.name, p.note, (p.tags || []).join(" "), p.baseUrl]
      .join(" ")
      .toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

export function catalogEntry(id) {
  return PROVIDER_CATALOG.find((p) => p.id === id) || null;
}

// Count shown in the UI headline — computed, so it never drifts from the list.
export function catalogCount() {
  return PROVIDER_CATALOG.length;
}
