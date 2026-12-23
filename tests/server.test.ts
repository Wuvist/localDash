import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/server.ts";
import type { DashboardSnapshot } from "../src/types.ts";

describe("local-dash Bun server integration", () => {
  test("serves HTML/CSS/bundled JS, live host snapshot, settings API, and WebSocket stream", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "local-dash-srv-"));
    const settingsPath = path.join(tmpDir, "settings.json");
    const app = await createApp({ port: 0, hostname: "127.0.0.1", settingsPath });
    const baseUrl = `http://127.0.0.1:${app.server.port}`;

    try {
      // Static assets & bundled frontend JS
      const [htmlRes, cssRes, jsRes] = await Promise.all([
        fetch(`${baseUrl}/`),
        fetch(`${baseUrl}/styles.css`),
        fetch(`${baseUrl}/app.js`),
      ]);
      expect(htmlRes.status).toBe(200);
      expect(await htmlRes.text()).toContain("local-dash");
      expect(cssRes.status).toBe(200);
      expect(jsRes.status).toBe(200);
      expect((await jsRes.text()).length).toBeGreaterThan(500);

      // Live snapshot on this Linux host
      const snapRes = await fetch(`${baseUrl}/api/snapshot`);
      expect(snapRes.status).toBe(200);
      const snap = (await snapRes.json()) as DashboardSnapshot;
      expect(snap.host.hostname.length).toBeGreaterThan(0);
      expect(snap.cpu.logicalCores).toBeGreaterThan(0);
      expect(snap.memory.totalMB).toBeGreaterThan(0);
      expect(snap.storage.filesystems.length).toBeGreaterThan(0);
      expect(snap.gpu.available).toBe(true);
      expect(snap.gpu.devices[0]?.vendor).toBe("amd");
      expect(snap.memory.memoryModel).toBe("unified");

      // Settings & LLM port mutation
      const addPortRes = await fetch(`${baseUrl}/api/llm/ports`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ port: 9999 }),
      });
      expect(addPortRes.status).toBe(200);
      const afterAdd = (await addPortRes.json()) as { llmPorts: number[] };
      expect(afterAdd.llmPorts).toContain(9999);

      const delPortRes = await fetch(`${baseUrl}/api/llm/ports/9999`, { method: "DELETE" });
      expect(delPortRes.status).toBe(200);
      const afterDel = (await delPortRes.json()) as { llmPorts: number[] };
      expect(afterDel.llmPorts).not.toContain(9999);

      // WebSocket live push
      const wsPayload = await new Promise<{ type: string; data: DashboardSnapshot }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${app.server.port}/ws`);
        const timeout = setTimeout(() => {
          ws.close();
          reject(new Error("WebSocket timeout"));
        }, 3000);
        ws.addEventListener("message", (ev) => {
          clearTimeout(timeout);
          ws.close();
          resolve(JSON.parse(String(ev.data)));
        });
        ws.addEventListener("error", (err) => {
          clearTimeout(timeout);
          reject(err);
        });
      });
      expect(wsPayload.type).toBe("snapshot");
      expect(wsPayload.data.host.hostname).toBe(snap.host.hostname);
    } finally {
      app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
