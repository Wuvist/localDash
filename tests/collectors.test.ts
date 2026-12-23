import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { calcUsagePercent, parseCpuInfo, parseProcStat } from "../src/collectors/cpu.ts";
import {
  aggregateGpuMetrics,
  collectAmdSysfsGpus,
  extractApuGpuName,
  parseDrmFdinfoMemory,
  parsePpDpmSclk,
  parseUmaCarveout,
} from "../src/collectors/gpu.ts";
import { parsePrometheusMetrics } from "../src/collectors/llm.ts";
import { buildMemoryMetrics, parseMeminfo } from "../src/collectors/memory.ts";
import { parseProcNetDev } from "../src/collectors/network.ts";
import { parseDfOutput, parseDiskStats } from "../src/collectors/storage.ts";
import { evaluateHealth } from "../src/health.ts";

describe("AMD Strix Halo GPU & Unified Memory collectors", () => {
  test("extractApuGpuName parses Radeon model from cpuinfo", () => {
    const cpuinfo = "processor\t: 0\nmodel name\t: AMD Ryzen AI Max+ PRO 495 w/ Radeon 8065S\n";
    expect(extractApuGpuName(cpuinfo)).toBe("AMD Radeon 8065S");
  });

  test("parsePpDpmSclk extracts current and max clocks", () => {
    const raw = "0: 600Mhz *\n1: 1100Mhz \n2: 3000Mhz \n";
    expect(parsePpDpmSclk(raw)).toEqual({ currentMHz: 600, maxMHz: 3000 });
  });

  test("parseUmaCarveout matches carveout index to label", () => {
    const opts = "0: (512 MB)\n3: Minimum (4 GB)\n7: Medium (48 GB)\n";
    expect(parseUmaCarveout("3", opts)).toBe("Minimum (4 GB)");
  });

  test("parseDrmFdinfoMemory extracts vram and gtt in bytes", () => {
    const raw = [
      "pos:\t0",
      "drm-driver:\tamdgpu",
      "drm-pdev:\t0000:c2:00.0",
      "drm-client-id:\t42",
      "drm-memory-vram:\t512 MiB",
      "drm-memory-gtt:\t12 GiB",
    ].join("\n");
    const parsed = parseDrmFdinfoMemory(raw);
    expect(parsed).toEqual({
      pdev: "0000:c2:00.0",
      vramBytes: 512 * 1024 * 1024,
      gttBytes: 12 * 1024 * 1024 * 1024,
    });
  });

  test("collectAmdSysfsGpus reads sysfs fixture and preserves missing power cap as null", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "local-dash-amd-"));
    try {
      const sysRoot = path.join(tmp, "sys");
      const procRoot = path.join(tmp, "proc");
      const pciDev = path.join(sysRoot, "devices/pci0000:00/0000:c2:00.0");
      const driverDir = path.join(sysRoot, "bus/pci/drivers/amdgpu");
      const hwmonDir = path.join(pciDev, "hwmon/hwmon9");
      const umaDir = path.join(pciDev, "uma");
      const cardDir = path.join(sysRoot, "class/drm/card1");

      fs.mkdirSync(hwmonDir, { recursive: true });
      fs.mkdirSync(umaDir, { recursive: true });
      fs.mkdirSync(driverDir, { recursive: true });
      fs.mkdirSync(cardDir, { recursive: true });
      fs.mkdirSync(procRoot, { recursive: true });

      fs.symlinkSync(pciDev, path.join(cardDir, "device"));
      fs.symlinkSync(driverDir, path.join(pciDev, "driver"));

      fs.writeFileSync(path.join(pciDev, "device"), "0x1586\n");
      fs.writeFileSync(path.join(pciDev, "gpu_busy_percent"), "37\n");
      fs.writeFileSync(path.join(pciDev, "mem_info_vram_total"), String(4 * 1024 ** 3));
      fs.writeFileSync(path.join(pciDev, "mem_info_vram_used"), String(1024 * 1024 ** 2));
      fs.writeFileSync(path.join(pciDev, "mem_info_gtt_total"), String(90 * 1024 ** 3));
      fs.writeFileSync(path.join(pciDev, "mem_info_gtt_used"), String(20 * 1024 ** 3));
      fs.writeFileSync(path.join(pciDev, "pp_dpm_sclk"), "0: 600Mhz\n1: 2400Mhz *\n2: 3000Mhz\n");
      fs.writeFileSync(path.join(umaDir, "carveout"), "3\n");
      fs.writeFileSync(path.join(umaDir, "carveout_options"), "3: Minimum (4 GB)\n");

      fs.writeFileSync(path.join(hwmonDir, "temp1_input"), "56400\n");
      fs.writeFileSync(path.join(hwmonDir, "temp1_label"), "edge\n");
      fs.writeFileSync(path.join(hwmonDir, "power1_average"), "42500000\n");
      fs.writeFileSync(path.join(hwmonDir, "power1_label"), "PPT\n");
      fs.writeFileSync(path.join(hwmonDir, "freq1_input"), "2400000000\n");

      fs.writeFileSync(
        path.join(procRoot, "cpuinfo"),
        "processor\t: 0\nmodel name\t: AMD Ryzen AI Max+ PRO 495 w/ Radeon 8065S\n",
      );

      const devices = collectAmdSysfsGpus({
        sysRoot,
        procRoot,
        totalRamMB: 184320,
        includeProcesses: false,
      });
      expect(devices).toHaveLength(1);
      const d = devices[0];
      expect(d.name).toBe("AMD Radeon 8065S");
      expect(d.usage).toBe(37);
      expect(d.temperature).toBe(56.4);
      expect(d.powerDraw).toBe(42.5);
      expect(d.powerLimit).toBeNull();
      expect(d.powerLabel).toBe("PPT");
      expect(d.clockMHz).toBe(2400);
      expect(d.clockMaxMHz).toBe(3000);
      expect(d.isUnified).toBe(true);
      expect(d.carveoutLabel).toBe("Minimum (4 GB)");

      const agg = aggregateGpuMetrics(devices);
      expect(agg.gpuMemoryUsedMB).toBe(21504);

      const rawMem = parseMeminfo(
        [
          "MemTotal:       188743680 kB",
          "MemAvailable:   160000000 kB",
          "Buffers:          1048576 kB",
          "Cached:           4194304 kB",
          "SReclaimable:      524288 kB",
          "SwapTotal:        8388608 kB",
          "SwapFree:         8388608 kB",
        ].join("\n"),
      );
      const mem = buildMemoryMetrics(rawMem, agg);
      expect(mem.memoryModel).toBe("unified");
      expect(mem.totalMB).toBe(rawMem.totalMB + 4096);
      expect(mem.gpuVramUsedMB).toBe(1024);
      expect(mem.gpuGttUsedMB).toBe(20480);
      expect(mem.gpuTotalUsedMB).toBe(21504);
      expect(mem.oomRisk).toBe("low");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("CPU, Storage, Network, LLM, and Health parsers", () => {
  test("CPU stat delta computes usage percentage", () => {
    const s1 = parseProcStat("cpu  100 0 50 850 0 0 0 0\ncpu0 50 0 25 425 0 0 0 0\n");
    const s2 = parseProcStat("cpu  150 0 75 875 0 0 0 0\ncpu0 80 0 40 430 0 0 0 0\n");
    expect(calcUsagePercent(s1.aggregate, s2.aggregate)).toBe(75);
    expect(calcUsagePercent(s1.cores[0], s2.cores[0])).toBe(90);
    expect(parseCpuInfo("processor : 0\nmodel name : Test CPU\ncpu cores : 16\nprocessor : 1\n")).toEqual({
      model: "Test CPU",
      physicalCores: 16,
      logicalCores: 2,
    });
  });

  test("Storage df & diskstats parsing filters pseudo filesystems", () => {
    const df = [
      "Filesystem Type 1B-blocks Used Available Use% Mounted on",
      "tmpfs tmpfs 1000 100 900 10% /run",
      "/dev/nvme0n1p2 ext4 100000 25000 75000 25% /",
      "efivarfs efivarfs 100 50 50 50% /sys/firmware/efi/efivars",
    ].join("\n");
    const list = parseDfOutput(df);
    expect(list).toHaveLength(1);
    expect(list[0].mount).toBe("/");
    expect(list[0].usedPercent).toBe(25);

    const ds = "259 0 nvme0n1 10 0 200 0 20 0 400 0 0 0 0\n259 1 nvme0n1p1 1 0 10 0 1 0 10 0 0 0 0\n";
    const parsedDs = parseDiskStats(ds);
    expect(parsedDs.size).toBe(1);
    expect(parsedDs.get("nvme0n1")).toEqual({ readSectors: 200, writeSectors: 400 });
  });

  test("Network /proc/net/dev parsing skips loopback and docker bridges", () => {
    const raw = [
      "Inter-|   Receive |  Transmit",
      " face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed",
      "    lo: 100 1 0 0 0 0 0 0 100 1 0 0 0 0 0 0",
      "enp191s0: 5000 10 0 0 0 0 0 0 2500 5 0 0 0 0 0 0",
      "docker0: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0",
    ].join("\n");
    const map = parseProcNetDev(raw);
    expect([...map.keys()]).toEqual(["enp191s0"]);
    expect(map.get("enp191s0")).toEqual({ rxBytes: 5000, txBytes: 2500 });
  });

  test("Prometheus metrics parser extracts llama.cpp & vLLM metrics", () => {
    const llamaText = [
      "llamacpp:tokens_predicted_total 1250",
      "llamacpp:prompt_tokens_total 4000",
      "llamacpp:predicted_tokens_seconds 64.2",
      "llamacpp:requests_processing 2",
      "llamacpp:requests_deferred 1",
      "llamacpp:kv_cache_usage_ratio 0.42",
    ].join("\n");
    const parsed = parsePrometheusMetrics(llamaText);
    expect(parsed.backendHint).toBe("llama.cpp");
    expect(parsed.decodeTokens).toBe(1250);
    expect(parsed.decodeTps).toBe(64.2);
    expect(parsed.activeRequests).toBe(2);
    expect(parsed.queuedRequests).toBe(1);
    expect(parsed.kvCachePercent).toBe(42);
  });

  test("Health evaluator flags hot GPU and tight disk space", () => {
    const findings = evaluateHealth({
      gpu: {
        available: true,
        devices: [],
        usage: 99,
        temperature: 93.2,
        powerDraw: 110,
        powerLimit: null,
        powerLabel: "PPT",
        clockMHz: 2900,
        clockMaxMHz: 3000,
        vramUsedMB: 4000,
        vramTotalMB: 4096,
        gttUsedMB: 20000,
        gttTotalMB: 92000,
        gpuMemoryUsedMB: 24000,
        isUnified: true,
        processes: [],
      },
      cpu: {
        model: "Test",
        physicalCores: 16,
        logicalCores: 32,
        usage: 50,
        perCore: [],
        loadAvg: [1, 1, 1],
        freqMHz: 3000,
        freqMaxMHz: 5000,
        temperature: 65,
        temperatureLabel: "k10temp",
      },
      memory: {
        memoryModel: "unified",
        totalMB: 184320,
        availableMB: 150000,
        usedMB: 34320,
        buffersCacheMB: 4000,
        gpuVramUsedMB: 4000,
        gpuGttUsedMB: 20000,
        gpuTotalUsedMB: 24000,
        systemUsedMB: 10320,
        usedPercent: 18.6,
        oomRisk: "low",
        swapTotalMB: 8192,
        swapUsedMB: 0,
      },
      storage: {
        filesystems: [
          {
            device: "/dev/nvme0n1p2",
            fsType: "ext4",
            mount: "/",
            totalBytes: 100 * 1024 ** 3,
            usedBytes: 96 * 1024 ** 3,
            availableBytes: 4 * 1024 ** 3,
            usedPercent: 96,
          },
        ],
        diskIo: [],
      },
    });
    expect(findings.map((f) => f.id)).toEqual(["gpu-temp", "disk-/"]);
    expect(findings.every((f) => f.severity === "critical")).toBe(true);
  });
});
