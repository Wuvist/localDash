import { loadSettings, saveSettings } from "./config.ts";
import { CpuCollector } from "./collectors/cpu.ts";
import { GpuCollector } from "./collectors/gpu.ts";
import { readStaticHostMeta, readUptimeSeconds } from "./collectors/host.ts";
import { LlmProbeManager } from "./collectors/llm.ts";
import { buildMemoryMetrics, readRawMeminfo } from "./collectors/memory.ts";
import { NetworkCollector } from "./collectors/network.ts";
import { collectSensors } from "./collectors/sensors.ts";
import { StorageCollector } from "./collectors/storage.ts";
import { evaluateHealth } from "./health.ts";
import type {
  ActivityEvent,
  DashboardSettings,
  DashboardSnapshot,
  HistoryPoint,
} from "./types.ts";

const MAX_HISTORY_POINTS = 600;
const MAX_EVENTS = 60;

export class LocalMonitor {
  private settings: DashboardSettings;
  private hostMeta = readStaticHostMeta();
  private cpuCollector = new CpuCollector();
  private gpuCollector = new GpuCollector();
  private storageCollector = new StorageCollector();
  private networkCollector = new NetworkCollector();
  private llmProbe = new LlmProbeManager();

  private history: HistoryPoint[] = [];
  private events: ActivityEvent[] = [];
  private nextEventId = 1;
  private prevHealthIds = new Set<string>();
  private prevLlmOnline = new Map<number, boolean>();
  private latestSnapshot: DashboardSnapshot | null = null;
  private listeners = new Set<(snap: DashboardSnapshot) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private tickCount = 0;

  constructor(private settingsPath?: string) {
    this.settings = loadSettings(settingsPath);
  }

  getSettings(): DashboardSettings {
    return {
      pollIntervalMs: this.settings.pollIntervalMs,
      llmPorts: [...this.settings.llmPorts],
    };
  }

  updateSettings(patch: Partial<DashboardSettings>): DashboardSettings {
    const prevInterval = this.settings.pollIntervalMs;
    this.settings = saveSettings(patch, this.settings, this.settingsPath);
    if (this.timer && prevInterval !== this.settings.pollIntervalMs) {
      this.restartTimer();
    }
    void this.pollNow();
    return this.getSettings();
  }

  subscribe(listener: (snap: DashboardSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): DashboardSnapshot | null {
    return this.latestSnapshot;
  }

  start(): void {
    if (this.timer) return;
    this.pushEvent("info", `local-dash started on ${this.hostMeta.hostname}`);
    void this.pollNow();
    this.restartTimer();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private restartTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      void this.pollNow();
    }, this.settings.pollIntervalMs);
  }

  private pushEvent(severity: ActivityEvent["severity"], message: string): void {
    this.events.unshift({
      id: this.nextEventId++,
      ts: Date.now(),
      severity,
      message,
    });
    if (this.events.length > MAX_EVENTS) {
      this.events.length = MAX_EVENTS;
    }
  }

  async pollNow(): Promise<DashboardSnapshot> {
    if (this.polling && this.latestSnapshot) return this.latestSnapshot;
    this.polling = true;
    try {
      const now = Date.now();
      this.tickCount += 1;

      const rawMem = readRawMeminfo();
      // Scan DRM fdinfo processes every 2nd tick to keep CPU overhead tiny
      const includeProcesses = this.tickCount === 1 || this.tickCount % 2 === 0;
      const prevProcesses = this.latestSnapshot?.gpu.processes ?? [];
      const gpu = this.gpuCollector.collect(rawMem.totalMB, { includeProcesses });
      if (!includeProcesses && prevProcesses.length > 0 && gpu.devices.length > 0) {
        gpu.processes = prevProcesses;
        gpu.devices[0].processes = prevProcesses;
      }

      const cpu = this.cpuCollector.collect();
      const memory = buildMemoryMetrics(rawMem, gpu);
      const storage = this.storageCollector.collect(now);
      const network = this.networkCollector.collect(now);
      const sensors = collectSensors();
      const llm = await this.llmProbe.probePorts(this.settings.llmPorts);
      const health = evaluateHealth({ gpu, cpu, memory, storage });

      // Track health transitions
      const nextHealthIds = new Set(health.map((h) => h.id));
      for (const f of health) {
        if (!this.prevHealthIds.has(f.id)) {
          this.pushEvent(f.severity === "critical" ? "error" : "warn", `${f.title}: ${f.detail}`);
        }
      }
      for (const oldId of this.prevHealthIds) {
        if (!nextHealthIds.has(oldId)) {
          this.pushEvent("success", `Resolved: ${oldId}`);
        }
      }
      this.prevHealthIds = nextHealthIds;

      // Track LLM endpoint transitions
      for (const ep of llm) {
        const wasOnline = this.prevLlmOnline.get(ep.port);
        if (wasOnline !== undefined && wasOnline !== ep.online) {
          this.pushEvent(
            ep.online ? "success" : "warn",
            ep.online
              ? `LLM online on :${ep.port} (${ep.backend || "API"}${ep.activeModel ? ` · ${ep.activeModel}` : ""})`
              : `LLM offline on :${ep.port}`,
          );
        }
        this.prevLlmOnline.set(ep.port, ep.online);
      }

      const llmDecodeRates = llm
        .filter((e) => e.online && e.decodeTps != null)
        .map((e) => e.decodeTps as number);
      const totalDecodeTps =
        llmDecodeRates.length > 0
          ? Math.round(llmDecodeRates.reduce((a, b) => a + b, 0) * 10) / 10
          : null;

      const diskReadBps = storage.diskIo.reduce((s, d) => s + d.readBytesPerSec, 0);
      const diskWriteBps = storage.diskIo.reduce((s, d) => s + d.writeBytesPerSec, 0);

      const point: HistoryPoint = {
        ts: now,
        gpuUsage: gpu.usage,
        gpuTemp: gpu.temperature,
        gpuPower: gpu.powerDraw,
        gpuMemUsedMB: gpu.gpuMemoryUsedMB,
        cpuUsage: cpu.usage,
        cpuTemp: cpu.temperature,
        memUsedPercent: memory.usedPercent,
        netRxBps: network.totalRxBytesPerSec,
        netTxBps: network.totalTxBytesPerSec,
        diskReadBps,
        diskWriteBps,
        llmDecodeTps: totalDecodeTps,
      };
      this.history.push(point);
      if (this.history.length > MAX_HISTORY_POINTS) {
        this.history.shift();
      }

      const gpuSummary = gpu.devices.length
        ? gpu.devices.map((d) => d.name).join(" + ")
        : null;

      const snapshot: DashboardSnapshot = {
        ts: now,
        host: {
          ...this.hostMeta,
          uptimeSeconds: readUptimeSeconds(),
          cpuModel: cpu.model,
          gpuSummary,
          totalMemoryGB: Math.round(memory.totalMB / 1024),
        },
        settings: this.getSettings(),
        gpu,
        cpu,
        memory,
        storage,
        network,
        sensors,
        llm,
        health,
        events: [...this.events],
        history: [...this.history],
      };

      this.latestSnapshot = snapshot;
      for (const listener of this.listeners) {
        try {
          listener(snapshot);
        } catch {
          /* ignore subscriber error */
        }
      }
      return snapshot;
    } finally {
      this.polling = false;
    }
  }
}
