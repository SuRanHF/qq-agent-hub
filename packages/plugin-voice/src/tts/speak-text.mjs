/**
 * Turn model output into text that reads aloud with correct 断句.
 *
 *  - half-width punctuation -> full-width (so the TTS pauses where Chinese expects)
 *  - drop spaces between CJK (a stray space makes the TTS insert a break)
 *  - collapse repeated/dangling punctuation
 *  - truncate at a sentence boundary, never mid-clause
 */
const ENDERS = "。！？…～!?.";
const SOFT = "，、；：,;:";

export function normalizeSpeech(text) {
  let s = String(text ?? "");
  s = s.replace(/\r/g, "\n");
  // markdown bullets / headings out of the way
  s = s.replace(/^\s*[-*+]\s+/gm, "").replace(/^#{1,6}\s*/gm, "");
  // half-width punctuation between CJK chars -> full-width
  s = s.replace(/([\u4e00-\u9fff]),/g, "$1，").replace(/([\u4e00-\u9fff])\./g, "$1。");
  s = s.replace(/([\u4e00-\u9fff])\?/g, "$1？").replace(/([\u4e00-\u9fff])!/g, "$1！");
  s = s.replace(/([\u4e00-\u9fff]);/g, "$1；").replace(/([\u4e00-\u9fff]):/g, "$1：");
  // no space between CJK (TTS treats it as a pause)
  s = s.replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, "$1$2");
  s = s.replace(/([\u4e00-\u9fff])\s+([，。！？；：、])/g, "$1$2");
  s = s.replace(/([，。！？；：、])\s+([\u4e00-\u9fff])/g, "$1$2");
  // newlines become sentence breaks
  s = s.replace(/\n+/g, "。").replace(/。{2,}/g, "。");
  // dangling punctuation runs
  s = s.replace(/[，、；：]{2,}/g, "，").replace(/[，、；：]+([。！？])/g, "$1");
  s = s.replace(/^[，。！？；：、]+/, "").trim();
  return s;
}

/** Cut at the last sentence end before `max`; fall back to a comma; then hard cut. */
export function clipAtSentence(text, max) {
  const chars = [...text];
  if (chars.length <= max) return text;
  const head = chars.slice(0, max);
  for (let i = head.length - 1; i >= Math.floor(max * 0.5); i--) {
    if (ENDERS.includes(head[i])) return head.slice(0, i + 1).join("");
  }
  for (let i = head.length - 1; i >= Math.floor(max * 0.5); i--) {
    if (SOFT.includes(head[i])) return head.slice(0, i).join("") + "。";
  }
  return head.join("") + "。";
}

/** Full pipeline used before sending text to a TTS engine. */
export function prepareSpeech(text, maxChars) {
  let s = normalizeSpeech(text);
  if (!s) return "";
  s = clipAtSentence(s, maxChars ?? 200);
  if (!s) return "";
  const last = s[[...s].length - 1];
  if (!ENDERS.includes(last) && !SOFT.includes(last)) s += "。";
  return s;
}
