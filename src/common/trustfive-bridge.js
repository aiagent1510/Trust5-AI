// TrustFive.co.uk bridge — UK trades cost guide, job-brief builder, site
// detection and quote handoff. Pure module (no chrome.* APIs), so every rule
// runs in Node tests and in the extension.
//
// Prices are broad INDICATIVE UK guide ranges for planning only. They are not
// quotes. Real prices vary by region, access, materials, age of the property
// and how much work is needed. The user must confirm with a local tradesperson
// on trustfive.co.uk.

export const TRUSTFIVE_BASE_URL = "https://trustfive.co.uk";

export const DISCLAIMER =
  "Indicative UK guide prices only, not a quote. Get a verified quote from a local professional on trustfive.co.uk.";

const REGION_NOTE =
  "Indicative UK guide price only, not a quote. Varies by region, access, materials and property age.";

function trade(id, name, unit, low, high, notes, questions, keywords = []) {
  return { id, name, unit, low, high, notes: `${REGION_NOTE} ${notes}`.trim(), questions, keywords };
}

const RAW_TRADES = [
  trade(
    "plumbing",
    "Plumbing",
    "per hour",
    45,
    70,
    "Emergency call-outs and out-of-hours work usually cost more. Parts are extra.",
    ["What is leaking or blocked?", "Is it urgent or can it wait?", "Where is the property and what floor?", "Do you have photos of the problem?"],
    ["leak", "leaking", "tap", "pipe", "toilet", "sink", "drain", "radiator valve", "plumber", "plumbing", "stopcock", "overflow", "shower leak"],
  ),
  trade(
    "electrical",
    "Electrical",
    "per hour",
    45,
    75,
    "Rewires, fuse-board changes and certification are quoted per job and cost much more.",
    ["What is the fault or job?", "Is the power off or is anything unsafe?", "How old is the wiring?", "Do you need a certificate or test?"],
    ["fuse", "socket", "rewire", "wiring", "electrician", "electrical", "light fitting", "consumer unit", "fuse board", "breaker", "dimmer", "plug"],
  ),
  trade(
    "roofing",
    "Roofing",
    "per m²",
    60,
    140,
    "Scaffolding, tiles and felt are often extra. A full new roof costs far more than a repair.",
    ["Is it a repair or a full roof?", "Where is the leak or damage?", "Is scaffolding needed?", "What type of roof covering is it?"],
    ["roof", "roofing", "tile", "slate", "gutter", "guttering", "fascia", "soffit", "chimney", "leak in roof", "flat roof", "roofer"],
  ),
  trade(
    "plastering",
    "Plastering",
    "per m²",
    25,
    55,
    "Skimming, dry-lining and patch repairs have different rates. Ceilings may cost more.",
    ["Is it a skim, patch or full room?", "How many rooms or walls?", "Are there cracks or damp patches?", "Is the room empty?"],
    ["plaster", "plastering", "skim", "render", "rendering", "ceiling repair", "wall repair", "dry lining", "plasterboard"],
  ),
  trade(
    "painting-decorating",
    "Painting & Decorating",
    "per m²",
    12,
    25,
    "Preparation, primer and wallpaper removal are extra. Paint is often charged separately.",
    ["Inside or outside?", "How many rooms or walls?", "Is preparation or filling needed?", "Is paint included?"],
    ["paint", "painting", "decorate", "decorating", "wallpaper", "painter", "gloss", "emulsion", "varnish"],
  ),
  trade(
    "tiling",
    "Tiling",
    "per m²",
    35,
    75,
    "Tiles, adhesive and grout are extra. Removing old tiles and mosaics cost more.",
    ["Wall or floor tiling?", "What area in square metres?", "Are old tiles being removed?", "Do you have the tiles already?"],
    ["tile", "tiling", "tiler", "grout", "grouting", "bathroom tiles", "kitchen tiles", "mosaic"],
  ),
  trade(
    "carpentry-joinery",
    "Carpentry & Joinery",
    "per hour",
    40,
    65,
    "Bespoke doors, staircases and fitted furniture are quoted per job and cost more.",
    ["What needs making or fitting?", "Is it a repair or new item?", "What are the approximate sizes?", "Do you have drawings or photos?"],
    ["carpenter", "carpentry", "joinery", "joiner", "door hanging", "skirting", "staircase", "shelf", "wardrobe", "timber"],
  ),
  trade(
    "flooring",
    "Flooring",
    "per m²",
    20,
    45,
    "Laminate, vinyl, engineered wood and solid wood have different rates. Sub-floor prep is extra.",
    ["What flooring type?", "How many square metres?", "Is old flooring being lifted?", "Is the sub-floor level?"],
    ["floor", "flooring", "laminate", "vinyl", "lino", "engineered wood", "floorboards", "underlay", "carpet fit"],
  ),
  trade(
    "kitchen-fitting",
    "Kitchen Fitting",
    "per job",
    3000,
    12000,
    "Labour to fit a kitchen only. Units, worktops, appliances and plastering are usually separate.",
    ["What size and style of kitchen?", "Are units already bought?", "Is plumbing and electrics included?", "Is a wall being removed?"],
    ["kitchen", "kitchen fit", "kitchen fitting", "worktop", "units", "cupboard", "cabinets"],
  ),
  trade(
    "bathroom-fitting",
    "Bathroom Fitting",
    "per job",
    3500,
    10000,
    "Labour to fit a bathroom only. Suites, tiles, shower screens and underfloor heating are usually separate.",
    ["Is it a full refit or a swap?", "Are you keeping the same layout?", "Are tiles included?", "Is it a wet room or shower?"],
    ["bathroom", "bath", "shower", "wet room", "en-suite", "ensuite", "bathroom fit", "bathroom fitting", "toilet install"],
  ),
  trade(
    "landscaping-gardening",
    "Landscaping & Gardening",
    "per hour",
    25,
    45,
    "Design, turf, plants and waste removal are usually extra. Tree work needs a qualified arborist.",
    ["What garden work do you need?", "How big is the area?", "Is waste removal needed?", "Do you want planting or hard landscaping?"],
    ["garden", "gardening", "landscaping", "landscape", "lawn", "turf", "tree", "hedge", "patio", "garden clearance", "gardener"],
  ),
  trade(
    "fencing",
    "Fencing",
    "per linear metre",
    40,
    90,
    "Panel type, post setting and old fence removal affect the price. Gates cost extra.",
    ["How many metres of fence?", "What height and type of fence?", "Is the old fence being removed?", "What is the ground like?"],
    ["fence", "fencing", "fence panel", "feather edge", "gate", "fence post", "trellis"],
  ),
  trade(
    "decking",
    "Decking",
    "per m²",
    55,
    120,
    "Composite decking costs more than timber. Ground prep, steps and balustrades are extra.",
    ["What size is the deck?", "Timber or composite?", "Is the ground level?", "Are steps or railings needed?"],
    ["deck", "decking", "decking boards", "composite deck", "balustrade", "veranda"],
  ),
  trade(
    "driveways-paving",
    "Driveways & Paving",
    "per m²",
    45,
    110,
    "Resin, block paving, tarmac and flags have different rates. Drainage and skip hire are extra.",
    ["What surface do you want?", "How many square metres?", "Is the old drive being removed?", "Is drainage needed?"],
    ["driveway", "drive", "paving", "paving stones", "block paving", "resin", "tarmac", "patio paving", "flagstones", "kerb"],
  ),
  trade(
    "bricklaying",
    "Bricklaying",
    "per m²",
    80,
    160,
    "Bricks, blocks, mortar and scaffolding are usually extra. Small jobs often have a minimum charge.",
    ["What wall or structure?", "How long and high is it?", "Is it a repair or new build?", "Is access good for materials?"],
    ["brick", "bricklaying", "bricklayer", "wall", "blockwork", "garden wall", "pointing", "masonry"],
  ),
  trade(
    "groundwork",
    "Groundwork",
    "per job",
    500,
    5000,
    "Excavation, foundations, drainage and concrete vary widely. Surveys and skips are extra.",
    ["What groundwork is needed?", "How big is the site?", "Is machine access available?", "Are drains or foundations involved?"],
    ["groundwork", "excavation", "digger", "foundation", "foundations", "drainage", "soakaway", "concrete base", "levelling"],
  ),
  trade(
    "heating-gas",
    "Heating & Gas",
    "per hour",
    50,
    85,
    "Boiler installs, power flushes and Gas Safe certification are quoted per job and cost much more.",
    ["Is it a boiler, radiator or heating fault?", "Is the boiler making noise or losing pressure?", "When was it last serviced?", "Do you have a Gas Safe engineer in mind?"],
    ["boiler", "radiator", "heating", "gas", "gas safe", "thermostat", "central heating", "combi", "power flush", "hot water", "cylinder"],
  ),
  trade(
    "windows-glazing",
    "Windows & Glazing",
    "per window",
    350,
    900,
    "Frame material, size, glazing type and lintels affect the price. Doors and conservatories cost more.",
    ["How many windows?", "What size and frame type?", "Double or triple glazing?", "Is old window removal included?"],
    ["window", "windows", "glazing", "double glazing", "triple glazing", "glass", "glazier", "door glass", "conservatory", "bifold", "bi-fold"],
  ),
  trade(
    "damp-proofing",
    "Damp Proofing",
    "per job",
    1500,
    6000,
    "Rising damp, penetrating damp and condensation need different repairs. A survey is usually charged.",
    ["Where is the damp?", "Is it rising damp, a leak or condensation?", "How large is the affected area?", "Has a damp survey been done?"],
    ["damp", "damp proofing", "damp proof", "rising damp", "penetrating damp", "condensation", "mould", "mold", "timber treatment", "wet rot", "dry rot"],
  ),
  trade(
    "handyman-odd-jobs",
    "Handyman & Odd Jobs",
    "per hour",
    25,
    50,
    "Small repairs, flat-pack assembly and odd jobs. Materials are extra; some tasks need a specialist.",
    ["What jobs need doing?", "How many hours do you think it will take?", "Do you have the materials?", "Are any jobs urgent or unsafe?"],
    ["handyman", "odd job", "odd jobs", "flat pack", "flat-pack", "assembly", "small repair", "fix", "mount", "shelf fitting", "general repairs"],
  ),
];

// Strip internal keywords from the public trade list.
export const UK_TRADES = RAW_TRADES.map(({ keywords, ...rest }) => rest);

const KEYWORDS_BY_ID = new Map(RAW_TRADES.map((t) => [t.id, t.keywords]));
const TRADES_BY_ID = new Map(UK_TRADES.map((t) => [t.id, t]));

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function phraseScore(haystack, phrase, weight) {
  const p = String(phrase || "").trim().toLowerCase();
  if (!p) return 0;
  const re = new RegExp(`(^|[^a-z0-9])${escapeRe(p)}([^a-z0-9]|$)`, "i");
  return re.test(haystack) ? weight : 0;
}

/** Find a trade by its exact id (or a name/synonym text). */
export function findTrade(idOrText) {
  const s = String(idOrText == null ? "" : idOrText).trim();
  if (!s) return null;
  const byId = TRADES_BY_ID.get(s.toLowerCase());
  if (byId) return byId;
  return detectTrade(s);
}

/**
 * Work out which UK trade a free-text request is about. Scores keyword
 * matches across all trades; returns null when nothing is a clear match.
 */
export function detectTrade(text) {
  const s = String(text == null ? "" : text).toLowerCase().replace(/\s+/g, " ").trim();
  if (!s) return null;
  let best = null;
  let bestScore = 0;
  for (const t of RAW_TRADES) {
    let score = 0;
    // Exact trade name and id are strong signals.
    score += phraseScore(s, t.name, 6);
    if (phraseScore(s, t.id, 6)) score += 6;
    for (const kw of KEYWORDS_BY_ID.get(t.id) || []) {
      // Multi-word phrases are stronger than single words.
      score += phraseScore(s, kw, kw.includes(" ") ? 4 : 2);
    }
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  if (!best || bestScore < 2) return null;
  return TRADES_BY_ID.get(best.id);
}

function roundPounds(n) {
  return Math.round(Number(n) || 0);
}

/**
 * Indicative cost for a quantity of one trade. Never a quote.
 * Returns { ok:false, error } on bad input, else the range and a short text.
 */
export function estimateTradeCost(tradeId, quantity = 1, { regionMultiplier = 1 } = {}) {
  const t = findTrade(tradeId);
  if (!t) return { ok: false, error: "Unknown trade. Pick one of the 20 UK trades in the guide." };
  const qty = Number(quantity);
  if (!Number.isFinite(qty) || qty <= 0) return { ok: false, error: "Quantity must be a number above zero." };
  let mult = Number(regionMultiplier);
  if (!Number.isFinite(mult) || mult <= 0) mult = 1;
  mult = Math.max(0.5, Math.min(2, mult));
  const low = roundPounds(t.low * qty * mult);
  const high = roundPounds(t.high * qty * mult);
  const qtyText = Number.isInteger(qty) ? String(qty) : String(Math.round(qty * 100) / 100);
  return {
    ok: true,
    trade: t,
    quantity: qty,
    low,
    high,
    unit: t.unit,
    text: `${t.name}: ${qtyText} x ${t.unit} -> £${low}–£${high} (indicative guide price, not a quote)`,
    disclaimer: DISCLAIMER,
  };
}

function oneLine(value, max = 500) {
  const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
}

/**
 * Build a clear job brief a homeowner can paste or send to a tradesperson.
 * Accepts { tradeId, description, postcode, access, timing, budget, photos }.
 */
export function buildJobBrief(input = {}) {
  const src = input && typeof input === "object" ? input : {};
  const description = oneLine(src.description, 2000);
  if (!description) return { ok: false, error: "Add a short description of the job first." };

  let t = src.tradeId ? TRADES_BY_ID.get(String(src.tradeId).trim().toLowerCase()) || null : null;
  if (!t) t = detectTrade(`${src.tradeId || ""} ${description}`);

  const postcode = oneLine(src.postcode, 16).toUpperCase();
  const access = oneLine(src.access, 300);
  const timing = oneLine(src.timing, 200);
  const budget = oneLine(src.budget, 100);
  const photos = Array.isArray(src.photos) ? src.photos.map((p) => oneLine(p, 300)).filter(Boolean).slice(0, 12) : [];

  const questions = t ? [...t.questions] : ["What exactly needs doing?", "Where is the property?", "When do you need it done?", "What is your budget?"];
  const missing = [];
  if (!t) missing.push("trade");
  if (!postcode) missing.push("postcode");
  if (!access) missing.push("access");
  if (!timing) missing.push("timing");
  if (!budget) missing.push("budget");

  const tradeName = t ? t.name : "General home improvement";
  const title = `${tradeName} job brief${postcode ? ` — ${postcode}` : ""}`;
  const brief = {
    tradeId: t ? t.id : "",
    tradeName,
    title,
    description,
    postcode,
    access,
    timing,
    budget,
    photos,
    questions,
    missing,
    disclaimer: DISCLAIMER,
  };

  const lines = [
    `# ${title}`,
    "",
    `**Trade:** ${tradeName}`,
    `**Postcode:** ${postcode || "Not given"}`,
    `**Access:** ${access || "Not given"}`,
    `**Timing:** ${timing || "Not given"}`,
    `**Budget:** ${budget || "Not given"}`,
    "",
    "## What needs doing",
    description,
    "",
    "## Questions to confirm before a quote",
    ...questions.map((q) => `- ${q}`),
  ];
  if (photos.length) {
    lines.push("", "## Photos", ...photos.map((p) => `- ${p}`));
  }
  lines.push("", "---", DISCLAIMER);
  brief.markdown = lines.join("\n");

  return { ok: true, brief };
}

/** True only for https?://trustfive.co.uk and its subdomains. */
export function isTrustFiveUrl(url) {
  try {
    const u = new URL(String(url || "").trim());
    if (!/^https?:$/.test(u.protocol)) return false;
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    return host === "trustfive.co.uk" || host.endsWith(".trustfive.co.uk");
  } catch {
    return false;
  }
}

/**
 * Link that opens trustfive.co.uk with the brief fields filled in. Never
 * throws; returns "" when there is no usable brief.
 */
export function quoteHandoffUrl(brief, baseUrl = TRUSTFIVE_BASE_URL) {
  try {
    const b = brief && brief.brief ? brief.brief : brief;
    if (!b || typeof b !== "object") return "";
    const base = String(baseUrl || TRUSTFIVE_BASE_URL).trim() || TRUSTFIVE_BASE_URL;
    let target;
    try {
      target = new URL("/get-quotes", base).toString();
    } catch {
      target = `${TRUSTFIVE_BASE_URL}/get-quotes`;
    }
    const url = new URL(target);
    const summary = oneLine(b.description || b.markdown || "", 280);
    if (b.tradeId) url.searchParams.set("trade", String(b.tradeId));
    if (b.postcode) url.searchParams.set("postcode", String(b.postcode));
    if (summary) url.searchParams.set("summary", summary);
    url.searchParams.set("source", "trust5-extension");
    return url.toString();
  } catch {
    return "";
  }
}

// Built-in specialist role. Read-only tools only: it gives indicative guide
// ranges, asks brief questions and hands off to trustfive.co.uk. It never
// books, pays or claims a price is a firm quote.
export const TRUSTFIVE_SPECIALIST = {
  id: "trustfive-uk",
  name: "TrustFive UK Advisor",
  description: "Helps with UK home and trade jobs: indicative cost ranges, job briefs and a handoff to trustfive.co.uk. Read-only.",
  allowedTools: ["web_search", "read_page", "get_page_text", "memory_search", "finish"],
  maxSteps: 8,
  systemPrompt:
    "You are the TrustFive UK Advisor for UK home and trade jobs. Detect the trade and give a short INDICATIVE cost range only, never a firm quote. Say clearly that prices vary by region, access, materials and property age. Ask for postcode, access, timing, budget and photos when they are missing. Build a clear job brief. Then tell the user to get a verified quote from a local professional at https://trustfive.co.uk/get-quotes. Use read-only tools only: never book, pay, send messages or change a page. If the task is not a UK home or trade job, say so briefly and finish.",
};
