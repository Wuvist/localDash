export type Vendor = "amd" | "nvidia" | "intel" | "unknown";

export interface GpuProcess {
  pid: number;
  name: string;
  vramMB: number;
  gttMB: number;
  totalMB: number;
}

export interface GpuDeviceMetrics {
  id: string;
  index: number;
  vendor: Vendor;
  driver: string;
  name: string;
  pciAddress: string | null;
  deviceId: string | null;
  usage: number | null;
  temperature: number | null;
  temperatureLabel: string | null;
  powerDraw: number | null;
  powerLimit: number | null;
  powerLabel: string | null;
  clockMHz: number | null;
  clockMaxMHz: number | null;
  vramUsedMB: number | null;
  vramTotalMB: number | null;
  gttUsedMB: number | null;
  gttTotalMB: number | null;
  isUnified: boolean;
  carveoutLabel: string | null;
  processes: GpuProcess[];
}

export interface GpuMetrics {
  available: boolean;
  devices: GpuDeviceMetrics[];
  usage: number | null;
  temperature: number | null;
  powerDraw: number | null;
  powerLimit: number | null;
  powerLabel: string | null;
  clockMHz: number | null;
  clockMaxMHz: number | null;
  vramUsedMB: number | null;
  vramTotalMB: number | null;
  gttUsedMB: number | null;
  gttTotalMB: number | null;
  gpuMemoryUsedMB: number | null;
  isUnified: boolean;
  processes: GpuProcess[];
}

export interface CpuMetrics {
  model: string;
  physicalCores: number | null;
  logicalCores: number;
  usage: number;
  perCore: number[];
  loadAvg: [number, number, number];
  freqMHz: number | null;
  freqMaxMHz: number | null;
  temperature: number | null;
  temperatureLabel: string | null;
}

export interface MemoryMetrics {
  memoryModel: "unified" | "discrete";
  totalMB: number;
  availableMB: number;
  usedMB: number;
  buffersCacheMB: number;
  gpuVramUsedMB: number;
  gpuGttUsedMB: number;
  gpuTotalUsedMB: number;
  systemUsedMB: number;
  usedPercent: number;
  oomRisk: "low" | "medium" | "high";
  swapTotalMB: number;
  swapUsedMB: number;
}

export interface FilesystemMetrics {
  device: string;
  fsType: string;
  mount: string;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPercent: number;
}

export interface DiskIoMetrics {
  device: string;
  readBytesPerSec: number;
  writeBytesPerSec: number;
}

export interface StorageMetrics {
  filesystems: FilesystemMetrics[];
  diskIo: DiskIoMetrics[];
}

export interface NetworkInterfaceMetrics {
  name: string;
  ip: string | null;
  operstate: string;
  linkSpeedMbps: number | null;
  rxBytesPerSec: number;
  txBytesPerSec: number;
  rxTotalBytes: number;
  txTotalBytes: number;
  isPrimary: boolean;
}

export interface NetworkMetrics {
  primaryInterface: string | null;
  interfaces: NetworkInterfaceMetrics[];
  totalRxBytesPerSec: number;
  totalTxBytesPerSec: number;
}

export interface SensorReading {
  chip: string;
  label: string;
  value: number;
  unit: "C" | "W" | "MHz";
}

export interface LlmEndpointMetrics {
  port: number;
  url: string;
  online: boolean;
  backend: string | null;
  models: string[];
  activeModel: string | null;
  decodeTps: number | null;
  prefillTps: number | null;
  activeRequests: number | null;
  queuedRequests: number | null;
  kvCachePercent: number | null;
  latencyMs: number | null;
  error: string | null;
}

export interface HealthFinding {
  id: string;
  severity: "warn" | "critical";
  title: string;
  detail: string;
}

export interface ActivityEvent {
  id: number;
  ts: number;
  severity: "info" | "success" | "warn" | "error";
  message: string;
}

export interface HistoryPoint {
  ts: number;
  gpuUsage: number | null;
  gpuTemp: number | null;
  gpuPower: number | null;
  gpuMemUsedMB: number | null;
  cpuUsage: number;
  cpuTemp: number | null;
  memUsedPercent: number;
  netRxBps: number;
  netTxBps: number;
  diskReadBps: number;
  diskWriteBps: number;
  llmDecodeTps: number | null;
}

export interface HostInfo {
  hostname: string;
  osName: string;
  kernel: string;
  arch: string;
  uptimeSeconds: number | null;
  cpuModel: string;
  gpuSummary: string | null;
  totalMemoryGB: number;
}

export interface DashboardSettings {
  pollIntervalMs: number;
  llmPorts: number[];
}

export interface DashboardSnapshot {
  ts: number;
  host: HostInfo;
  settings: DashboardSettings;
  gpu: GpuMetrics;
  cpu: CpuMetrics;
  memory: MemoryMetrics;
  storage: StorageMetrics;
  network: NetworkMetrics;
  sensors: SensorReading[];
  llm: LlmEndpointMetrics[];
  health: HealthFinding[];
  events: ActivityEvent[];
  history: HistoryPoint[];
}
