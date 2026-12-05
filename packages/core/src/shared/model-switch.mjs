const EFFORT = {
  "极高": "ultra", ultra: "ultra",
  "超高": "xhigh", xhigh: "xhigh",
  "最高": "max", "拉满": "max", "顶格": "max", max: "max",
  "低": "low", low: "low",
  "中": "medium", medium: "medium",
  "高": "high", high: "high",
};

const TIER_WORDS = {
  "极高档": "ultra",
  "超高档": "xhigh", "顶配": "xhigh",
  "高档": "high", "高配": "high",
  "中档": "medium", "标准档": "medium",
  "低档": "low", "省流档": "low",
};

const TIER_DEFAULTS = {
  gemini: { low: ["hydrogen", "gemini-4-hydrogen"], medium: ["carbon", "gemini-4-carbon"], high: ["carbon", "gemini-4-carbon"], xhigh: ["hydrogen", "gemini-4-hydrogen"], max: ["hydrogen", "gemini-4-hydrogen"] },
  claude: { low: ["haiku", "claude-haiku-4-5"], medium: ["sonnet", "claude-sonnet-5-5"], high: ["opus", "claude-opus-5-5"], xhigh: ["opus", "claude-opus-5-5"], max: ["opus", "claude-opus-5-5"] },
  codex:  { low: ["mini", "gpt-5-mini"], medium: ["gpt", "gpt-5"], high: ["luna", "gpt-6-luna"], xhigh: ["6.2-astra", "gpt-6.2-astra"], ultra: ["6.2-astra", "gpt-6.2-astra"], max: ["6.2-astra", "gpt-6.2-astra"] },
  openai: { low: ["gpt-4o-mini", "gpt-4o-mini"], medium: ["gpt-4o", "gpt-4o"], high: ["gpt-4o", "gpt-4o"], xhigh: ["o3-mini", "o3-mini"], max: ["o3-mini", "o3-mini"] },
};

const GEMINI = [
  ["carbon", "gemini-4-carbon"], ["carbon4", "gemini-4-carbon"],
  ["hydrogen", "gemini-4-hydrogen"], ["neon", "gemini-4-neon"],
  ["argon", "gemini-4-carbon"], ["flash", "gemini-4-hydrogen"],
];

const CODEX = [
  ["6.2-astra", "gpt-6.2-astra"], ["6.2astra", "gpt-6.2-astra"],
  ["6.2-astar", "gpt-6.2-astra"], ["6.2astar", "gpt-6.2-astra"],
  ["6-astra", "gpt-6-astra"],     ["6astra", "gpt-6-astra"],
  ["astra", "gpt-6.2-astra"],     ["astar", "gpt-6.2-astra"],
  ["6.2-sol", "gpt-6.2-sol"],     ["6.2sol", "gpt-6.2-sol"],
  ["6.1-sol", "gpt-6.1-sol"],     ["6.1sol", "gpt-6.1-sol"],
  ["6-sol", "gpt-6-sol"],         ["6sol", "gpt-6-sol"],
  ["5.6-sol", "gpt-5.6-sol"],     ["5.6sol", "gpt-5.6-sol"],
  ["sol", "gpt-6.2-sol"],
  ["6.1-terra", "gpt-6.1-terra"], ["6.1terra", "gpt-6.1-terra"],
  ["5.6-terra", "gpt-5.6-terra"], ["5.6terra", "gpt-5.6-terra"],
  ["terra", "gpt-6.1-terra"],
  ["6-luna", "gpt-6-luna"],       ["6luna", "gpt-6-luna"],
  ["5.6-luna", "gpt-5.6-luna"],   ["5.6luna", "gpt-5.6-luna"],
  ["luna", "gpt-6-luna"],
  ["reserve", "gpt-reserve"], ["gpt5", "gpt-5"], ["mini", "gpt-5-mini"], ["gpt", "gpt-5"],
];

const CLAUDE = [
  ["sonnet", "claude-sonnet-5-5"], ["opus", "claude-opus-5-5"], ["haiku", "claude-haiku-4-5"],
];

const OPENAI = [
  ["gpt-4o-mini", "gpt-4o-mini"], ["4o-mini", "gpt-4o-mini"],
  ["gpt-4o", "gpt-4o"], ["4o", "gpt-4o"],
  ["deepseek-reasoner", "deepseek-reasoner"], ["deepseek-chat", "deepseek-chat"],
  ["o3-mini", "o3-mini"], ["o1", "o1"],
];

function norm(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/(\d(?:\.\d+)?)\s+(astra|astar|sol|terra|luna)/gi, "$1-$2")
    .replace(/\s+/g, " ")
    .trim();
}

function engineKind(engine) {
  const eng = String(engine ?? "").toLowerCase();
  if (eng === "gui" || eng === "dsh") return "gui";
  if (eng === "claude") return "claude";
  if (eng.startsWith("codex")) return "codex";
  if (eng === "gemini" || eng === "agy") return "gemini";
  if (eng.startsWith("openai")) return "openai";
  return null;
}

export function resolveModel(text, { engine = "openai-api" } = {}) {
  const s = norm(text).replace(/gemini\s*4/g, "").replace(/模型|model|gemini/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;

  const ek = engineKind(engine);
  if (!ek || ek === "gui") return null;

  let tierEffort = null;
  for (const tk of Object.keys(TIER_WORDS).sort((a, b) => b.length - a.length)) {
    if (s.includes(tk)) { tierEffort = TIER_WORDS[tk]; break; }
  }

  let effort = tierEffort;
  if (!effort) {
    const effortKeys = Object.keys(EFFORT).sort((a, b) => b.length - a.length);
    for (const k of effortKeys) {
      if (s.includes(k)) { effort = EFFORT[k]; break; }
    }
  }

  const table = ek === "claude" ? CLAUDE : ek === "codex" ? CODEX : ek === "gemini" ? GEMINI : OPENAI;
  for (const [alias, base] of table) {
    if (s.includes(alias)) {
      const model = base;
      const nice = alias.replace(/astar/g, "astra").replace(/(\d)(?=[a-z])/i, "$1-");
      const label = nice.charAt(0).toUpperCase() + nice.slice(1) + (effort ? " (" + effort + ")" : "");
      return { model, effort, label };
    }
  }

  if (tierEffort) {
    const pick = TIER_DEFAULTS[ek]?.[tierEffort] ?? TIER_DEFAULTS[ek]?.high;
    if (pick) {
      const [alias, base] = pick;
      const label = alias.charAt(0).toUpperCase() + alias.slice(1) + ` (${tierEffort})`;
      return { model: base, effort: tierEffort, label };
    }
  }
  return null;
}

export function listModelsForEngine(engine) {
  const ek = engineKind(engine);
  if (ek === "gemini") return "可切（Gemini）：neon / carbon / hydrogen + 档位(低/中/高/超高)，也可直接说「高档/中档/低档」。";
  if (ek === "claude") return "可切（Claude）：haiku / sonnet / opus + 档位(低/中/高/超高)，也可直接说「高档/中档/低档」。";
  if (ek === "codex") return "可切（Codex）：6.2-astra / 6.2-sol / 6.1-terra / 6-luna / 5.6-sol / reserve + 档位(低/中/高/超高/最高)，也可直接说「高档/中档/低档」。";
  if (ek === "openai") return "可切（OpenAI-API）：gpt-4o-mini / gpt-4o / deepseek-chat / deepseek-reasoner / o3-mini，或直接传模型名（/model <模型id>）。";
  return "当前引擎暂不支持按任务临时切模型（常驻模型生效）。";
}

const RESET_RE = /(恢复默认(?:模型)?(?!难度|等级|档位|模式)|切回默认(?!难度|等级|档位|模式)|用回默认(?!难度|等级|档位|模式)|默认模型)/;
const STATUS_RE = /(现在用的?什么模型|当前模型|模型状态|用什么模型)/;
const LIST_RE = /(能切哪些模型|有哪些模型|模型列表|可选模型|支持哪些模型|能用什么模型)/;
const GATE_RE = /模型|model|carbon|hydrogen|argon|neon|flash|sonnet|opus|haiku|astra|astar|sol|terra|luna|reserve|gpt5|gpt|mini|4o|deepseek|o3|ultra|高档|中档|低档|超高档|极高档|顶配|高配|标准档|省流档/i;
const VERB_RE = /(?:(?:这句|这一句|这条|这次|本轮|只用一次)\s*(?:先)?\s*(?:切换到|切换成|切换为|切换|切成|切到|换成|换到|改用|用)|(?:切换到|切换成|切换为|切换|切成|切到|换成|换到|改用|接下来用|用))\s*/i;
const HEAD_SPEC_RE = /^((?:(?:gpt[-\s]*|gemini\s*4\s*|claude[-\s]*)?(?:\d+(?:\.\d+)?[-\s]*)?(?:carbon4?|hydrogen|argon|neon|flash|sonnet|opus|haiku|astra|astar|sol|terra|luna|reserve|gpt5|4o-mini|4o|mini|gpt|deepseek-chat|deepseek-reasoner|o3-mini)(?:\s*(?:极高|超高|最高|拉满|顶格|ultra|low|medium|high|xhigh|max|低|中|高))?)|(?:极高档|超高档|顶配|高档|高配|中档|标准档|低档|省流档))(?:\s*(?:模型|model))?(?:\s*(?:跑|来|做|干|聊)?\s*(\d+)\s*(?:轮|次)|\s*(\d+)\s*(?:分钟|小时))?/i;

export function parseModelCommand(raw, { engine = "openai-api" } = {}) {
  const s = String(raw ?? "").trim();
  if (!s || s.length > 140) return null;
  if (!GATE_RE.test(s) && !RESET_RE.test(s) && !STATUS_RE.test(s) && !LIST_RE.test(s)) return null;

  if (LIST_RE.test(s)) return { action: "list" };
  if (STATUS_RE.test(s)) return { action: "status" };
  if (RESET_RE.test(s)) return { action: "reset" };

  const vm = s.match(VERB_RE);
  if (!vm) return null;
  const eng = String(engine ?? "").toLowerCase();
  if (eng === "gui" || eng === "dsh") return { action: "unsupported", engine: eng };

  const afterVerb = s.slice((vm.index ?? 0) + vm[0].length);
  const hm = afterVerb.match(HEAD_SPEC_RE);
  let spec = "";
  let tail = "";
  if (hm) {
    spec = hm[0].trim();
    tail = afterVerb.slice(hm[0].length);
  } else {
    const cm = afterVerb.match(/^([^，,。；;]{1,30})/);
    if (!cm) return null;
    spec = cm[1].trim();
    tail = afterVerb.slice(cm[0].length);
  }

  const resolved = resolveModel(spec, { engine });
  if (!resolved) return null;

  const before = s.slice(0, vm.index ?? 0)
    .replace(/^(?:请|麻烦|帮我|替我|给我|你|先)+/g, "")
    .replace(/(?:这句|这一句|这条|这次|本轮|只用一次)\s*(?:先)?$/, "")
    .replace(/[，,。；;\s]+$/g, "")
    .trim();
  const after = tail.replace(/^[，,。；;\s]+/, "").trim();
  const rest = [before, after].filter((p) => p && !/^(?:把模型|模型)$/i.test(p)).join(" ").trim();
  let minutes = null;
  let turns = null;
  const mm = spec.match(/(\d+)\s*(分钟|小时)/) || s.slice(0, (vm.index ?? 0) + vm[0].length + spec.length + 12).match(/(\d+)\s*(分钟|小时)/);
  if (mm) minutes = Number(mm[1]) * (mm[2] === "小时" ? 60 : 1);
  const mt = spec.match(/(\d+)\s*(轮|次)/) || s.slice(0, (vm.index ?? 0) + vm[0].length + spec.length + 12).match(/(\d+)\s*(轮|次)/);
  if (mt) turns = Number(mt[1]);

  const oneShot = /(?:这句|这一句|这条|这次|本轮|只用一次)/.test(s) || turns === 1;
  if (oneShot && !turns) turns = 1;

  return { action: "set", ...resolved, minutes, turns, oneShot, rest };
}

export const OVERRIDE_DEFAULTS = { minutes: 120, turns: 40 };
