import { formatLinkCard } from "../shared/link-card.mjs";

/** Parse OneBot v11 rich message segments into a normalized structure. */
export function parseMessage(evt, selfId) {
  const raw = evt.message;
  const segments = Array.isArray(raw) ? raw : [{ type: "text", data: { text: String(raw ?? evt.raw_message ?? "") } }];
  let text = "";
  let mentioned = false;
  const extras = [];
  const mentions = [];
  const mentionNames = [];
  let replyId = null;
  const images = [];
  const records = [];

  for (const seg of segments) {
    if (seg?.type === "image") {
      const d = seg.data ?? {};
      const file = d.file || d.file_id || "";
      images.push({
        url: d.url || (/^https?:/i.test(file) ? file : ""),
        file, sub_type: d.sub_type ?? 0, summary: d.summary ?? "", emoji_id: d.emoji_id ?? "",
      });
    }
  }
  for (const seg of segments) {
    switch (seg?.type) {
      case "text": text += seg.data?.text ?? ""; break;
      case "at":
        if (seg.data?.qq != null) {
          const qq = String(seg.data.qq);
          mentions.push(qq);
          const nm = String(seg.data?.name || seg.data?.text || "").replace(/^@/, "").trim();
          if (nm && nm !== qq) mentionNames.push({ qq, name: nm });
        }
        if (selfId && String(seg.data?.qq) === String(selfId)) mentioned = true;
        break;
      case "image": extras.push("[图片]"); break;
      case "face": extras.push("[表情]"); break;
      case "record":
        extras.push("[语音]");
        records.push({ file: String(seg.data?.file ?? ""), url: String(seg.data?.url ?? ""), duration: Number(seg.data?.duration ?? seg.data?.length ?? 0) || 0 });
        break;
      case "video": extras.push("[视频]"); break;
      case "file": extras.push("[文件]"); break;
      case "reply": if (seg.data?.id != null) replyId = seg.data.id; break;
      case "json":
      case "xml": {
        const link = formatLinkCard(seg);
        if (link === "[卡片]") extras.push(link);
        else text += ` ${link} `;
        break;
      }
      default: break;
    }
  }
  return { text: text.trim(), mentioned, extras: extras.join(" "), mentions, mentionNames, replyId, images, records };
}

/** Ignore trigger check (blocks `#sl` adapter commands and banner echoes by default). */
export function matchesIgnoreTrigger(evt, parsed, triggers) {
  const list = [...new Set([...(Array.isArray(triggers) ? triggers : []), "#sl"].map((s) => String(s ?? "").trim().toLowerCase()).filter(Boolean))];
  const stripLead = (raw) => String(raw ?? "").replace(/\[CQ:[^\]]+\]/gi, " ").replace(/^\s*(?:@[^\s]+\s+)*/u, "").trim().toLowerCase();
  const cands = [stripLead(parsed?.text), stripLead(evt?.raw_message)].filter(Boolean);
  if (cands.some((c) => list.some((p) => c.startsWith(p)))) return true;
  const body = String(parsed?.text ?? "").trim();
  return /^SnowLuma\b/i.test(body) || (/^#sl\b/i.test(body.split(/\r?\n/)[0] || "") && /内存|运行时间|OneBot/i.test(body));
}

/** Speech-to-text transcription helper; gracefully returns [] if no ASR plugin is registered. */
export async function transcribeRecords({ evt, parsed, asr, transport, log }) {
  if (!asr || !parsed?.records?.length) return [];
  const out = [];
  for (let i = 0; i < parsed.records.length; i++) {
    const rec = parsed.records[i];
    const key = `m-${evt.message_id ?? Date.now()}-${i}`;
    try {
      const res = await asr.transcribe({ api: transport, file: rec.file, url: rec.url, key, duration: rec.duration });
      if (res?.text) out.push(res.text.trim());
    } catch (err) { log?.warn?.("asr transcribe error", String(err?.message ?? err).slice(0, 100)); }
  }
  return out;
}

/** Prepare incoming images: native high-res pass-through for owner turns, concise caption for restricted turns. */
export async function prepareIncomingMedia({ parsed, evt, perm, visionInbox, captioner, transport, onSteal, log }) {
  if (!parsed?.images?.length) return { nativeImages: [], descriptions: [], hasSticker: false };
  const raw = await visionInbox.prepareImages(parsed.images, transport, onSteal, { from: evt?.user_id, groupId: evt?.group_id });
  if (perm?.elevated && raw.files.length) {
    return { nativeImages: raw.files, descriptions: [], hasSticker: raw.hasSticker };
  }
  if (captioner) {
    try {
      const summary = await captioner.describe(parsed.images, "", { from: evt?.user_id ?? "", groupId: evt?.group_id ?? "" });
      return { nativeImages: [], descriptions: summary ? [summary] : [], hasSticker: raw.hasSticker };
    } catch (err) { log?.warn?.("captioner error", String(err?.message ?? err).slice(0, 100)); }
  }
  return { nativeImages: [], descriptions: [], hasSticker: raw.hasSticker };
}
