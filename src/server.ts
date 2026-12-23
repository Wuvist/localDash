import fs from "node:fs";
import path from "node:path";
import { APP_ROOT, BIND_HOST, PORT } from "./config.ts";
import { LocalMonitor } from "./monitor.ts";
import type { DashboardSettings } from "./types.ts";

const PUBLIC_DIR = path.join(APP_ROOT, "public");
const CLIENT_ENTRY = path.join(APP_ROOT, "src", "client", "app.ts");

async function buildClientBundle(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [CLIENT_ENTRY],
    target: "browser",
    format: "esm",
    minify: process.env.NODE_ENV === "production",
  });
  if (!result.success) {
    const msgs = result.logs.map((l) => l.message).join("\n");
    throw new Error(`Client bundle failed:\n${msgs}`);
  }
  return await result.outputs[0].text();
}

export async function createApp(options?: { port?: number; hostname?: string; settingsPath?: string }) {
  const monitor = new LocalMonitor(options?.settingsPath);
  const clientJs = await buildClientBundle();
  const indexHtml = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");
  const stylesCss = fs.readFileSync(path.join(PUBLIC_DIR, "styles.css"), "utf8");

  const sockets = new Set<Bun.ServerWebSocket<undefined>>();
  monitor.subscribe((snapshot) => {
    if (sockets.size === 0) return;
    const payload = JSON.stringify({ type: "snapshot", data: snapshot });
    for (const ws of sockets) {
      try {
        ws.send(payload);
      } catch {
        sockets.delete(ws);
      }
    }
  });

  monitor.start();
  await monitor.pollNow();

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    });

  const server = Bun.serve<undefined>({
    port: options?.port ?? PORT,
    hostname: options?.hostname ?? BIND_HOST,
    async fetch(req, srv) {
      const url = new URL(req.url);

      if (url.pathname === "/ws") {
        if (srv.upgrade(req, { data: undefined })) return undefined;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }

      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        return new Response(indexHtml, {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" },
        });
      }

      if (req.method === "GET" && url.pathname === "/styles.css") {
        return new Response(stylesCss, {
          headers: { "content-type": "text/css; charset=utf-8", "cache-control": "no-cache" },
        });
      }

      if (req.method === "GET" && url.pathname === "/app.js") {
        return new Response(clientJs, {
          headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-cache" },
        });
      }

      if (req.method === "GET" && url.pathname === "/health") {
        return json({ ok: true, ts: Date.now() });
      }

      if (req.method === "GET" && url.pathname === "/api/snapshot") {
        const snap = monitor.getSnapshot() ?? (await monitor.pollNow());
        return json(snap);
      }

      if (req.method === "GET" && url.pathname === "/api/settings") {
        return json(monitor.getSettings());
      }

      if (req.method === "PATCH" && url.pathname === "/api/settings") {
        try {
          const body = (await req.json()) as Partial<DashboardSettings>;
          return json(monitor.updateSettings(body));
        } catch {
          return json({ error: "Invalid JSON body" }, 400);
        }
      }

      if (req.method === "POST" && url.pathname === "/api/llm/ports") {
        try {
          const body = (await req.json()) as { port?: unknown };
          const port = Number.parseInt(String(body.port ?? ""), 10);
          if (!Number.isInteger(port) || port < 1 || port > 65535) {
            return json({ error: "Port must be an integer between 1 and 65535" }, 400);
          }
          const cur = monitor.getSettings();
          const nextPorts = cur.llmPorts.includes(port) ? cur.llmPorts : [...cur.llmPorts, port];
          return json(monitor.updateSettings({ llmPorts: nextPorts }));
        } catch {
          return json({ error: "Invalid JSON body" }, 400);
        }
      }

      const delMatch = /^\/api\/llm\/ports\/(\d+)$/.exec(url.pathname);
      if (req.method === "DELETE" && delMatch) {
        const port = Number.parseInt(delMatch[1], 10);
        const cur = monitor.getSettings();
        const nextPorts = cur.llmPorts.filter((p) => p !== port);
        return json(monitor.updateSettings({ llmPorts: nextPorts }));
      }

      return json({ error: "Not found" }, 404);
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        const snap = monitor.getSnapshot();
        if (snap) {
          ws.send(JSON.stringify({ type: "snapshot", data: snap }));
        }
      },
      message() {
        /* client-to-server messages not needed */
      },
      close(ws) {
        sockets.delete(ws);
      },
    },
  });

  return {
    server,
    monitor,
    stop() {
      monitor.stop();
      server.stop(true);
    },
  };
}

if (import.meta.main) {
  const app = await createApp();
  console.log(`[local-dash] listening on http://${app.server.hostname}:${app.server.port}`);
}
