#!/usr/bin/env node
import { chmodSync, createWriteStream, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(process.env.RAPFI_DIR || join(HERE, "..", "bin", "rapfi"));

const GITHUB_RELEASE_API = "https://api.github.com/repos/dhbloo/rapfi/releases/latest";

async function main() {
  console.log("[gomoku] Checking latest Rapfi release from GitHub (dhbloo/rapfi, GPLv3)...");
  const res = await fetch(GITHUB_RELEASE_API, {
    headers: { "user-agent": "qq-agent-hub-gomoku-downloader", accept: "application/vnd.github+json" },
  });
  if (!res.ok) {
    throw new Error(`GitHub API HTTP ${res.status}. You can download manually from https://github.com/dhbloo/rapfi/releases`);
  }
  const rel = await res.json();
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const plat = process.platform === "win32" ? "win" : process.platform === "darwin" ? "mac" : "linux";
  const match = assets.find((a) => new RegExp(plat, "i").test(a.name) && /\.(zip|tar\.gz|exe)$/i.test(a.name))
    || assets.find((a) => /rapfi/i.test(a.name));

  if (!match) {
    console.log("Available assets:", assets.map((a) => a.name).join(", "));
    throw new Error(`No prebuilt archive matched platform "${plat}". Please download manually from ${rel.html_url}`);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const target = join(OUT_DIR, match.name);
  if (existsSync(target)) {
    console.log(`[gomoku] Already downloaded: ${target}`);
    return;
  }

  console.log(`[gomoku] Downloading ${match.name} -> ${target}`);
  const dl = await fetch(match.browser_download_url, { headers: { "user-agent": "qq-agent-hub-gomoku-downloader" } });
  if (!dl.ok || !dl.body) throw new Error(`Download failed: HTTP ${dl.status}`);
  await pipeline(Readable.fromWeb(dl.body), createWriteStream(target));
  if (process.platform !== "win32" && !/\.(zip|tar\.gz)$/i.test(target)) {
    try { chmodSync(target, 0o755); } catch {}
  }
  console.log(`[gomoku] Downloaded archive to ${target}.`);
  console.log("[gomoku] If it is a .zip / .tar.gz archive, extract it into this folder and set RAPFI_EXE or plugin options.rapfiDir.");
}

main().catch((err) => {
  console.error("[gomoku] Rapfi download skipped:", String(err?.message ?? err));
  console.error("[gomoku] Built-in pure JS gomoku search remains active without Rapfi.");
  process.exitCode = 1;
});
