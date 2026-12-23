import fs from "node:fs";
import path from "node:path";
import type { CpuMetrics } from "../types.ts";
import { readNumberSafe, readTextSafe } from "./host.ts";

export interface CpuStatSample {
  total: number;
  used: number;
}

export function parseProcStat(raw: string): {
  aggregate: CpuStatSample;
  cores: CpuStatSample[];
} {
  let aggregate: CpuStatSample = { total: 0, used: 0 };
  const cores: CpuStatSample[] = [];
  for (const line of raw.split("\n")) {
    if (!line.startsWith("cpu")) continue;
    const parts = line.trim().split(/\s+/);
    const name = parts[0] ?? "";
    const nums = parts.slice(1).map((v) => Number.parseInt(v, 10) || 0);
    const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = nums;
    const total = user + nice + system + idle + iowait + irq + softirq + steal;
    const used = total - idle - iowait;
    if (name === "cpu") {
      aggregate = { total, used };
    } else if (/^cpu\d+$/.test(name)) {
      cores.push({ total, used });
    }
  }
  return { aggregate, cores };
}

export function calcUsagePercent(prev: CpuStatSample | undefined, cur: CpuStatSample): number {
  if (!prev) return 0;
  const totalDiff = cur.total - prev.total;
  const usedDiff = cur.used - prev.used;
  if (totalDiff <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((usedDiff / totalDiff) * 1000) / 10));
}

export function parseCpuInfo(raw: string | null): {
  model: string;
  physicalCores: number | null;
  logicalCores: number;
} {
  if (!raw) return { model: "Linux CPU", physicalCores: null, logicalCores: 1 };
  const modelMatch = /^model name\s*:\s*(.+)$/m.exec(raw);
  const coresMatch = /^cpu cores\s*:\s*(\d+)$/m.exec(raw);
  const processors = (raw.match(/^processor\s*:/gm) || []).length;
  return {
    model: modelMatch ? modelMatch[1].trim() : "Linux CPU",
    physicalCores: coresMatch ? Number.parseInt(coresMatch[1], 10) : null,
    logicalCores: processors > 0 ? processors : 1,
  };
}

const CPU_TEMP_PRIORITY = ["k10temp", "zenpower", "coretemp", "x86_pkg_temp", "cpu_thermal", "acpitz"];

export function readCpuTemperature(sysRoot = "/sys"): {
  temperature: number | null;
  label: string | null;
} {
  const hwmonDir = path.join(sysRoot, "class", "hwmon");
  const candidates: { chip: string; rank: number; tempC: number }[] = [];
  try {
    for (const entry of fs.readdirSync(hwmonDir)) {
      const dir = path.join(hwmonDir, entry);
      const chip = readTextSafe(path.join(dir, "name"))?.toLowerCase();
      if (!chip) continue;
      const rank = CPU_TEMP_PRIORITY.indexOf(chip);
      if (rank === -1) continue;
      const files = fs.readdirSync(dir).filter((f) => /^temp\d+_input$/.test(f)).sort();
      for (const f of files) {
        const milli = readNumberSafe(path.join(dir, f));
        if (milli != null && milli > 0 && milli < 150_000) {
          candidates.push({ chip, rank, tempC: Math.round((milli / 1000) * 10) / 10 });
          break;
        }
      }
    }
  } catch {
    /* ignore */
  }
  candidates.sort((a, b) => a.rank - b.rank);
  const best = candidates[0];
  return best ? { temperature: best.tempC, label: best.chip } : { temperature: null, label: null };
}

export function readCpuFrequencyMHz(sysRoot = "/sys"): {
  freqMHz: number | null;
  freqMaxMHz: number | null;
} {
  const cpuDir = path.join(sysRoot, "devices", "system", "cpu");
  try {
    const dirs = fs.readdirSync(cpuDir).filter((d) => /^cpu\d+$/.test(d));
    let sum = 0;
    let count = 0;
    let maxKhz = 0;
    for (const d of dirs) {
      const cur = readNumberSafe(path.join(cpuDir, d, "cpufreq", "scaling_cur_freq"));
      if (cur != null && cur > 0) {
        sum += cur;
        count += 1;
      }
      const hi = readNumberSafe(path.join(cpuDir, d, "cpufreq", "cpuinfo_max_freq"));
      if (hi != null && hi > maxKhz) maxKhz = hi;
    }
    return {
      freqMHz: count > 0 ? Math.round(sum / count / 1000) : null,
      freqMaxMHz: maxKhz > 0 ? Math.round(maxKhz / 1000) : null,
    };
  } catch {
    return { freqMHz: null, freqMaxMHz: null };
  }
}

export class CpuCollector {
  private prevAggregate: CpuStatSample | undefined;
  private prevCores: CpuStatSample[] = [];
  private meta: { model: string; physicalCores: number | null; logicalCores: number };

  constructor(private procRoot = "/proc", private sysRoot = "/sys") {
    this.meta = parseCpuInfo(readTextSafe(path.join(this.procRoot, "cpuinfo")));
  }

  getInfo() {
    return this.meta;
  }

  collect(): CpuMetrics {
    const statRaw = readTextSafe(path.join(this.procRoot, "stat")) || "";
    const { aggregate, cores } = parseProcStat(statRaw);
    const usage = calcUsagePercent(this.prevAggregate, aggregate);
    const perCore = cores.map((c, idx) => Math.round(calcUsagePercent(this.prevCores[idx], c)));
    this.prevAggregate = aggregate;
    this.prevCores = cores;

    const loadRaw = readTextSafe(path.join(this.procRoot, "loadavg")) || "";
    const lp = loadRaw.split(/\s+/).map((v) => Number.parseFloat(v));
    const loadAvg: [number, number, number] = [
      Number.isFinite(lp[0]) ? Math.round(lp[0] * 100) / 100 : 0,
      Number.isFinite(lp[1]) ? Math.round(lp[1] * 100) / 100 : 0,
      Number.isFinite(lp[2]) ? Math.round(lp[2] * 100) / 100 : 0,
    ];

    const { freqMHz, freqMaxMHz } = readCpuFrequencyMHz(this.sysRoot);
    const { temperature, label } = readCpuTemperature(this.sysRoot);

    return {
      model: this.meta.model,
      physicalCores: this.meta.physicalCores,
      logicalCores: this.meta.logicalCores,
      usage,
      perCore,
      loadAvg,
      freqMHz,
      freqMaxMHz,
      temperature,
      temperatureLabel: label,
    };
  }
}
