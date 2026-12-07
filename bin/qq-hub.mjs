#!/usr/bin/env node
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHub, PluginManager, resolveHubConfigPath, startHub } from "../packages/core/src/index.mjs";
import { OFFICIAL_PLUGIN_PACKAGES, resolvePluginModule } from "../packages/core/src/core/plugin-manager.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

function parseFlags(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--") && !["force", "help"].includes(key)) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

function cmdInit(flags) {
  const dir = resolve(String(flags.dir || process.cwd()));
  const force = Boolean(flags.force);
  const tplDir = join(REPO_ROOT, "templates");
  const copies = [
    ["hub.config.example.json", "hub.config.json"],
    ["bot.config.example.json", join("bots", "bot1", "config.json")],
    ["persona.example.md", join("bots", "bot1", "persona.md")],
    ["family.example.json", join("config", "family.json")],
  ];

  mkdirSync(join(dir, "bots", "bot1"), { recursive: true });
  mkdirSync(join(dir, "config"), { recursive: true });

  const created = [];
  const skipped = [];
  for (const [srcRel, dstRel] of copies) {
    const src = join(tplDir, srcRel);
    const dst = join(dir, dstRel);
    if (!existsSync(src)) throw new Error(`Missing template file: ${src}`);
    if (existsSync(dst) && !force) {
      skipped.push(dstRel);
    } else {
      copyFileSync(src, dst);
      created.push(dstRel);
    }
  }
  console.log("Initialized workspace in:", dir);
  if (created.length) console.log("Created:", created.join(", "));
  if (skipped.length) console.log("Skipped existing (use --force to overwrite):", skipped.join(", "));
  console.log("Next step: edit hub.config.json and bots/bot1/config.json, then run `npm run check`.");
}

function resolveEditableConfig(flags) {
  const { file, isExample } = resolveHubConfigPath({
    configPath: flags.config ? String(flags.config) : undefined,
    cwd: process.cwd(),
    allowExampleFallback: false,
  });
  if (!existsSync(file) || isExample) {
    throw new Error(`No writable hub.config.json found (checked ${file}). Run \`qq-agent-hub init\` first.`);
  }
  return file;
}

async function cmdPlugin(pos, flags) {
  const sub = String(pos[1] || "list").toLowerCase();
  const targetId = String(pos[2] || "").replace(/^@qq-agent-hub\/plugin-/, "").trim();

  if (sub === "list") {
    const { file } = resolveHubConfigPath({
      configPath: flags.config ? String(flags.config) : undefined,
      cwd: process.cwd(),
      allowExampleFallback: true,
    });
    const list = PluginManager.catalog(file);
    console.log(`Plugin catalog (config: ${file}):`);
    for (const p of list) {
      console.log(`- ${p.id.padEnd(10)} | installed=${p.installed ? "yes" : "no "} | enabled=${p.enabled ? "yes" : "no "} | ${p.package}`);
    }
    return;
  }

  if (sub === "info") {
    if (!targetId) throw new Error("Usage: plugin info <id>");
    const modRes = resolvePluginModule(targetId, { baseDir: REPO_ROOT });
    if (modRes.error) {
      console.log(JSON.stringify({ id: targetId, package: OFFICIAL_PLUGIN_PACKAGES[targetId] || targetId, installed: false, error: modRes.error }, null, 2));
      return;
    }
    const mod = await import(modRes.url);
    const def = mod.default ?? mod;
    console.log(JSON.stringify({
      id: def.id || targetId,
      name: def.name || targetId,
      version: def.version || "0.1.0",
      description: def.description || "",
      package: OFFICIAL_PLUGIN_PACKAGES[targetId] || targetId,
      source: modRes.source,
    }, null, 2));
    return;
  }

  if (sub === "enable" || sub === "disable") {
    if (!targetId) throw new Error(`Usage: plugin ${sub} <id>`);
    if (!OFFICIAL_PLUGIN_PACKAGES[targetId] && !targetId.includes("/") && !targetId.startsWith("@")) {
      throw new Error(`Unknown plugin id "${targetId}". Available official IDs: ${Object.keys(OFFICIAL_PLUGIN_PACKAGES).join(", ")}`);
    }
    const cfgFile = resolveEditableConfig(flags);
    const json = JSON.parse(readFileSync(cfgFile, "utf8").replace(/^\uFEFF/, ""));
    const arr = Array.isArray(json.plugins) ? json.plugins : [];
    const idx = arr.findIndex((e) => (typeof e === "string" ? e : (e.id || e.name)) === targetId);
    const nextEnabled = sub === "enable";
    if (idx >= 0) {
      const cur = arr[idx];
      arr[idx] = typeof cur === "string" ? { id: cur, enabled: nextEnabled } : { ...cur, id: cur.id || targetId, enabled: nextEnabled };
    } else {
      arr.push({ id: targetId, enabled: nextEnabled, options: {} });
    }
    json.plugins = arr;
    writeFileSync(cfgFile, JSON.stringify(json, null, 2) + "\n", "utf8");
    console.log(`Plugin "${targetId}" ${nextEnabled ? "enabled" : "disabled"} in ${cfgFile}.`);
    return;
  }

  throw new Error(`Unknown plugin subcommand "${sub}". Use list | enable | disable | info.`);
}

export function runAudit(rootDir = REPO_ROOT) {
  const root = resolve(rootDir);
  const violations = [];
  const skipDirs = new Set(["node_modules", ".git", "coverage"]);
  const badDirs = new Set([
    "venv",
    "SnowLuma",
    ["lite", "loader-kernel-bridge"].join(""),
    "rvc_cli",
  ]);
  const badExts = new Set([".pth", ".index", ".onnx", ".exe", ".ckpt", ".lz4", ".db", ".sqlite", ".safetensors"]);
  const textExts = new Set([".mjs", ".js", ".cjs", ".json", ".md", ".py", ".txt", ".html", ".css", ".yml", ".yaml"]);

  // Build sensitive tokens dynamically so this script never literally contains them in source scans
  const literalBans = [
    "C:\\Users",
    ["D:", "\\dsh"].join(""),
    ["小", "鱼"].join(""),
    ["小", "缇"].join(""),
    ["小", "克"].join(""),
    ["小", "奈"].join(""),
    ["四", "姐", "妹"].join(""),
    ["御", "梓"].join(""),
    ["君", "若"].join(""),
    ["大", "肥", "鱼"].join(""),
    ["liu", "ying"].join(""),
    ["xiao", "xiao"].join(""),
    ["shu", "ran"].join(""),
    ["qq-kernel", "-rpc"].join(""),
    ["qq-oidb", "-outbound"].join(""),
    ["lite", "loader"].join(""),
  ];
  const rawBanPatterns = [
    ["Su", "Ran(?!HF\\/(?:qq-agent-hub|dsh-gui-turn))"].join(""),
  ];
  const literalRegex = new RegExp(
    [...rawBanPatterns, ...literalBans.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))].join("|"),
    "i"
  );
  const secretRegex = /(?:sk-[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{30,}|ghp_[A-Za-z0-9]{20,})/;
  const qqNumRegex = /\b[1-9]\d{8,10}\b/g;
  const allowNumbers = new Set(["2166136261", "1103515245", "4294967296", "100000001", "200000001"]);
  const staticPluginImportRe = /from\s+["'](?:@qq-agent-hub\/plugin-|\.\.?\/[^"']*plugin-(?!manager\.mjs)[^"']+)["']/;

  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      const rel = full.slice(root.length + 1).replace(/\\/g, "/");
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name)) continue;
        if (badDirs.has(ent.name)) {
          violations.push(`Forbidden directory present: ${rel}`);
          continue;
        }
        walk(full);
        continue;
      }

      const ext = extname(ent.name).toLowerCase();
      if (badExts.has(ext) || /\.bak-/.test(ent.name)) {
        violations.push(`Forbidden artifact/binary file: ${rel}`);
        continue;
      }
      if (!textExts.has(ext)) continue;

      const content = readFileSync(full, "utf8");
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const mLit = literalRegex.exec(line);
        if (mLit) {
          violations.push(`Personal/restricted reference "${mLit[0]}" at ${rel}:${i + 1}`);
        }
        if (secretRegex.test(line)) {
          violations.push(`Potential secret/API key at ${rel}:${i + 1}`);
        }
        if (rel.startsWith("packages/core/") && staticPluginImportRe.test(line)) {
          violations.push(`Static plugin import inside core at ${rel}:${i + 1}`);
        }
        for (const numMatch of line.matchAll(qqNumRegex)) {
          const num = numMatch[0];
          if (
            !allowNumbers.has(num) &&
            !/^[12]0000000\d$/.test(num) &&
            !/2026\d{5,}|image\.baidu\.com|hash|Math\.imul/.test(line)
          ) {
            violations.push(`Suspicious 9-11 digit number "${num}" at ${rel}:${i + 1}`);
          }
        }
      }
    }
  };

  walk(root);
  return { ok: violations.length === 0, violations };
}

async function main() {
  const { pos, flags } = parseFlags(process.argv.slice(2));
  const cmd = String(pos[0] || "help").toLowerCase();

  if (cmd === "help" || flags.help) {
    console.log([
      "QQ Agent Hub CLI",
      "",
      "Commands:",
      "  start [--config <path>] [--only <b1,b2>]    Start hub, bots, web dashboard, and enabled plugins",
      "  check [--config <path>] [--only <b1,b2>]    Validate configuration, engines, and plugins",
      "  init [--dir <path>] [--force]               Scaffold starter config files from templates",
      "  plugin list | enable <id> | disable <id> | info <id>   Manage hub.config.json plugins",
      "  audit [--root <path>]                       Check repository for leaks, secrets, or forbidden binaries",
    ].join("\n"));
    return;
  }

  if (cmd === "init") return cmdInit(flags);

  if (cmd === "plugin") return await cmdPlugin(pos, flags);

  if (cmd === "audit") {
    const res = runAudit(flags.root ? resolve(String(flags.root)) : REPO_ROOT);
    if (res.ok) {
      console.log("[audit] PASSED: 0 violations found.");
      return;
    }
    console.error(`[audit] FAILED: ${res.violations.length} violation(s):`);
    for (const v of res.violations) console.error("  - " + v);
    process.exitCode = 1;
    return;
  }

  if (cmd === "check") {
    const only = flags.only ? String(flags.only).split(",").filter(Boolean) : null;
    const res = await checkHub({
      configPath: flags.config ? String(flags.config) : undefined,
      only,
      allowExampleFallback: true,
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "start") {
    const only = flags.only ? String(flags.only).split(",").filter(Boolean) : null;
    const app = await startHub({
      configPath: flags.config ? String(flags.config) : undefined,
      only,
    });
    const shutdown = async () => {
      await app.stop();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run with --help for usage.`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error("Error:", String(err?.message ?? err));
    process.exitCode = 1;
  });
}
