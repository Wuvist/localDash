import path from "node:path";
import type { DiskIoMetrics, FilesystemMetrics, StorageMetrics } from "../types.ts";
import { readTextSafe } from "./host.ts";

const IGNORED_FS_TYPES = new Set([
  "tmpfs",
  "devtmpfs",
  "squashfs",
  "overlay",
  "efivarfs",
  "proc",
  "sysfs",
  "devpts",
  "cgroup",
  "cgroup2",
  "autofs",
  "tracefs",
  "debugfs",
  "fusectl",
  "securityfs",
  "pstore",
  "bpf",
  "configfs",
  "ramfs",
  "nsfs",
]);

export function parseDfOutput(raw: string): FilesystemMetrics[] {
  const out: FilesystemMetrics[] = [];
  const seenMounts = new Set<string>();
  const lines = raw.trim().split("\n").slice(1);
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 7) continue;
    const [device, fsType, totalStr, usedStr, availStr, _pctStr, ...mountParts] = parts;
    if (!device || !fsType || IGNORED_FS_TYPES.has(fsType.toLowerCase())) continue;
    const mount = mountParts.join(" ");
    if (!mount || seenMounts.has(mount) || mount.startsWith("/snap/")) continue;
    const totalBytes = Number.parseInt(totalStr, 10);
    const usedBytes = Number.parseInt(usedStr, 10);
    const availableBytes = Number.parseInt(availStr, 10);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue;
    seenMounts.add(mount);
    out.push({
      device,
      fsType,
      mount,
      totalBytes,
      usedBytes: Math.max(0, usedBytes),
      availableBytes: Math.max(0, availableBytes),
      usedPercent: Math.min(100, Math.round((usedBytes / totalBytes) * 1000) / 10),
    });
  }
  return out.sort((a, b) => (a.mount === "/" ? -1 : b.mount === "/" ? 1 : b.totalBytes - a.totalBytes));
}

interface DiskStatCounter {
  readSectors: number;
  writeSectors: number;
  ts: number;
}

const PHYSICAL_DISK_RE = /^(nvme\d+n\d+|sd[a-z]+|vd[a-z]+|mmcblk\d+)$/;

export function parseDiskStats(raw: string): Map<string, { readSectors: number; writeSectors: number }> {
  const map = new Map<string, { readSectors: number; writeSectors: number }>();
  for (const line of raw.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10) continue;
    const name = parts[2] ?? "";
    if (!PHYSICAL_DISK_RE.test(name)) continue;
    const readSectors = Number.parseInt(parts[5] ?? "0", 10) || 0;
    const writeSectors = Number.parseInt(parts[9] ?? "0", 10) || 0;
    map.set(name, { readSectors, writeSectors });
  }
  return map;
}

export class StorageCollector {
  private prevStats = new Map<string, DiskStatCounter>();
  private lastFilesystems: FilesystemMetrics[] = [];
  private lastDfAt = 0;

  constructor(private procRoot = "/proc") {}

  collect(now = Date.now()): StorageMetrics {
    // Refresh df every 10s (partitions change slowly)
    if (now - this.lastDfAt >= 10_000 || this.lastFilesystems.length === 0) {
      try {
        const proc = Bun.spawnSync(["df", "-PT", "-B1"], { stdout: "pipe", stderr: "ignore" });
        if (proc.exitCode === 0) {
          this.lastFilesystems = parseDfOutput(proc.stdout.toString("utf8"));
          this.lastDfAt = now;
        }
      } catch {
        /* keep previous */
      }
    }

    const diskIo: DiskIoMetrics[] = [];
    const raw = readTextSafe(path.join(this.procRoot, "diskstats"));
    if (raw) {
      const current = parseDiskStats(raw);
      for (const [device, cur] of current.entries()) {
        const prev = this.prevStats.get(device);
        let readBytesPerSec = 0;
        let writeBytesPerSec = 0;
        if (prev && now > prev.ts) {
          const dtSec = (now - prev.ts) / 1000;
          readBytesPerSec = Math.max(0, Math.round(((cur.readSectors - prev.readSectors) * 512) / dtSec));
          writeBytesPerSec = Math.max(0, Math.round(((cur.writeSectors - prev.writeSectors) * 512) / dtSec));
        }
        this.prevStats.set(device, { ...cur, ts: now });
        diskIo.push({ device, readBytesPerSec, writeBytesPerSec });
      }
    }

    return { filesystems: this.lastFilesystems, diskIo };
  }
}
