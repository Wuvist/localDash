import path from "node:path";
import type { GpuMetrics, MemoryMetrics } from "../types.ts";
import { readTextSafe } from "./host.ts";

export interface RawMeminfo {
  totalMB: number;
  availableMB: number;
  buffersCacheMB: number;
  swapTotalMB: number;
  swapUsedMB: number;
}

export function parseMeminfo(raw: string): RawMeminfo {
  const grabKB = (key: string): number => {
    const m = new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, "m").exec(raw);
    return m ? Number.parseInt(m[1], 10) : 0;
  };
  const totalKB = grabKB("MemTotal");
  const availKB = grabKB("MemAvailable");
  const buffersKB = grabKB("Buffers");
  const cachedKB = grabKB("Cached");
  const sReclaimableKB = grabKB("SReclaimable");
  const swapTotalKB = grabKB("SwapTotal");
  const swapFreeKB = grabKB("SwapFree");

  return {
    totalMB: Math.round(totalKB / 1024),
    availableMB: Math.round(availKB / 1024),
    buffersCacheMB: Math.round((buffersKB + cachedKB + sReclaimableKB) / 1024),
    swapTotalMB: Math.round(swapTotalKB / 1024),
    swapUsedMB: Math.max(0, Math.round((swapTotalKB - swapFreeKB) / 1024)),
  };
}

export function readRawMeminfo(procRoot = "/proc"): RawMeminfo {
  const raw = readTextSafe(path.join(procRoot, "meminfo")) || "";
  return parseMeminfo(raw);
}

export function buildMemoryMetrics(raw: RawMeminfo, gpu: GpuMetrics): MemoryMetrics {
  const isUnified = gpu.available && gpu.isUnified;
  const gpuVramUsedMB = Math.max(0, Math.round(gpu.vramUsedMB ?? 0));
  const gpuGttUsedMB = Math.max(0, Math.round(gpu.gttUsedMB ?? 0));
  const gpuTotalUsedMB = gpuVramUsedMB + gpuGttUsedMB;

  // On Linux amdgpu APUs:
  // - BIOS carveout (`vram_total`, e.g. 4 GB) is already subtracted from `MemTotal` by the firmware.
  // - GTT (`gtt_used`) is allocated out of OS-visible RAM (included in `MemTotal - MemAvailable`).
  const carveoutMB = isUnified ? Math.max(0, Math.round(gpu.vramTotalMB ?? 0)) : 0;
  const osUsedMB = Math.max(0, raw.totalMB - raw.availableMB);

  const totalMB = isUnified ? raw.totalMB + carveoutMB : raw.totalMB;
  const availableMB = isUnified
    ? raw.availableMB + Math.max(0, carveoutMB - gpuVramUsedMB)
    : raw.availableMB;

  const systemUsedMB = isUnified ? Math.max(0, osUsedMB - gpuGttUsedMB) : osUsedMB;
  const usedMB = isUnified ? systemUsedMB + gpuTotalUsedMB : osUsedMB;
  const usedPercent = totalMB > 0 ? Math.min(100, Math.round((usedMB / totalMB) * 1000) / 10) : 0;

  let oomRisk: "low" | "medium" | "high" = "low";
  if (raw.availableMB < 2048 || usedPercent >= 90) oomRisk = "high";
  else if (raw.availableMB < 6144 || usedPercent >= 75) oomRisk = "medium";

  return {
    memoryModel: isUnified ? "unified" : "discrete",
    totalMB,
    availableMB,
    usedMB,
    buffersCacheMB: raw.buffersCacheMB,
    gpuVramUsedMB,
    gpuGttUsedMB,
    gpuTotalUsedMB,
    systemUsedMB,
    usedPercent,
    oomRisk,
    swapTotalMB: raw.swapTotalMB,
    swapUsedMB: raw.swapUsedMB,
  };
}
