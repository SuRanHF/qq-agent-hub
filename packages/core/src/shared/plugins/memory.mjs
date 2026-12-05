import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Long-term memory: one Markdown file per conversation, keyword recall.
 */
export default {
  name: "memory",
  setup({ config, log, options = {} }) {
    const dir = join(config.paths.dataDir, "memory");
    mkdirSync(dir, { recursive: true });
    const maxRecall = options.maxRecall ?? 6;
    const maxEntries = options.maxEntries ?? 400;

    const fileFor = (key) => join(dir, key.replace(/[^\w:-]/g, "_") + ".md");

    const readEntries = (key) => {
      const f = fileFor(key);
      if (!existsSync(f)) return [];
      return readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => l.startsWith("- "))
        .map((l) => l.slice(2));
    };

    const append = (key, text) => {
      const f = fileFor(key);
      const stamp = new Date().toISOString().slice(0, 10);
      const line = `- [${stamp}] ${text.replace(/\s+/g, " ").trim()}`;
      const existing = existsSync(f) ? readFileSync(f, "utf8") : "# 长期记忆\n\n";
      let lines = existing.split("\n").filter(Boolean);
      lines.push(line);
      if (lines.length > maxEntries + 2) lines = [lines[0], lines[1], ...lines.slice(-maxEntries)];
      writeFileSync(f, lines.join("\n") + "\n", "utf8");
      return line;
    };

    const tokens = (s) => {
      const out = new Set();
      const latin = s.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [];
      latin.forEach((w) => out.add(w));
      const cjk = s.match(/[\u4e00-\u9fff]/g) ?? [];
      for (let i = 0; i < cjk.length - 1; i++) out.add(cjk[i] + cjk[i + 1]);
      return out;
    };

    const ageOf = (entry) => {
      const mm = String(entry).match(/^\[(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})\]/);
      if (!mm) return "";
      const when = new Date(Number(mm[1]), Number(mm[2]) - 1, Number(mm[3]), Number(mm[4]), Number(mm[5]));
      const diff = Date.now() - when.getTime();
      if (!Number.isFinite(diff) || diff < 0) return "";
      const mins = Math.round(diff / 60000);
      if (mins < 5) return "（刚刚记的）";
      if (mins < 60) return `（${mins} 分钟前记的）`;
      const hours = Math.round(mins / 60);
      if (hours < 24) return `（${hours} 小时前记的）`;
      const days = Math.round(hours / 24);
      if (days < 30) return `（${days} 天前记的）`;
      const months = Math.round(days / 30);
      return `（${months} 个月前记的）`;
    };

    return {
      async onUserMessage({ key, text }) {
        const m = String(text ?? "").match(/(?:记住|记一下|记下|remember)[:：,，\s]*(.+)/i);
        if (m && m[1].trim().length > 1) {
          const saved = append(key, m[1].trim());
          log?.info?.("memory stored", saved.slice(0, 80));
        }
      },

      async beforePrompt({ key, text, prompt }) {
        const entries = readEntries(key);
        if (!entries.length) return prompt;
        const want = tokens(String(text ?? ""));
        const scored = entries
          .map((e) => {
            const et = tokens(e);
            let score = 0;
            for (const w of want) if (et.has(w)) score++;
            return { e, score };
          })
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, maxRecall)
          .map((x) => x.e);
        const recent = entries.slice(-3);
        const whole = entries.length <= maxRecall * 2;
        const picked = whole ? entries.slice(-maxRecall * 2) : [...new Set([...scored, ...recent])];
        if (!picked.length) return prompt;
        const block = picked.map((e) => "- " + e + ageOf(e)).join("\n");
        return `【长期记忆（你之前记下的关于对方的事）】\n${block}\n\n${prompt}`;
      },

      commands: {
        async remember(arg, { key, reply }) {
          if (!arg) return reply("用法：/remember 要记住的事");
          const saved = append(key, arg);
          return reply("记住了：" + saved.replace(/^- \[[^\]]+\] /, ""));
        },
        async memory(arg, { key, reply }) {
          const entries = readEntries(key);
          if (!entries.length) return reply("还没有记住任何事。说「记住……」或 /remember 来存。");
          return reply("我记得这些：\n" + entries.slice(-10).map((e) => "· " + e).join("\n"));
        },
        async forget(arg, { key, reply }) {
          const f = fileFor(key);
          if (existsSync(f)) writeFileSync(f, "# 长期记忆\n\n", "utf8");
          return reply("已清空本会话的长期记忆。");
        },
      },
    };
  },
};
