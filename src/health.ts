import type {
  CpuMetrics,
  GpuMetrics,
  HealthFinding,
  MemoryMetrics,
  StorageMetrics,
} from "./types.ts";

export function evaluateHealth(input: {
  gpu: GpuMetrics;
  cpu: CpuMetrics;
  memory: MemoryMetrics;
  storage: StorageMetrics;
}): HealthFinding[] {
  const findings: HealthFinding[] = [];

  if (input.gpu.temperature != null) {
    if (input.gpu.temperature >= 92) {
      findings.push({
        id: "gpu-temp",
        severity: "critical",
        title: "GPU temperature critical",
        detail: `GPU edge at ${input.gpu.temperature.toFixed(1)} °C (≥ 92 °C)`,
      });
    } else if (input.gpu.temperature >= 84) {
      findings.push({
        id: "gpu-temp",
        severity: "warn",
        title: "GPU running hot",
        detail: `GPU edge at ${input.gpu.temperature.toFixed(1)} °C (≥ 84 °C)`,
      });
    }
  }

  if (input.cpu.temperature != null) {
    if (input.cpu.temperature >= 95) {
      findings.push({
        id: "cpu-temp",
        severity: "critical",
        title: "CPU temperature critical",
        detail: `${input.cpu.temperatureLabel || "CPU"} at ${input.cpu.temperature.toFixed(1)} °C`,
      });
    } else if (input.cpu.temperature >= 85) {
      findings.push({
        id: "cpu-temp",
        severity: "warn",
        title: "CPU running warm",
        detail: `${input.cpu.temperatureLabel || "CPU"} at ${input.cpu.temperature.toFixed(1)} °C`,
      });
    }
  }

  if (input.memory.oomRisk === "high") {
    findings.push({
      id: "memory-low",
      severity: "critical",
      title: "Available memory critically low",
      detail: `Only ${(input.memory.availableMB / 1024).toFixed(1)} GiB free (${input.memory.usedPercent}% used)`,
    });
  } else if (input.memory.oomRisk === "medium") {
    findings.push({
      id: "memory-low",
      severity: "warn",
      title: "Memory usage elevated",
      detail: `${(input.memory.availableMB / 1024).toFixed(1)} GiB free (${input.memory.usedPercent}% used)`,
    });
  }

  for (const fsItem of input.storage.filesystems) {
    if (fsItem.usedPercent >= 95) {
      findings.push({
        id: `disk-${fsItem.mount}`,
        severity: "critical",
        title: `Disk nearly full (${fsItem.mount})`,
        detail: `${fsItem.usedPercent}% used (${(fsItem.availableBytes / 1024 ** 3).toFixed(1)} GiB free)`,
      });
    } else if (fsItem.usedPercent >= 85) {
      findings.push({
        id: `disk-${fsItem.mount}`,
        severity: "warn",
        title: `Disk space low (${fsItem.mount})`,
        detail: `${fsItem.usedPercent}% used (${(fsItem.availableBytes / 1024 ** 3).toFixed(1)} GiB free)`,
      });
    }
  }

  return findings;
}
