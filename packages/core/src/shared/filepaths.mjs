import { existsSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";

const BS = String.fromCharCode(92);
const EXT = new Set([".mp3", ".wav", ".flac", ".m4a", ".ogg", ".opus", ".aac", ".zip", ".7z", ".rar", ".tar", ".gz", ".pdf", ".txt", ".md", ".json", ".log", ".csv", ".srt", ".ass", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".docx", ".xlsx", ".pptx", ".py", ".js", ".mjs", ".html"]);

function hasExt(p) { return EXT.has(extname(String(p || "")).toLowerCase()); }
function sepOk(ch) { return ch === "/" || ch === BS; }
function isDrive(p) { const s = String(p || ""); return /^[A-Za-z]:$/.test(s.slice(0, 2)) && sepOk(s[2]); }
function toNative(p) { return process.platform === "win32" ? String(p || "").split("/").join(BS) : String(p || "").split(BS).join("/"); }
function toPosix(p) { return String(p || "").split(BS).join("/"); }

function driveIndex(s) {
  for (let i = 0; i + 2 < s.length; i++) {
    if (/[A-Za-z]/.test(s[i]) && s[i + 1] === ":" && sepOk(s[i + 2])) return i;
  }
  return -1;
}

function tidy(token) {
  let s = String(token || "").trim();
  if (!s) return "";
  const link = s.match(/\]\((.+)\)$/);
  if (link) s = link[1];
  s = s.replace(/^[[(<{]+/, "").replace(/[)\]}>]+$/, "");
  s = s.replace(/^["\x27`]+/, "").replace(/["\x27`]+$/, "");
  s = s.replace(/^file:/i, "");
  while (s.startsWith("//") || (process.platform === "win32" && s.startsWith("/"))) s = s.slice(1);
  const i = driveIndex(s);
  if (i > 0) s = s.slice(i);
  s = s.replace(/[，。！？、；：）】》”』…]+$/, "");
  s = s.replace(/["\x27<>|?*`]+$/, "");
  return s.trim();
}

export function findFilePaths(text, cwd) {
  const src = String(text || "");
  const base = cwd || process.cwd();
  const found = [];
  const seen = new Set();
  const consider = (raw) => {
    let p = tidy(raw);
    if (!p) return;
    if (!hasExt(p)) {
      const cut = p.split(/[，。！？、；：]/)[0];
      if (cut && cut !== p && hasExt(cut)) p = cut;
    }
    if (!hasExt(p)) return;
    const tries = [];
    if (isDrive(p) || isAbsolute(p)) tries.push(toNative(p));
    else tries.push(toNative(join(base, p)), toNative(join(base, "data", p)));
    for (const t of tries) {
      if (seen.has(t)) continue;
      seen.add(t);
      if (existsSync(t)) { found.push(t); return; }
    }
  };

  const marker = /\[(?:file|文件|附件)\s*[:：]\s*([^\]\n]+)\]/gi;
  for (const m of src.matchAll(marker)) consider(m[1]);
  for (const token of src.split(/\s+/)) consider(token);

  for (let i = 0; i < src.length; i++) {
    if (driveIndex(src.slice(i)) !== 0) continue;
    const rest = src.slice(i, src.indexOf("\n", i) === -1 ? undefined : src.indexOf("\n", i));
    consider(rest);
    consider(rest.split(/["\x27<>|?*`]/)[0]);
    consider(rest.split(/\s+/)[0]);
  }
  return found;
}

export function stripFileMentions(text, paths) {
  let out = String(text || "");
  for (const p of paths || []) {
    const posix = toPosix(p);
    for (const form of [p, posix, "file:///" + posix]) { if (form) out = out.split(form).join(""); }
  }
  return out.replace(/\[\s*\]/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
