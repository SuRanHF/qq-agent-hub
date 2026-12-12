import http from "node:http";
import { PluginManager } from "../core/plugin-manager.mjs";
import { DASHBOARD_HTML } from "./dashboard-ui.mjs";

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 512 * 1024) req.destroy();
    });
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

/**
 * Localhost web dashboard HTTP server (127.0.0.1 only).
 * Core handles status, groups, shared memory, and plugin catalog;
 * optional plugin routes are delegated cleanly to `PluginManager`.
 */
export class WebDashboard {
  constructor({
    port = 3099,
    bots = [],
    familyMemory = null,
    groupControl = null,
    privateControl = null,
    pluginManager = null,
    hubConfigPath = "",
    hubDataDir = "",
    bus = null,
    log = null,
  } = {}) {
    this.port = Number(port ?? 3099);
    this.bots = bots;
    this.familyMemory = familyMemory;
    this.groupControl = groupControl;
    this.privateControl = privateControl;
    this.pluginManager = pluginManager;
    this.hubConfigPath = hubConfigPath;
    this.hubDataDir = hubDataDir;
    this.bus = bus;
    this.log = log;
    this.server = null;
  }

  start() {
    if (!Number.isFinite(this.port) || this.port < 0) return Promise.resolve(0);
    return new Promise((resolveStart, rejectStart) => {
      this.server = http.createServer(async (req, res) => {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const json = (code, data) => {
          res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify(data));
        };

        try {
          if (req.method === "GET" && url.pathname === "/") {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end(DASHBOARD_HTML);
            return;
          }

          if (req.method === "GET" && url.pathname === "/api/status") {
            return json(200, {
              ok: true,
              bots: this.bots.map((b) => ({
                id: b.id,
                displayName: b.displayName || b.id,
                selfId: b.selfId || "",
                connected: Boolean(b.transport?.connected),
                engine: b.config?.engine?.kind || b.config?.dsh?.kind || "openai-api",
                model: b.config?.engine?.model || b.config?.dsh?.model || "",
                sessions: b.store?.all?.()?.length ?? 0,
              })),
            });
          }

          if (req.method === "GET" && url.pathname === "/api/dashboard-meta") {
            const loaded = this.pluginManager?.listLoaded?.() ?? [];
            const rawCatalog = PluginManager.catalog(this.hubConfigPath);
            const catalog = rawCatalog.map((c) => {
              const hit = loaded.find((l) => l.id === c.id);
              return { ...c, enabled: Boolean(hit || c.enabled), description: hit?.description || "" };
            });
            return json(200, {
              bots: this.bots.map((b) => ({ id: b.id, displayName: b.displayName || b.id, selfId: b.selfId || "" })),
              plugins: loaded,
              navs: this.pluginManager?.getDashboardNavs?.() ?? [],
              catalog,
            });
          }

          if (req.method === "GET" && url.pathname === "/api/plugins") {
            return json(200, {
              loaded: this.pluginManager?.listLoaded?.() ?? [],
              catalog: PluginManager.catalog(this.hubConfigPath),
            });
          }

          if (req.method === "GET" && url.pathname === "/api/groups") {
            const refresh = url.searchParams.get("refresh") === "1";
            const items = this.groupControl ? await this.groupControl.listGroups({ refresh }) : [];
            return json(200, { items });
          }

          if (req.method === "POST" && url.pathname === "/api/groups") {
            const body = await readJsonBody(req);
            const resUpdate = this.groupControl ? this.groupControl.updateGroup(body) : { ok: false, error: "groupControl unavailable" };
            const items = this.groupControl ? await this.groupControl.listGroups({ refresh: false }) : [];
            return json(200, { ...resUpdate, items });
          }

          if (url.pathname === "/api/private") {
            if (!this.privateControl) return json(200, { strangerDefault: "ignore", bots: [], items: [] });
            if (req.method === "GET") return json(200, await this.privateControl.listPrivate({ refresh: url.searchParams.get("refresh") === "1" }));
            if (req.method === "POST") {
              const body = await readJsonBody(req);
              const resUpdate = await this.privateControl.handleAction(body);
              return json(resUpdate.ok ? 200 : 400, { ...resUpdate, ...(await this.privateControl.listPrivate({ refresh: false })) });
            }
          }

          if (req.method === "GET" && url.pathname === "/api/memory") {
            if (!this.familyMemory) return json(200, { total: 0, items: [], scopes: [] });
            return json(200, this.familyMemory.list({
              scope: url.searchParams.get("scope") || "",
              botId: url.searchParams.get("bot") || "",
              visibility: url.searchParams.get("vis") || "",
              q: url.searchParams.get("q") || "",
              limit: Number(url.searchParams.get("limit") || 100),
            }));
          }

          if (req.method === "POST" && url.pathname === "/api/memory") {
            if (!this.familyMemory) return json(503, { ok: false, error: "memory disabled" });
            const body = await readJsonBody(req);
            const added = this.familyMemory.add(body);
            return json(200, { ok: Boolean(added), item: added });
          }

          if (req.method === "DELETE" && url.pathname === "/api/memory") {
            if (!this.familyMemory) return json(503, { ok: false });
            const ok = this.familyMemory.remove(url.searchParams.get("id"));
            return json(200, { ok });
          }

          if (req.method === "POST" && url.pathname === "/api/bot/reconnect") {
            const body = await readJsonBody(req);
            const target = this.bots.find((b) => String(b.id) === String(body.botId));
            if (!target) return json(404, { ok: false, error: "bot not found" });
            try { target.transport?.reconnect?.(); } catch {}
            return json(200, { ok: true, botId: target.id });
          }

          if (this.pluginManager) {
            const handled = await this.pluginManager.handleDashboardRoute(req, res, url, {
              json,
              readJsonBody: () => readJsonBody(req),
              hubDataDir: this.hubDataDir,
              bots: this.bots,
              groupControl: this.groupControl,
              familyMemory: this.familyMemory,
              bus: this.bus,
            });
            if (handled) return;
          }

          json(404, { error: "not found" });
        } catch (err) {
          this.log?.warn?.("dashboard request error:", String(err?.message ?? err));
          json(500, { error: "internal error" });
        }
      });

      this.server.once("error", (err) => {
        this.log?.warn?.("dashboard error:", err.message);
        resolveStart(0);
      });

      this.server.listen(this.port, "127.0.0.1", () => {
        const addr = this.server?.address();
        const actualPort = typeof addr === "object" && addr ? addr.port : this.port;
        this.port = actualPort;
        this.log?.info?.(`dashboard listening at http://127.0.0.1:${actualPort}`);
        resolveStart(actualPort);
      });
    });
  }

  stop() {
    return new Promise((resolveStop) => {
      if (!this.server) return resolveStop();
      try {
        this.server.closeAllConnections?.();
        this.server.close(() => resolveStop());
      } catch {
        resolveStop();
      }
    });
  }
}
