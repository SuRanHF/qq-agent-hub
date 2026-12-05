/** Human-style QQ message bubble splitter and punctuation softener. */
const PROTECT_RE = /\[[^\]\n]{1,40}\]|@[^\s@，,。！!？?：:、]{1,16}|(?<!\d)\d+(?:[.:]\d+)+(?!\d)|\.{3,}|…{1,2}/g;
const STIFF_PUNCT_RE = /\s*[，,；;、：。！!]+\s*/g;

function protectTokens(text) {
  const tokens = [];
  const masked = String(text ?? "").replace(PROTECT_RE, (match) => {
    const idx = tokens.length;
    tokens.push(match);
    return `\uE000${idx}\uE001`;
  });
  return { masked, tokens };
}

function restoreTokens(text, tokens) {
  return String(text ?? "").replace(/\uE000(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] ?? "");
}

function visibleLength(maskedText) {
  return [...String(maskedText ?? "").replace(/\uE000\d+\uE001/g, "").replace(/\s+/g, "")].length;
}

export function shouldHumanizeChat(text, { turnMode = "casual", inGomoku = false } = {}) {
  const s = String(text ?? "").trim();
  if (!s) return false;
  if (/```|`[^`\n]+`/.test(s)) return false;
  if (/https?:\/\/\S+/i.test(s)) return false;
  if (/[A-Za-z]:\\|\/[\w.-]+\/[\w.-]+/.test(s)) return false;
  if (/\[(?:file\s*:|唱歌|哼歌)/i.test(s)) return false;
  if (/^\s*[\[{]"/.test(s)) return false;
  const listLines = s.match(/(?:^|\r?\n)\s*(?:\d+[.、)]|[-*•])\s+/g) ?? [];
  if (listLines.length >= 2) return false;
  const { masked } = protectTokens(s);
  if (turnMode === "deep" && visibleLength(masked) > 65) return false;
  if (s.length > 260 && s.split(/\r?\n/).length >= 4) return false;
  void inGomoku;
  return true;
}

export function humanizeBubbleText(text, { botId = "" } = {}) {
  const raw = String(text ?? "").trim();
  if (!raw) return "";
  void botId;
  const { masked, tokens } = protectTokens(raw);
  let out = masked
    .replace(/[，,；;、：。！!]+(?=[？?])/g, "")
    .replace(/(?<=[？?])[！!。，,；;、：]+/g, "")
    .replace(/^[ \t]*[，,；;、：。！!]+[ \t]*/g, "")
    .replace(STIFF_PUNCT_RE, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  out = restoreTokens(out, tokens).replace(/[ \t]{2,}/g, " ").trim();
  return out || raw;
}

function splitMaskedByRegex(maskedLine, splitRe) {
  const rawParts = maskedLine.split(splitRe).map((p) => p.trim()).filter(Boolean);
  if (rawParts.length <= 1) return [maskedLine];
  const merged = [];
  for (const part of rawParts) {
    const cleanLen = visibleLength(part);
    if (merged.length > 0 && cleanLen > 0 && cleanLen < 3 && !/[？?~～]|\uE000\d+\uE001/.test(part)) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged;
}

function splitMaskedBySpaces(maskedSeg, budget = 3) {
  const words = maskedSeg.split(/[ \t]+/).map((w) => w.trim()).filter(Boolean);
  if (words.length <= 1 || budget <= 1) return [maskedSeg];
  const groups = [];
  for (const w of words) {
    if (!groups.length) { groups.push(w); continue; }
    const prev = groups[groups.length - 1];
    const prevLen = visibleLength(prev), curLen = visibleLength(w);
    const hasOnlyToken = curLen === 0 || prevLen === 0;
    if (hasOnlyToken || prevLen < 4 || curLen < 4 || (prevLen + curLen <= 11 && groups.length >= budget)) {
      groups[groups.length - 1] = `${prev} ${w}`;
    } else {
      groups.push(w);
    }
  }
  return groups.length > 1 ? groups : [maskedSeg];
}

export function splitHumanBubbles(text, { max = 4, turnMode = "casual", botId = "", inGomoku = false } = {}) {
  const raw = String(text ?? "").trim();
  if (!raw) return [];
  const cap = Math.max(1, Number(max) || 4);

  if (!shouldHumanizeChat(raw, { turnMode, inGomoku })) {
    const deepCap = Math.min(cap, 3);
    const parts = raw.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
    return parts.length <= deepCap ? parts : [...parts.slice(0, deepCap - 1), parts.slice(deepCap - 1).join("\n")];
  }

  const lines = raw.split(/\r?\n+/).map((s) => s.trim()).filter(Boolean);
  const expanded = [];
  for (const line of lines) {
    const { masked, tokens } = protectTokens(line);
    if (visibleLength(masked) <= 16 || expanded.length >= cap - 1) {
      expanded.push(restoreTokens(masked, tokens));
      continue;
    }
    const firstPass = splitMaskedByRegex(masked, /(?<=[。！？!?；;])\s*/);
    for (const seg of firstPass) {
      if (visibleLength(seg) > 15 && expanded.length < cap - 1) {
        const sub = /[，,]/.test(seg)
          ? splitMaskedByRegex(seg, /(?<=[，,])\s*/)
          : (visibleLength(seg) > 17 ? splitMaskedBySpaces(seg, cap - expanded.length) : [seg]);
        for (const p of sub) expanded.push(restoreTokens(p, tokens));
      } else {
        expanded.push(restoreTokens(seg, tokens));
      }
    }
  }

  const cleaned = expanded.map((item) => humanizeBubbleText(item, { botId })).filter(Boolean);
  if (cleaned.length <= cap) return cleaned;
  return [...cleaned.slice(0, cap - 1), cleaned.slice(cap - 1).join(" ")];
}
