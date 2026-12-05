import { decodeHtmlEntities, parsePublicHttpUrl } from "./url-reader.mjs";

const MAX_CARD_TEXT = 64 * 1024;

function shareUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//iu.test(value.trim())) return null;
  return parsePublicHttpUrl(value.trim())?.href ?? null;
}

function fromJson(value) {
  if (typeof value === "string") {
    if (value.length > MAX_CARD_TEXT) return null;
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { meta } = value;
  const url = [meta?.news?.jumpUrl, meta?.detail_1?.qqdocurl, meta?.detail?.url, meta?.web?.url,
    value.jumpUrl, value.qqdocurl, value.url].map(shareUrl).find(Boolean);
  if (!url) return null;
  const title = [meta?.news?.title, meta?.detail_1?.desc, meta?.news?.desc, value.prompt]
    .find((part) => typeof part === "string" && part.trim());
  const description = typeof meta?.news?.desc === "string" ? meta.news.desc : "";
  return { url, title, description };
}

function fromXml(value) {
  if (typeof value !== "string" || value.length > MAX_CARD_TEXT || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(value)) return null;
  const xml = value.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const attribute = /(?:\s|^)url\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
  const text = xml.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? "";
  const title = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]*>/g, "");
  const attrUrls = [...xml.matchAll(attribute)].map((m) => m[1] ?? m[2]);
  const itemUrl = xml.match(/<item\b[^>]*>\s*(https?:\/\/[^\s<>]+)\s*<\/item\s*>/i)?.[1];
  const nodeUrl = xml.match(/<url\b[^>]*>\s*(https?:\/\/[^\s<>]+)\s*<\/url\s*>/i)?.[1];
  const urlInTitle = title.match(/https?:\/\/[^\s<>]+/i)?.[0];
  const url = [...attrUrls, itemUrl, nodeUrl, urlInTitle].filter(Boolean)
    .map((part) => shareUrl(part.replace(/&amp;/g, "&"))).find(Boolean);
  if (!url) return null;
  const description = xml.match(/<(?:summary|description)\b[^>]*>([\s\S]*?)<\/(?:summary|description)\s*>/i)?.[1] ?? "";
  return { url, title: title.replace(urlInTitle ?? "", ""), description: description.replace(/<[^>]*>/g, "") };
}

function cleanTitle(value) {
  return [...decodeHtmlEntities(value).replace(/[\s\p{Cc}\p{Cf}\[\]]+/gu, " ").trim()].slice(0, 120).join("");
}

export function parseLinkCard(segment) {
  const parsed = segment?.type === "json" ? fromJson(segment.data?.data)
    : segment?.type === "xml" ? fromXml(segment.data?.data) : null;
  if (!parsed) return null;
  return { url: parsed.url, title: cleanTitle(parsed.title), description: cleanTitle(parsed.description) };
}

export function formatLinkCard(segment) {
  const card = parseLinkCard(segment);
  if (!card) return "[卡片]";
  return `[分享链接: ${[card.title || card.description, card.url].filter(Boolean).join(" ")}]`;
}
