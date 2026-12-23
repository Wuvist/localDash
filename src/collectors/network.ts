import path from "node:path";
import type { NetworkInterfaceMetrics, NetworkMetrics } from "../types.ts";
import { readNumberSafe, readTextSafe } from "./host.ts";

interface NetCounter {
  rxBytes: number;
  txBytes: number;
  ts: number;
}

const IGNORED_IFACE_RE = /^(lo|docker\d*|br-[0-9a-f]+|veth[0-9a-f]+|virbr\d*)$/i;

export function parseProcNetDev(raw: string): Map<string, { rxBytes: number; txBytes: number }> {
  const map = new Map<string, { rxBytes: number; txBytes: number }>();
  for (const line of raw.split("\n").slice(2)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const name = line.slice(0, colon).trim();
    if (!name || IGNORED_IFACE_RE.test(name)) continue;
    const fields = line.slice(colon + 1).trim().split(/\s+/);
    if (fields.length < 10) continue;
    const rxBytes = Number.parseInt(fields[0] ?? "0", 10) || 0;
    const txBytes = Number.parseInt(fields[8] ?? "0", 10) || 0;
    map.set(name, { rxBytes, txBytes });
  }
  return map;
}

function readIpv4Map(): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const proc = Bun.spawnSync(["ip", "-4", "-o", "addr", "show"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (proc.exitCode !== 0) return out;
    for (const line of proc.stdout.toString("utf8").split("\n")) {
      const m = /^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)/.exec(line.trim());
      if (m && !out.has(m[1])) out.set(m[1], m[2]);
    }
  } catch {
    /* ignore */
  }
  return out;
}

function readDefaultInterface(procRoot = "/proc"): string | null {
  const raw = readTextSafe(path.join(procRoot, "net", "route"));
  if (!raw) return null;
  for (const line of raw.split("\n").slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts[1] === "00000000" && parts[0]) return parts[0];
  }
  return null;
}

export class NetworkCollector {
  private prev = new Map<string, NetCounter>();
  private ipCache = new Map<string, string>();
  private lastIpAt = 0;

  constructor(private procRoot = "/proc", private sysRoot = "/sys") {}

  collect(now = Date.now()): NetworkMetrics {
    if (now - this.lastIpAt >= 15_000 || this.ipCache.size === 0) {
      this.ipCache = readIpv4Map();
      this.lastIpAt = now;
    }

    const raw = readTextSafe(path.join(this.procRoot, "net", "dev")) || "";
    const counters = parseProcNetDev(raw);
    const defaultIface = readDefaultInterface(this.procRoot);
    const interfaces: NetworkInterfaceMetrics[] = [];

    for (const [name, cur] of counters.entries()) {
      const operstate = readTextSafe(path.join(this.sysRoot, "class", "net", name, "operstate")) || "unknown";
      const ip = this.ipCache.get(name) ?? null;
      // Skip completely unused down interfaces without an IP
      if (operstate === "down" && !ip && cur.rxBytes === 0 && cur.txBytes === 0) continue;

      const rawSpeed = readNumberSafe(path.join(this.sysRoot, "class", "net", name, "speed"));
      const linkSpeedMbps = rawSpeed != null && rawSpeed > 0 ? rawSpeed : null;

      const prev = this.prev.get(name);
      let rxBytesPerSec = 0;
      let txBytesPerSec = 0;
      if (prev && now > prev.ts) {
        const dtSec = (now - prev.ts) / 1000;
        rxBytesPerSec = Math.max(0, Math.round((cur.rxBytes - prev.rxBytes) / dtSec));
        txBytesPerSec = Math.max(0, Math.round((cur.txBytes - prev.txBytes) / dtSec));
      }
      this.prev.set(name, { ...cur, ts: now });

      interfaces.push({
        name,
        ip,
        operstate,
        linkSpeedMbps,
        rxBytesPerSec,
        txBytesPerSec,
        rxTotalBytes: cur.rxBytes,
        txTotalBytes: cur.txBytes,
        isPrimary: name === defaultIface,
      });
    }

    interfaces.sort((a, b) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      if ((a.operstate === "up") !== (b.operstate === "up")) return a.operstate === "up" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    const primaryInterface = defaultIface ?? interfaces[0]?.name ?? null;
    // Sum non-tailscale physical interfaces to avoid double counting encapsulated traffic
    const physical = interfaces.filter((i) => !i.name.startsWith("tailscale") && !i.name.startsWith("wg"));
    const rateSource = physical.length > 0 ? physical : interfaces;

    return {
      primaryInterface,
      interfaces,
      totalRxBytesPerSec: rateSource.reduce((s, i) => s + i.rxBytesPerSec, 0),
      totalTxBytesPerSec: rateSource.reduce((s, i) => s + i.txBytesPerSec, 0),
    };
  }
}
