import fs from "node:fs";
import os from "node:os";

export function readTextSafe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8").trim();
  } catch {
    return null;
  }
}

export function readNumberSafe(filePath: string): number | null {
  const raw = readTextSafe(filePath);
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function parseOsPrettyName(osReleaseText: string | null): string {
  if (!osReleaseText) return `${os.type()} ${os.release()}`;
  const match = /^PRETTY_NAME="?([^"\n]+)"?/m.exec(osReleaseText);
  return match ? match[1].trim() : `${os.type()} ${os.release()}`;
}

export function readUptimeSeconds(procRoot = "/proc"): number | null {
  const raw = readTextSafe(`${procRoot}/uptime`);
  if (!raw) return null;
  const secs = Number.parseFloat(raw.split(/\s+/)[0] ?? "");
  return Number.isFinite(secs) ? Math.floor(secs) : null;
}

export function readStaticHostMeta(procRoot = "/proc", etcRoot = "/etc"): {
  hostname: string;
  osName: string;
  kernel: string;
  arch: string;
} {
  const osRelease = readTextSafe(`${etcRoot}/os-release`);
  return {
    hostname: os.hostname(),
    osName: parseOsPrettyName(osRelease),
    kernel: os.release(),
    arch: os.arch(),
  };
}
