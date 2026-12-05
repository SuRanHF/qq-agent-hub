import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchImage, mediaType } from "../shared/image-caption.mjs";

const MAX_VISION_BYTES = 4 * 1024 * 1024;

/**
 * Shared high-resolution incoming image cache (deduplicated by SHA-1 across all bots in the hub).
 */
export class VisionInbox {
  constructor({ hubDataDir, log }) {
    this.dir = join(hubDataDir, "vision-inbox");
    mkdirSync(this.dir, { recursive: true });
    this.log = log;
    this.inflight = new Map();
  }

  async resolveImageUrl(transport, img) {
    if (img?.url) return img.url;
    const file = img?.file;
    if (!file || /^https?:/i.test(file)) return file ?? "";
    try {
      const res = await transport.sendAction("get_image", { file });
      return res?.data?.url ?? res?.data?.file ?? "";
    } catch { return ""; }
  }

  async prepareImages(images = [], transport, onSteal, meta = {}) {
    if (!images?.length) return { files: [], hasSticker: false };
    const hasSticker = images.some((im) => Number(im.sub_type) === 1 || Boolean(im.emoji_id));
    const files = [];
    for (const img of images.slice(0, 3)) {
      try {
        const key = String(img.file || img.url || "");
        let work = this.inflight.get(key);
        if (!work) {
          work = (async () => {
            const url = await this.resolveImageUrl(transport, img);
            if (!url) return null;
            const buf = await fetchImage(url, { timeoutMs: 12_000 });
            if (!buf || buf.length > MAX_VISION_BYTES) return null;
            const mime = mediaType(buf) || "image/png";
            const ext = mime.split("/")[1].replace("jpeg", "jpg");
            const sha = createHash("sha1").update(buf).digest("hex").slice(0, 16);
            const path = join(this.dir, `img-${sha}.${ext}`);
            if (!existsSync(path)) writeFileSync(path, buf);
            return { path, mediaType: mime, data: buf.toString("base64"), buffer: buf, img };
          })();
          if (key) this.inflight.set(key, work);
          work.finally(() => { if (key) this.inflight.delete(key); });
        }
        const got = await work;
        if (got) {
          files.push({ path: got.path, mediaType: got.mediaType, data: got.data });
          if (typeof onSteal === "function" && hasSticker) {
            onSteal(got.buffer, { img: got.img, caption: img.summary || "", ...meta }).catch(() => {});
          }
        }
      } catch (err) {
        this.log?.warn?.("vision-inbox fetch failed", String(err?.message ?? err).slice(0, 100));
      }
    }
    return { files, hasSticker };
  }
}
