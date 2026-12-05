import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const cache = new Map();

function block(text, key) {
  const re = new RegExp("^\\s*" + key + ":\\s*[|>]\\s*$", "m");
  const m = text.match(re);
  if (!m) return "";
  const start = m.index + m[0].length;
  const lines = text.slice(start).split("\n");
  const out = [];
  let indent = -1;
  for (const line of lines) {
    if (line.trim() === "") { out.push(""); continue; }
    const lead = line.match(/^ */)[0].length;
    if (indent === -1) indent = lead;
    if (lead < indent) break;
    out.push(line.slice(indent));
  }
  return out.join("\n").trimEnd();
}

/** Read legacy DSH profile persona blocks (`personaPrefix` / `personaSuffix`) if present. */
export function readPersona(profile) {
  const name = String(profile ?? "").trim();
  if (!name) return "";
  if (cache.has(name)) return cache.get(name);
  const file = join(homedir(), ".dsh", "profiles", name, "cordis.patch.yml");
  let out = "";
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8");
    const pre = block(text, "personaPrefix");
    const suf = block(text, "personaSuffix");
    out = [pre, suf].filter(Boolean).join("\n\n");
  }
  cache.set(name, out);
  return out;
}

/** Read a bot's Markdown persona file (with optional DSH profile fallback). */
export function readBotPersona(botConfig = {}) {
  const file = botConfig.persona?.file || botConfig.engine?.personaFile || botConfig.dsh?.personaFile;
  if (file) {
    const baseDir = botConfig.paths?.homeDir || botConfig.engine?.cwd || process.cwd();
    const abs = isAbsolute(String(file)) ? String(file) : resolve(baseDir, String(file));
    if (existsSync(abs)) {
      try {
        return readFileSync(abs, "utf8").replace(/^\uFEFF/, "").trim();
      } catch {}
    }
  }
  const prof = botConfig.engine?.profile || botConfig.dsh?.profile;
  return prof ? readPersona(prof) : "";
}
