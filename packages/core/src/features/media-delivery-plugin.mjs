import { findFilePaths, stripFileMentions } from "../shared/filepaths.mjs";
import { takeBigFaces, takeDeferMark, takeStickers, resolveSuperFace } from "../shared/expressive.mjs";
import { splitHumanBubbles } from "../shared/human-chat-format.mjs";
import { takeMoodMark } from "../shared/mood.mjs";
import { stripVoiceTags } from "../shared/voice-tags.mjs";
import { prepareIncomingMedia, transcribeRecords } from "../transport/message-parser.mjs";

/**
 * Handles incoming voice/image preparation and outgoing multimodal delivery
 * (text chunking, big faces, plugin sticker picking, plugin TTS, file attachments).
 */
export async function prepareIncomingTurnMedia({ bot, evt, parsed, perm }) {
  const asr = bot.pluginManager?.getServiceProvider?.(bot.id, "asr") ?? null;
  const voiceTranscripts = parsed?.records?.length
    ? await transcribeRecords({ evt, parsed, asr, transport: bot.transport, log: bot.log })
    : [];

  const onSteal = (buf, meta) => bot.pluginManager?.stealSticker?.(bot, buf, meta);
  const media = parsed?.images?.length
    ? await prepareIncomingMedia({
        parsed,
        evt,
        perm,
        visionInbox: bot.visionInbox,
        captioner: bot.captioner,
        transport: bot.transport,
        onSteal,
        log: bot.log,
      })
    : { nativeImages: [], descriptions: [], hasSticker: false };

  return {
    voiceTranscripts,
    nativeImages: media.nativeImages,
    imageDescs: media.descriptions,
    hasSticker: media.hasSticker,
  };
}

export async function deliverModelReply({
  bot,
  ctx,
  rawReply,
  turnMode = "chat",
  inActivity = false,
} = {}) {
  const { target, kind, key, perm, evt, quoteOk, replyToId } = ctx;
  let text = String(rawReply ?? "").trim();
  if (!text) return false;

  if (bot.pluginManager) {
    text = await bot.pluginManager.runAfterReply(bot.id, ctx, text);
  }

  if (!text.trim() || /^\s*\[PASS\]\s*$/i.test(text)) {
    return false;
  }

  // Extract inline directives
  const { text: afterDefer, deferSec } = takeDeferMark(text);
  void deferSec;
  const moodOut = takeMoodMark(afterDefer);
  text = moodOut.text;
  if (moodOut.delta && bot.mood) {
    bot.mood.bump(key, moodOut.delta, "对话变化");
  }

  const stickerOut = takeStickers(text);
  text = stickerOut.text;
  const bigFaceOut = takeBigFaces(text);
  text = bigFaceOut.text;

  // Send big faces (super QQ emojis)
  for (const name of bigFaceOut.bigFaces.slice(0, 2)) {
    const fid = resolveSuperFace(name);
    if (fid !== null) {
      await bot.sender.sendBigFace(target, kind, fid, { quoteOk, replyToId });
    }
  }

  // Send plugin-resolved stickers
  const picker = bot.pluginManager?.getServiceProvider?.(bot.id, "stickerPicker") ?? null;
  if (picker && stickerOut.tags.length) {
    const moodRec = bot.mood?.read?.(key);
    const moodInfo = moodRec ? { ...moodRec, label: bot.mood?.label?.(moodRec.value) } : null;
    for (const tag of stickerOut.tags.slice(0, 2)) {
      try {
        const picked = await picker.pick({ tag, botId: bot.id, mood: moodInfo });
        if (picked?.file) await bot.sender.sendImage(target, kind, picked.file, {});
      } catch {}
    }
  }

  // Handle local files mentioned in reply (owner full tier only)
  if (perm?.tier === "owner_full" && bot.config.engine?.cwd) {
    const files = findFilePaths(text, bot.config.engine.cwd);
    if (files.length) {
      text = stripFileMentions(text, files);
      for (const f of files.slice(0, 3)) {
        if (/\.(?:png|jpe?g|gif|webp)$/i.test(f)) await bot.sender.sendImage(target, kind, f, {});
        else await bot.sender.sendFile(target, kind, f, {});
      }
    }
  }

  // TTS voice delivery (via plugin-voice if enabled)
  const tts = bot.pluginManager?.getServiceProvider?.(bot.id, "tts") ?? null;
  const cleanSpeakText = stripVoiceTags(text).trim();
  const entry = bot.store?.syncModes?.(key) ?? {};
  const voiceMode = bot.store?.voiceMode?.(entry, bot.config.voice?.mode) ?? "off";
  if (tts && cleanSpeakText && (voiceMode === "on" || (voiceMode === "auto" && cleanSpeakText.length <= (bot.config.voice?.autoMaxChars ?? 120) && Math.random() < (bot.config.voice?.autoRatio ?? 0.35)))) {
    try {
      const dialect = bot.store?.dialectFor?.(entry) ?? "zh";
      const wav = await tts.synthesize(text, { dialect, voiceCfg: bot.config.voice, botId: bot.id });
      if (wav?.file) {
        await bot.sender.sendVoice(target, kind, wav.file, { quoteOk, replyToId });
        if (voiceMode === "on") {
          await bot.pluginManager?.notifyReplyDelivered?.(bot.id, ctx, cleanSpeakText);
          return true;
        }
      }
    } catch (err) {
      bot.log?.warn?.("tts delivery failed:", String(err?.message ?? err).slice(0, 120));
    }
  }

  if (cleanSpeakText) {
    const bubbles = splitHumanBubbles(cleanSpeakText, {
      turnMode,
      botId: bot.id,
      inGomoku: inActivity,
    });
    const bubbleDelayMs = Math.max(0, Number(bot.config?.behavior?.bubbleDelayMs) || 0);
    for (let i = 0; i < bubbles.length; i++) {
      if (i > 0 && bubbleDelayMs > 0) await new Promise((r) => setTimeout(r, bubbleDelayMs));
      await bot.sender.sendExpressive(target, kind, bubbles[i], {
        quoteOk: i === 0 && quoteOk,
        replyToId: i === 0 ? replyToId : undefined,
        __chatReply: true,
        resolveAt: (name) => bot.sender.resolveAtName(evt?.group_id, name),
      });
    }
    await bot.pluginManager?.notifyReplyDelivered?.(bot.id, ctx, cleanSpeakText);
  }

  if (kind === "group") {
    bot.groupDirector?.noteBotReply?.({ bot, gid: evt?.group_id });
  }
  bot.digest?.append?.(key, "assistant", cleanSpeakText || "[多媒体回复]");
  return true;
}
