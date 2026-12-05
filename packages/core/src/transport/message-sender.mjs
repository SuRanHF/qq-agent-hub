import { toSegments } from "../shared/expressive.mjs";

const EMOJI_REACTION_MAP = {
  赞: "128077", 强: "128077", 笑哭: "128514", 破防: "128557",
  吃瓜: "127817", 比心: "10084", 爱了: "10084", 问号: "129300",
  疑惑: "129300", 捂脸: "129318", 无语: "128566", 观察: "128064",
};

export function splitChunks(text, size) {
  const s = String(text ?? "");
  if (!s) return [];
  if (!size || s.length <= size) return [s];
  const out = [];
  for (let i = 0; i < s.length; i += size) out.push(s.slice(i, i + size));
  return out;
}

/** Outbound safety filter: strip any `#sl` adapter command lines to avoid triggering protocol adapters. */
export function sanitizeOutgoingText(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:@[^\s]+\s+)*#sl(?=$|\s|[:：])/i.test(line))
    .join("\n")
    .trim();
}

/** Unified OneBot outbound gateway supporting text, expressive faces/mentions, voice, image, file, emoji likes, and pokes. */
export class MessageSender {
  constructor({ config, transport, store, shield, floor, bus, groupHistory = null, log }) {
    this.cfg = config;
    this.transport = transport;
    this.store = store;
    this.shield = shield;
    this.floor = floor;
    this.bus = bus;
    this.groupHistory = groupHistory;
    this.log = log;
    this.sentIds = new Map();
  }

  get selfId() { return this.transport.selfId; }
  keyOf(target, kind) { return kind === "group" ? `g:${target.group_id}` : `p:${target.user_id}`; }

  rememberSent(key, messageId) {
    const list = this.sentIds.get(key) ?? [];
    list.push(messageId);
    if (list.length > 20) list.splice(0, list.length - 20);
    this.sentIds.set(key, list);
  }

  takeRecentSent(key, count = 1) {
    const list = this.sentIds.get(key) ?? [];
    const n = Math.max(1, Math.min(20, Number(count) || 1));
    const taken = list.splice(-n, n).reverse();
    this.sentIds.set(key, list);
    return taken;
  }

  sourceBlocked(target, kind, opts = {}) {
    if (opts?.__ignoreShield || !this.shield) return false;
    const gid = kind === "group" ? String(target.group_id ?? "") : null;
    const uin = opts.sourceUin ?? (kind === "private" ? String(target.user_id ?? "") : null);
    return uin ? Boolean(this.shield.checkSender(uin, gid)?.blocked) : false;
  }

  resolveAtName(gid, name) {
    const n = String(name ?? "").trim();
    if (!n) return null;
    const nl = n.toLowerCase();
    const me = String(this.selfId ?? "");
    const m = this.floor?.members?.().find((x) => x.name === n || (x.aliases ?? []).includes(n));
    if (m && m.uin !== me) return m.uin;
    const list = this.floor?._syncRecent ? this.floor._syncRecent(gid) : (this.floor?.recent?.get(String(gid)) ?? []);
    const rev = [...list].reverse();
    const hit = rev.find((e) => e.uin !== me && [e.nick, e.card, e.rawNick, e.name].some((v) => v && String(v).trim() === n))
      ?? rev.find((e) => e.uin !== me && [e.nick, e.card, e.rawNick, e.name].some((v) => v && String(v).trim().toLowerCase() === nl));
    return hit?.uin ?? null;
  }

  async sendMessage(target, kind, message, opts = {}) {
    if (this.sourceBlocked(target, kind, opts)) return { status: "failed", retcode: -1, shielded: true };
    const cleanMsg = Array.isArray(message)
      ? message.map((s) => (s?.type === "text" ? { ...s, data: { ...s.data, text: sanitizeOutgoingText(s.data?.text) } } : s)).filter((s) => s?.type !== "text" || s.data?.text)
      : message;
    if (Array.isArray(cleanMsg) && !cleanMsg.length) return { status: "ok", retcode: 0, suppressed: "ignore_trigger" };
    const action = kind === "group" ? "send_group_msg" : "send_private_msg";
    if (kind === "group" && opts?.__floorCommit && !opts.__floorCommit.done) await opts.__floorCommit.commit();
    const res = await this.transport.sendAction(action, { ...target, message: cleanMsg });
    if (res?.status === "failed" || (res?.retcode ?? 0) !== 0) {
      this.log.warn("send failed", JSON.stringify(res).slice(0, 200));
      return res;
    }
    const id = res?.data?.message_id;
    const key = this.keyOf(target, kind);
    if (id != null) this.rememberSent(key, id);
    const saidText = opts?.__saidText ?? opts?.__floorCommit?.said;
    if (kind === "group" && id != null && opts?.__chatReply && this.selfId && saidText) {
      this.floor?.remember?.(target.group_id, { id, uin: String(this.selfId), nick: this.cfg?.displayName || "", to: [], text: saidText });
      this.groupHistory?.record?.({ gid: target.group_id, msgId: id, uin: this.selfId, name: this.cfg?.displayName || "", text: saidText, isBot: true });
    }
    if (opts?.__muteConsume && !opts.__muteFallback) { this.store?.consumeMuteInbox(key, opts.__muteConsume); opts.__muteConsume = null; }
    if (opts?.__slangSettle && !opts.__muteFallback) { const s = opts.__slangSettle; opts.__slangSettle = null; await this.bus?.emit("slang.settled", { text: s.text, target, kind }); }
    if (kind === "group" && id != null && this.selfId) this.floor?.noteSender?.(target.group_id, id, this.selfId);
    return res;
  }

  async sendText(target, kind, text, opts = {}) {
    if (!text) return;
    let last;
    for (const chunk of splitChunks(text, this.cfg.behavior.chunkSize)) {
      last = await this.sendMessage(target, kind, [{ type: "text", data: { text: chunk } }], opts);
    }
    return last;
  }

  async sendExpressive(target, kind, text, opts = {}) {
    if (!text) return;
    const gate = opts.gate ?? { face: true, at: true };
    let first = true;
    for (const chunk of splitChunks(text, this.cfg.behavior.chunkSize)) {
      let segs = toSegments(chunk, { allowFace: gate.face, inlineSmall: true, resolveAt: kind === "group" && gate.at ? (n) => this.resolveAtName(target.group_id, n) : null });
      if (first && opts.quoteOk && opts.replyToId != null && !opts.__quoted) {
        segs = [{ type: "reply", data: { id: String(opts.replyToId) } }, ...segs];
        opts.__quoted = true;
      }
      first = false;
      if (segs.some((s) => s.type !== "reply")) await this.sendMessage(target, kind, segs, { ...opts, __saidText: text });
    }
  }

  async sendMarksText(target, kind, body, opts = {}) {
    if (kind !== "group") return;
    const segs = [];
    for (const m of String(body ?? "").matchAll(/@([^\s@，,。！!？?：:、]{1,16})/g)) {
      const uin = this.resolveAtName(target.group_id, m[1]);
      if (uin) segs.push({ type: "at", data: { qq: String(uin) } }, { type: "text", data: { text: " " } });
    }
    if (!segs.length) return;
    if (opts.quoteOk && opts.replyToId != null && !opts.__quoted) {
      segs.unshift({ type: "reply", data: { id: String(opts.replyToId) } });
      opts.__quoted = true;
    }
    await this.sendMessage(target, kind, segs, { __chatReply: Boolean(opts.__chatReply), senderUin: opts.senderUin });
  }

  async sendVoice(target, kind, file, opts = {}) {
    const uri = file.startsWith("file://") ? file : "file:///" + file.replace(/\\/g, "/").replace(/^\//, "");
    return this.sendMessage(target, kind, [{ type: "record", data: { file: uri } }], opts);
  }

  async sendBigFace(target, kind, faceId, opts = {}) {
    const id = String(faceId ?? "").trim();
    if (!id) return { status: "failed", retcode: -1 };
    let segs = [{ type: "face", data: { id, large: true } }];
    if (opts.quoteOk && opts.replyToId != null && !opts.__quoted) {
      segs = [{ type: "reply", data: { id: String(opts.replyToId) } }, ...segs];
      opts.__quoted = true;
    }
    return this.sendMessage(target, kind, segs, opts);
  }

  async sendImageBuffer(target, kind, buf, opts = {}) {
    if (!buf || !buf.length) return { status: "failed", retcode: -1 };
    const b64 = `base64://${Buffer.from(buf).toString("base64")}`;
    const res = await this.sendMessage(target, kind, [{ type: "image", data: { file: b64 } }], opts);
    if ((res?.status === "failed" || (res?.retcode ?? 0) !== 0) && !res?.shielded && !opts.silentError) {
      await this.sendText(target, kind, "图没发出去，刚才网络抖了一下", opts);
    }
    return res;
  }

  async sendImage(target, kind, file, opts = {}) {
    const uri = "file:///" + file.replace(/\\/g, "/").replace(/^\//, "");
    const res = await this.sendMessage(target, kind, [{ type: "image", data: { file: uri } }], opts);
    if ((res?.status === "failed" || (res?.retcode ?? 0) !== 0) && !res?.shielded && !opts.silentError) await this.sendText(target, kind, `图没发出去：${file}`, opts);
    return res;
  }

  async sendFile(target, kind, file, opts = {}) {
    if (this.sourceBlocked(target, kind, opts)) return { status: "failed", retcode: -1, shielded: true };
    const uri = "file:///" + file.replace(/\\/g, "/").replace(/^\//, "");
    const name = file.split(/[\\/]/).pop();
    const action = kind === "group" ? "upload_group_file" : "upload_private_file";
    const params = kind === "group" ? { group_id: target.group_id, file: uri, name } : { user_id: target.user_id, file: uri, name };
    const res = await this.transport.sendAction(action, params);
    if ((res?.status === "failed" || (res?.retcode ?? 0) !== 0) && !res?.shielded) await this.sendText(target, kind, `文件没发出去：${file}`, opts);
    return res;
  }

  /** OneBot extension: react to a message with emoji (`set_msg_emoji_like`). */
  async sendEmojiReaction(messageId, emojiTagOrId) {
    if (messageId == null) return;
    const raw = String(emojiTagOrId ?? "赞").trim();
    const id = /^\d+$/.test(raw) ? raw : (EMOJI_REACTION_MAP[raw] ?? "128077");
    await this.transport.sendAction("set_msg_emoji_like", { message_id: Number(messageId), emoji_id: id, set: true }).catch(() => {});
  }

  /** OneBot extension: send nudge / poke (`send_poke`). */
  async sendPoke(target, kind, userId) {
    if (!userId) return;
    const params = kind === "group" ? { group_id: Number(target.group_id), user_id: Number(userId) } : { user_id: Number(userId) };
    await this.transport.sendAction("send_poke", params).catch(() => {});
  }
}
