const SEARCH_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function extractBaiduUrls(text, includeObj = false) {
  const re = includeObj
    ? /"(?:middleURL|thumbURL|hoverURL|objURL)"\s*:\s*"([^"]+)"/g
    : /"(?:thumbURL|middleURL|hoverURL)"\s*:\s*"([^"]+)"/g;
  const urls = [];
  for (const m of text.matchAll(re)) {
    let u = m[1].split(String.fromCharCode(92)).join("");
    if (!u) continue;
    if (u.startsWith("//")) u = "https:" + u;
    else if (!u.startsWith("http")) u = "https://image.baidu.com" + u;
    if (!urls.includes(u)) urls.push(u);
  }
  return urls;
}

/** Search Baidu Images with browser headers; fall back to Bing CN if blocked or empty. */
export async function searchWebImages(query, count = 12, { includeObj = false, timeoutMs = 10_000 } = {}) {
  const q = String(query ?? "").trim();
  if (!q) return [];
  const word = encodeURIComponent(q);
  const rn = Math.max(count * 3, 12);
  let lastErr = null;
  try {
    const url = `https://image.baidu.com/search/acjson?tn=resultjson_com&ipn=rj&ct=201326592&fp=result&queryWord=${word}&cl=2&lm=-1&ie=utf-8&oe=utf-8&word=${word}&pn=0&rn=${rn}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "user-agent": SEARCH_UA,
        "accept": "application/json, text/javascript, */*; q=0.01",
        "accept-language": "zh-CN,zh;q=0.9",
        "referer": `https://image.baidu.com/search/index?tn=baiduimage&word=${word}`,
      },
    });
    if (!res.ok) throw new Error("搜图接口 " + res.status);
    const text = await res.text();
    const urls = extractBaiduUrls(text, includeObj);
    if (urls.length) return urls.slice(0, count).map((u) => ({ url: u, title: q, referer: "https://image.baidu.com/" }));
    if (/Forbid spider access|antiFlag/i.test(text)) lastErr = new Error("百度搜图反爬拦截");
  } catch (err) {
    lastErr = err;
  }

  try {
    const bingUrl = `https://cn.bing.com/images/async?q=${word}&first=1&count=${rn}&mmasync=1`;
    const res = await fetch(bingUrl, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": SEARCH_UA, "accept-language": "zh-CN,zh;q=0.9" },
    });
    if (!res.ok) throw new Error("Bing 搜图接口 " + res.status);
    const html = await res.text();
    const urls = [];
    for (const m of html.matchAll(/murl&quot;:&quot;(https?:[^&"]+)/g)) {
      const u = m[1].replace(/&amp;/g, "&");
      if (!urls.includes(u)) urls.push(u);
    }
    if (urls.length) return urls.slice(0, count).map((u) => ({ url: u, title: q }));
  } catch (err) {
    if (!lastErr) lastErr = err;
  }
  if (lastErr) throw lastErr;
  return [];
}
