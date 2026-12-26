// The Free Key Center data — every provider in the catalog with a real,
// permanent free tier, ranked by how useful the free quota is for an agent
// like Trust5. These are the providers that WANT you to use their API free:
// learning tiers, free community gateways, and keyless services.
//
// Each entry points at a PROVIDER_CATALOG id (so signup link, base URL and
// the Add button come from there) and adds:
//   freeWhat   what you actually get, free
//   rank       ordering: bigger = better free deal for tool-calling agents
//   noKey      true = works with NO key at all (just add the provider)

// Ranking an agent cares about: requests/day, tokens/day, and whether the
// free models can call tools (that's what Trust5 needs to act on pages).
export const FREE_PROVIDERS = [
  {
    id: "pollinations",
    rank: 200,
    freeWhat: "NO KEY AT ALL: add the provider and it just works — free community text models, OpenAI-compatible. Listed first because you can be chatting in ten seconds.",
    noKey: true,
  },
  {
    id: "google",
    rank: 100,
    freeWhat: "Gemini Flash + Gemma free: big daily request allowance, no card. Tool calling works. The best single free key for an agent.",
  },
  {
    id: "groq",
    rank: 96,
    freeWhat: "~1,000 requests/day free at insane speed. Llama / Qwen / DeepSeek distills; tool calling supported.",
  },
  {
    id: "cerebras",
    rank: 92,
    freeWhat: "~1M tokens/day free on the fastest inference anywhere. Llama + Qwen; tool calling works.",
  },
  {
    id: "github-models",
    rank: 88,
    freeWhat: "GPT-4o / Claude / Llama free with just a GitHub PAT. Daily request caps; great for learning.",
  },
  {
    id: "cloudflare",
    rank: 85,
    freeWhat: "10,000 neurons/day free — Llama, Gemma, Qwen. Needs your Cloudflare account id in the base URL.",
  },
  {
    id: "openrouter",
    rank: 82,
    freeWhat: "Every model tagged ':free' costs nothing — dozens of them. ~50 requests/day free (1,000/day after a one-time $10 top-up).",
  },
  {
    id: "qwen-cn",
    rank: 78,
    freeWhat: "Alibaba gives every new account free quota; Qwen-VL is one of the best free tool+vision models.",
  },
  {
    id: "mistral",
    rank: 74,
    freeWhat: "Free Experiment tier (~1B tokens/month). Data-training opt-out costs nothing either.",
  },
  {
    id: "sambanova",
    rank: 70,
    freeWhat: "Free tier + $5 signup credit; Llama 405B served fast.",
  },
  {
    id: "nvidia",
    rank: 66,
    freeWhat: "Free evaluation tier on NVIDIA's own cloud — DeepSeek, Llama, Nemotron.",
  },
  {
    id: "vercel-gateway",
    rank: 62,
    freeWhat: "$5 of free gateway credit every month across the major labs.",
  },
  {
    id: "modelscope",
    rank: 58,
    freeWhat: "Hundreds of open models, free inference with a ModelScope token.",
  },
  {
    id: "gitee",
    rank: 54,
    freeWhat: "Free serverless Qwen / DeepSeek / GLM endpoints, rate-limited but real.",
  },
  {
    id: "yi",
    rank: 50,
    freeWhat: "Yi models with a free daily quota.",
  },
  {
    id: "cohere",
    rank: 46,
    freeWhat: "Trial keys: ~1,000 API calls/month free.",
  },
  {
    id: "sarvam",
    rank: 42,
    freeWhat: "Free tier on Indian LLMs; strong multilingual.",
  },
  {
    id: "zukijourney",
    rank: 38,
    freeWhat: "Community-run free multi-model gateway (Discord signup).",
  },
  {
    id: "electronhub",
    rank: 36,
    freeWhat: "Community gateway with free starter credits across many models.",
  },
  {
    id: "chatanywhere",
    rank: 34,
    freeWhat: "Free GPT-class access daily via GitHub login.",
  },
  {
    id: "openjarvis",
    rank: 30,
    freeWhat: "Runs on your own PC (no key, no bill). Local agent server for the two-way voice loop.",
    noKey: true,
  },
];

// Sanity: every id must exist in the catalog, noKey implies the catalog
// entry needs no fixed-key signup (baseUrl still required).
export function freeProviderEntries(catalog) {
  const byId = new Map(catalog.map((p) => [p.id, p]));
  return FREE_PROVIDERS.map((f) => {
    const entry = byId.get(f.id);
    return entry ? { ...entry, freeWhat: f.freeWhat, rank: f.rank, noKey: !!f.noKey } : null;
  }).filter(Boolean).sort((a, b) => b.rank - a.rank);
}
