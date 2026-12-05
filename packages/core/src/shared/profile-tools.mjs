import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const cache = new Map();

function one(block) {
  const id = (block.match(/- id:\s*(\S+)/) ?? [])[1] ?? "";
  const clientName = (block.match(/name:\s*['"]([^'"]+)['"]/) ?? [])[1] ?? "";
  if (!/dsh-mcp-client/.test(clientName)) return null;
  const cfg = block.slice(block.indexOf("config:"));
  const get = (k) => (cfg.match(new RegExp("^\\s*" + k + ":\\s*(.+)$", "m")) ?? [])[1]?.trim() ?? "";
  const serverName = get("serverName").replace(/^["'\s]+|["'\s]+$/g, "");
  if (!serverName) return null;
  const transport = (get("transport") || "stdio").replace(/["']/g, "");
  const command = (get("command") || "").replace(/^["']|["']$/g, "");
  const url = (get("url") || "").replace(/^["']|["']$/g, "");
  const timeout = Number((get("toolCallTimeoutMs") || "").replace(/[^0-9]/g, "")) || 0;
  const argsBlock = (cfg.match(/args:\n((?:\s+- .*\n)+)/) ?? [])[1] ?? "";
  const args = argsBlock.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- ")).map((l) => l.slice(2).trim().replace(/^["']|["']$/g, ""));
  const env = {};
  const envMatch = cfg.match(/(?:^|\n)([ \t]+)env:\r?\n([\s\S]*)$/);
  if (envMatch) {
    const baseIndent = envMatch[1].length;
    for (const line of envMatch[2].split(/\r?\n/)) {
      if (!line.trim() || line.trimStart().startsWith("#")) continue;
      const indent = line.length - line.trimStart().length;
      if (indent <= baseIndent) break;
      const m = line.match(/^\s+([A-Za-z0-9_]+):\s*(.+)$/);
      if (!m || /!!js/.test(m[2])) continue;
      env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  return {
    id, client: clientName, serverName, transport,
    ...(command ? { command } : {}),
    ...(args.length ? { args } : {}),
    ...(url ? { url } : {}),
    ...(timeout ? { toolCallTimeoutMs: timeout } : {}),
    ...(Object.keys(env).length ? { env } : {}),
  };
}

export function readProfileMcp(profile) {
  const name = String(profile ?? "").trim();
  if (!name) return [];
  const file = join(homedir(), ".dsh", "profiles", name, "cordis.patch.yml");
  if (!existsSync(file)) return [];
  const mtime = statSync(file).mtimeMs;
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) return hit.value;
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const blocks = [...text.matchAll(/- insert:\n([\s\S]*?)(?=\n- insert:|\n# ===|\s*$)/g)].map((m) => m[1]);
  const value = blocks.map(one).filter(Boolean);
  cache.set(file, { mtime, value });
  return value;
}
