import fs from "node:fs";
import path from "node:path";
import type { GpuDeviceMetrics, GpuMetrics, GpuProcess } from "../types.ts";
import { readNumberSafe, readTextSafe } from "./host.ts";

const AMD_DEVICE_NAMES: Record<string, string> = {
  "0x1586": "AMD Radeon 8060S / 8065S (Strix Halo)",
  "0x15bf": "AMD Radeon 780M (Phoenix)",
  "0x15c8": "AMD Radeon 780M / 760M",
  "0x150e": "AMD Radeon 890M / 880M (Strix Point)",
};

/** Extract embedded Radeon name from /proc/cpuinfo (e.g. "... w/ Radeon 8065S"). */
export function extractApuGpuName(cpuinfo: string | null): string | null {
  if (!cpuinfo) return null;
  const match = /model name\s*:\s*[^\n]*\bw\/\s*(Radeon[^\n]+)/i.exec(cpuinfo);
  if (!match) return null;
  return `AMD ${match[1].trim()}`;
}

/** Parse amdgpu `pp_dpm_sclk` to extract current & max clock in MHz. */
export function parsePpDpmSclk(raw: string | null): {
  currentMHz: number | null;
  maxMHz: number | null;
} {
  if (!raw) return { currentMHz: null, maxMHz: null };
  let currentMHz: number | null = null;
  let maxMHz: number | null = null;
  for (const line of raw.split("\n")) {
    const m = /(\d+)\s*Mhz(\s*\*)?/i.exec(line);
    if (!m) continue;
    const mhz = Number.parseInt(m[1], 10);
    if (!Number.isFinite(mhz)) continue;
    if (maxMHz == null || mhz > maxMHz) maxMHz = mhz;
    if (m[2]?.includes("*")) currentMHz = mhz;
  }
  return { currentMHz, maxMHz };
}

/** Parse `uma/carveout` + `uma/carveout_options` into a friendly label like "Minimum (4 GB)". */
export function parseUmaCarveout(
  carveoutRaw: string | null,
  optionsRaw: string | null,
): string | null {
  if (!carveoutRaw || !optionsRaw) return null;
  const idx = carveoutRaw.trim();
  for (const line of optionsRaw.split("\n")) {
    const m = /^(\d+):\s*(.+)$/.exec(line.trim());
    if (m && m[1] === idx) return m[2].replace(/\s+/g, " ").trim();
  }
  return null;
}

/** Parse a Linux DRM fdinfo text block for AMD memory usage (KiB/MiB/B). */
export function parseDrmFdinfoMemory(content: string): {
  pdev: string | null;
  vramBytes: number;
  gttBytes: number;
} | null {
  if (!content.includes("drm-driver:")) return null;
  let pdev: string | null = null;
  let vramBytes = 0;
  let gttBytes = 0;
  const toBytes = (valueStr: string, unitRaw: string | undefined): number => {
    const n = Number.parseFloat(valueStr);
    if (!Number.isFinite(n) || n < 0) return 0;
    const unit = (unitRaw || "").toLowerCase();
    if (unit === "kib" || unit === "kb") return n * 1024;
    if (unit === "mib" || unit === "mb") return n * 1024 * 1024;
    if (unit === "gib" || unit === "gb") return n * 1024 * 1024 * 1024;
    return n;
  };
  for (const line of content.split("\n")) {
    const pdevMatch = /^drm-pdev:\s*(\S+)/.exec(line);
    if (pdevMatch) {
      pdev = pdevMatch[1];
      continue;
    }
    const vramMatch = /^drm-memory-vram:\s*([\d.]+)\s*(\w+)?/.exec(line);
    if (vramMatch) {
      vramBytes = Math.max(vramBytes, toBytes(vramMatch[1], vramMatch[2]));
      continue;
    }
    const gttMatch = /^drm-memory-gtt:\s*([\d.]+)\s*(\w+)?/.exec(line);
    if (gttMatch) {
      gttBytes = Math.max(gttBytes, toBytes(gttMatch[1], gttMatch[2]));
    }
  }
  if (vramBytes === 0 && gttBytes === 0) return null;
  return { pdev, vramBytes, gttBytes };
}

/** Best-effort scan of readable `/proc/<pid>/fdinfo/*` for DRM GPU processes. */
export function collectDrmProcesses(
  pciAddress: string | null,
  procRoot = "/proc",
  limit = 8,
): GpuProcess[] {
  const byPid = new Map<number, { name: string; vramBytes: number; gttBytes: number }>();
  let entries: string[];
  try {
    entries = fs.readdirSync(procRoot);
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number.parseInt(entry, 10);
    const fdinfoDir = path.join(procRoot, entry, "fdinfo");
    let fds: string[];
    try {
      fds = fs.readdirSync(fdinfoDir);
    } catch {
      continue;
    }
    // Deduplicate per-process DRM clients by client-id when present
    const seenClients = new Set<string>();
    let procVram = 0;
    let procGtt = 0;
    for (const fd of fds) {
      let text: string;
      try {
        text = fs.readFileSync(path.join(fdinfoDir, fd), "utf8");
      } catch {
        continue;
      }
      if (!text.includes("drm-driver:")) continue;
      const clientMatch = /^drm-client-id:\s*(\S+)/m.exec(text);
      const clientKey = clientMatch ? clientMatch[1] : fd;
      if (seenClients.has(clientKey)) continue;
      const parsed = parseDrmFdinfoMemory(text);
      if (!parsed) continue;
      if (pciAddress && parsed.pdev && parsed.pdev !== pciAddress) continue;
      seenClients.add(clientKey);
      procVram += parsed.vramBytes;
      procGtt += parsed.gttBytes;
    }
    if (procVram + procGtt >= 4 * 1024 * 1024) {
      const name = readTextSafe(path.join(procRoot, entry, "comm")) || `pid-${pid}`;
      byPid.set(pid, { name, vramBytes: procVram, gttBytes: procGtt });
    }
  }
  const MB = 1024 * 1024;
  return [...byPid.entries()]
    .map(([pid, info]) => {
      const vramMB = Math.round(info.vramBytes / MB);
      const gttMB = Math.round(info.gttBytes / MB);
      return { pid, name: info.name, vramMB, gttMB, totalMB: vramMB + gttMB };
    })
    .sort((a, b) => b.totalMB - a.totalMB)
    .slice(0, limit);
}

function readHwmonMetrics(hwmonDir: string): {
  temperature: number | null;
  temperatureLabel: string | null;
  powerDraw: number | null;
  powerLimit: number | null;
  powerLabel: string | null;
  freqMHz: number | null;
} {
  let temperature: number | null = null;
  let temperatureLabel: string | null = null;
  const t1 = readNumberSafe(path.join(hwmonDir, "temp1_input"));
  if (t1 != null && t1 > 0 && t1 < 200_000) {
    temperature = Math.round((t1 / 1000) * 10) / 10;
    temperatureLabel = readTextSafe(path.join(hwmonDir, "temp1_label")) || "edge";
  }

  const pAvg = readNumberSafe(path.join(hwmonDir, "power1_average"));
  const pCur = readNumberSafe(path.join(hwmonDir, "power1_input"));
  const rawPower = pAvg ?? pCur;
  const powerDraw = rawPower != null && rawPower >= 0 ? Math.round((rawPower / 1_000_000) * 10) / 10 : null;
  const rawCap = readNumberSafe(path.join(hwmonDir, "power1_cap"));
  const powerLimit = rawCap != null && rawCap > 0 ? Math.round((rawCap / 1_000_000) * 10) / 10 : null;
  const powerLabel = readTextSafe(path.join(hwmonDir, "power1_label"));

  const rawFreq = readNumberSafe(path.join(hwmonDir, "freq1_input"));
  const freqMHz = rawFreq != null && rawFreq > 0 ? Math.round(rawFreq / 1_000_000) : null;

  return { temperature, temperatureLabel, powerDraw, powerLimit, powerLabel, freqMHz };
}

/** Collect all AMD GPUs from Linux sysfs + hwmon. */
export function collectAmdSysfsGpus(options?: {
  sysRoot?: string;
  procRoot?: string;
  totalRamMB?: number;
  includeProcesses?: boolean;
}): GpuDeviceMetrics[] {
  const sysRoot = options?.sysRoot ?? "/sys";
  const procRoot = options?.procRoot ?? "/proc";
  const totalRamMB = options?.totalRamMB ?? 0;
  const includeProcesses = options?.includeProcesses ?? true;

  const drmDir = path.join(sysRoot, "class", "drm");
  let entries: string[];
  try {
    entries = fs.readdirSync(drmDir).filter((n) => /^card\d+$/.test(n)).sort();
  } catch {
    return [];
  }

  const cpuinfo = readTextSafe(path.join(procRoot, "cpuinfo"));
  const apuName = extractApuGpuName(cpuinfo);
  const devices: GpuDeviceMetrics[] = [];

  for (const card of entries) {
    const devDir = path.join(drmDir, card, "device");
    let driver = "";
    try {
      driver = path.basename(fs.readlinkSync(path.join(devDir, "driver")));
    } catch {
      continue;
    }
    if (driver !== "amdgpu") continue;

    let pciAddress: string | null = null;
    try {
      pciAddress = path.basename(fs.realpathSync(devDir));
    } catch {
      pciAddress = null;
    }

    const deviceId = readTextSafe(path.join(devDir, "device"))?.toLowerCase() ?? null;
    const usage = readNumberSafe(path.join(devDir, "gpu_busy_percent"));

    const MB = 1024 * 1024;
    const vramTotalBytes = readNumberSafe(path.join(devDir, "mem_info_vram_total"));
    const vramUsedBytes = readNumberSafe(path.join(devDir, "mem_info_vram_used"));
    const gttTotalBytes = readNumberSafe(path.join(devDir, "mem_info_gtt_total"));
    const gttUsedBytes = readNumberSafe(path.join(devDir, "mem_info_gtt_used"));

    const vramTotalMB = vramTotalBytes != null ? Math.round(vramTotalBytes / MB) : null;
    const vramUsedMB = vramUsedBytes != null ? Math.round(vramUsedBytes / MB) : null;
    const gttTotalMB = gttTotalBytes != null ? Math.round(gttTotalBytes / MB) : null;
    const gttUsedMB = gttUsedBytes != null ? Math.round(gttUsedBytes / MB) : null;

    const carveoutLabel = parseUmaCarveout(
      readTextSafe(path.join(devDir, "uma", "carveout")),
      readTextSafe(path.join(devDir, "uma", "carveout_options")),
    );

    const isUnified =
      carveoutLabel != null ||
      (vramTotalMB != null && totalRamMB > 0 && vramTotalMB <= totalRamMB * 0.25 && (gttTotalMB ?? 0) > vramTotalMB);

    let hwmon = {
      temperature: null as number | null,
      temperatureLabel: null as string | null,
      powerDraw: null as number | null,
      powerLimit: null as number | null,
      powerLabel: null as string | null,
      freqMHz: null as number | null,
    };
    try {
      const hwmonRoot = path.join(devDir, "hwmon");
      const hwmons = fs.readdirSync(hwmonRoot).filter((h) => h.startsWith("hwmon")).sort();
      if (hwmons[0]) {
        hwmon = readHwmonMetrics(path.join(hwmonRoot, hwmons[0]));
      }
    } catch {
      /* optional */
    }

    const dpm = parsePpDpmSclk(readTextSafe(path.join(devDir, "pp_dpm_sclk")));
    const clockMHz = hwmon.freqMHz ?? dpm.currentMHz;
    const clockMaxMHz = dpm.maxMHz;

    const name =
      (isUnified && apuName) ||
      (deviceId && AMD_DEVICE_NAMES[deviceId]) ||
      (deviceId ? `AMD Radeon (${deviceId})` : "AMD GPU");

    const processes = includeProcesses ? collectDrmProcesses(pciAddress, procRoot) : [];

    devices.push({
      id: card,
      index: devices.length,
      vendor: "amd",
      driver,
      name,
      pciAddress,
      deviceId,
      usage: usage != null ? Math.min(100, Math.max(0, Math.round(usage))) : null,
      temperature: hwmon.temperature,
      temperatureLabel: hwmon.temperatureLabel,
      powerDraw: hwmon.powerDraw,
      powerLimit: hwmon.powerLimit,
      powerLabel: hwmon.powerLabel,
      clockMHz,
      clockMaxMHz,
      vramUsedMB,
      vramTotalMB,
      gttUsedMB,
      gttTotalMB,
      isUnified,
      carveoutLabel,
      processes,
    });
  }

  return devices;
}

/** Optional fallback for Linux machines with NVIDIA GPUs. */
export function collectNvidiaSmiGpus(): GpuDeviceMetrics[] {
  try {
    const proc = Bun.spawnSync([
      "nvidia-smi",
      "--query-gpu=index,name,utilization.gpu,temperature.gpu,power.draw,power.limit,clocks.current.sm,clocks.max.sm,memory.used,memory.total",
      "--format=csv,noheader,nounits",
    ], { stdout: "pipe", stderr: "ignore" });
    if (proc.exitCode !== 0) return [];
    const text = proc.stdout.toString("utf8").trim();
    if (!text) return [];
    const num = (s: string | undefined): number | null => {
      if (!s) return null;
      const t = s.trim();
      if (!t || /^\[?n\/a\]?$/i.test(t)) return null;
      const n = Number.parseFloat(t);
      return Number.isFinite(n) ? n : null;
    };
    return text.split("\n").filter(Boolean).map((line, idx) => {
      const p = line.split(",");
      const vramUsedMB = num(p[8]);
      const vramTotalMB = num(p[9]);
      return {
        id: `nvidia${idx}`,
        index: num(p[0]) ?? idx,
        vendor: "nvidia" as const,
        driver: "nvidia",
        name: (p[1] || "NVIDIA GPU").trim(),
        pciAddress: null,
        deviceId: null,
        usage: num(p[2]),
        temperature: num(p[3]),
        temperatureLabel: "gpu",
        powerDraw: num(p[4]),
        powerLimit: num(p[5]),
        powerLabel: "GPU",
        clockMHz: num(p[6]),
        clockMaxMHz: num(p[7]),
        vramUsedMB: vramUsedMB != null ? Math.round(vramUsedMB) : null,
        vramTotalMB: vramTotalMB != null ? Math.round(vramTotalMB) : null,
        gttUsedMB: null,
        gttTotalMB: null,
        isUnified: vramTotalMB == null,
        carveoutLabel: null,
        processes: [],
      };
    });
  } catch {
    return [];
  }
}

export function aggregateGpuMetrics(devices: GpuDeviceMetrics[]): GpuMetrics {
  if (devices.length === 0) {
    return {
      available: false,
      devices: [],
      usage: null,
      temperature: null,
      powerDraw: null,
      powerLimit: null,
      powerLabel: null,
      clockMHz: null,
      clockMaxMHz: null,
      vramUsedMB: null,
      vramTotalMB: null,
      gttUsedMB: null,
      gttTotalMB: null,
      gpuMemoryUsedMB: null,
      isUnified: false,
      processes: [],
    };
  }
  const maxOf = (vals: (number | null)[]): number | null => {
    const valid = vals.filter((v): v is number => v != null && Number.isFinite(v));
    return valid.length ? Math.max(...valid) : null;
  };
  const sumOf = (vals: (number | null)[]): number | null => {
    const valid = vals.filter((v): v is number => v != null && Number.isFinite(v));
    return valid.length ? Math.round(valid.reduce((a, b) => a + b, 0) * 10) / 10 : null;
  };

  const vramUsedMB = sumOf(devices.map((d) => d.vramUsedMB));
  const vramTotalMB = sumOf(devices.map((d) => d.vramTotalMB));
  const gttUsedMB = sumOf(devices.map((d) => d.gttUsedMB));
  const gttTotalMB = sumOf(devices.map((d) => d.gttTotalMB));
  const gpuMemoryUsedMB =
    vramUsedMB != null || gttUsedMB != null
      ? Math.round((vramUsedMB ?? 0) + (gttUsedMB ?? 0))
      : null;

  const processes = devices
    .flatMap((d) => d.processes)
    .sort((a, b) => b.totalMB - a.totalMB)
    .slice(0, 8);

  return {
    available: true,
    devices,
    usage: maxOf(devices.map((d) => d.usage)),
    temperature: maxOf(devices.map((d) => d.temperature)),
    powerDraw: sumOf(devices.map((d) => d.powerDraw)),
    powerLimit: sumOf(devices.map((d) => d.powerLimit)),
    powerLabel: devices[0]?.powerLabel ?? null,
    clockMHz: maxOf(devices.map((d) => d.clockMHz)),
    clockMaxMHz: maxOf(devices.map((d) => d.clockMaxMHz)),
    vramUsedMB: vramUsedMB != null ? Math.round(vramUsedMB) : null,
    vramTotalMB: vramTotalMB != null ? Math.round(vramTotalMB) : null,
    gttUsedMB: gttUsedMB != null ? Math.round(gttUsedMB) : null,
    gttTotalMB: gttTotalMB != null ? Math.round(gttTotalMB) : null,
    gpuMemoryUsedMB,
    isUnified: devices.every((d) => d.isUnified),
    processes,
  };
}

export class GpuCollector {
  private hasNvidiaChecked = false;
  private hasNvidia = false;

  collect(totalRamMB: number, options?: { includeProcesses?: boolean }): GpuMetrics {
    const amdDevices = collectAmdSysfsGpus({
      totalRamMB,
      includeProcesses: options?.includeProcesses ?? true,
    });
    let nvidiaDevices: GpuDeviceMetrics[] = [];
    if (!this.hasNvidiaChecked) {
      this.hasNvidiaChecked = true;
      nvidiaDevices = collectNvidiaSmiGpus();
      this.hasNvidia = nvidiaDevices.length > 0;
    } else if (this.hasNvidia) {
      nvidiaDevices = collectNvidiaSmiGpus();
    }
    return aggregateGpuMetrics([...nvidiaDevices, ...amdDevices]);
  }
}
