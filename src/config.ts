import fs from "node:fs";
import path from "node:path";
import type { DashboardSettings } from "./types.ts";

export const APP_ROOT = path.resolve(import.meta.dir, "..");
export const CONFIG_DIR = process.env.LOCAL_DASH_CONFIG_DIR || path.join(APP_ROOT, "config");
export const SETTINGS_PATH = path.join(CONFIG_DIR, "settings.json");

export const PORT = Number.parseInt(process.env.PORT || "5566", 10);
export const BIND_HOST = process.env.BIND_HOST || "127.0.0.1";

export const DEFAULT_SETTINGS: DashboardSettings = {
  pollIntervalMs: 2000,
  llmPorts: [8080, 8000, 11434, 8888, 1234],
};

export function sanitizePorts(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SETTINGS.llmPorts];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    const n = typeof item === "string" ? Number.parseInt(item, 10) : Number(item);
    if (Number.isInteger(n) && n >= 1 && n <= 65535 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

export function sanitizePollInterval(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.pollIntervalMs;
  return Math.min(10000, Math.max(500, Math.round(n)));
}

export function loadSettings(filePath = SETTINGS_PATH): DashboardSettings {
  try {
    const text = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(text) as Partial<DashboardSettings>;
    return {
      pollIntervalMs: sanitizePollInterval(parsed.pollIntervalMs),
      llmPorts: sanitizePorts(parsed.llmPorts),
    };
  } catch {
    return {
      pollIntervalMs: DEFAULT_SETTINGS.pollIntervalMs,
      llmPorts: [...DEFAULT_SETTINGS.llmPorts],
    };
  }
}

export function saveSettings(
  next: Partial<DashboardSettings>,
  current: DashboardSettings,
  filePath = SETTINGS_PATH,
): DashboardSettings {
  const merged: DashboardSettings = {
    pollIntervalMs:
      next.pollIntervalMs !== undefined
        ? sanitizePollInterval(next.pollIntervalMs)
        : current.pollIntervalMs,
    llmPorts:
      next.llmPorts !== undefined ? sanitizePorts(next.llmPorts) : [...current.llmPorts],
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, filePath);
  return merged;
}
