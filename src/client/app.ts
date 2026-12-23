import type { DashboardSnapshot, HistoryPoint } from "../types.ts";

type Lang = "zh" | "en";
type Theme = "dark" | "light";

const TEXT = {
  zh: {
    localBadge: "本机",
    live: "实时连接",
    reconnecting: "重连中…",
    uptime: "运行时间",
    gpuUsage: "GPU 利用率",
    gpuTempPower: "GPU 温度 / 功耗",
    unifiedMem: "统一内存",
    sysMem: "系统内存",
    cpuUsage: "CPU 使用率",
    llmActive: "本机 LLM 服务",
    gpuPanel: "GPU 加速与显存",
    memPanel: "内存构成",
    cpuPanel: "CPU 与核心负载",
    llmPanel: "本机 LLM 端点监控",
    storagePanel: "存储与磁盘 I/O",
    networkPanel: "网络接口与实时速率",
    sensorsPanel: "硬件传感器与活动日志",
    clock: "核心频率",
    carveout: "BIOS 预留显存 (Carveout)",
    gtt: "共享显存池 (GTT)",
    systemApps: "系统与应用",
    available: "可用",
    cache: "页缓存",
    swap: "交换分区 Swap",
    gpuProcs: "活跃 GPU 进程",
    noGpuProcs: "当前无显著 GPU 显存占用进程（或受权限限制不可见）",
    loadAvg: "系统负载",
    freq: "当前频率",
    temp: "温度",
    cores: "核心负载",
    addPort: "添加端口",
    online: "在线",
    offline: "未监听",
    model: "模型",
    noLlmOnline: "暂无运行中的本机 LLM 服务",
    mount: "挂载点",
    type: "类型",
    used: "已用",
    free: "可用",
    diskIo: "磁盘实时读写",
    read: "读取",
    write: "写入",
    iface: "接口",
    ip: "IP 地址",
    speed: "速率",
    rx: "下载",
    tx: "上传",
    sensors: "传感器读数",
    activity: "最近活动",
    unknown: "未知",
    unifiedTag: "UMA 统一内存",
    discreteTag: "独立显存",
    oomLow: "充裕",
    oomMed: "偏高",
    oomHigh: "吃紧",
    procName: "进程",
    portPlaceholder: "端口",
    poll: "刷新",
  },
  en: {
    localBadge: "LOCAL",
    live: "Live",
    reconnecting: "Reconnecting…",
    uptime: "Uptime",
    gpuUsage: "GPU Utilization",
    gpuTempPower: "GPU Temp / Power",
    unifiedMem: "Unified Memory",
    sysMem: "System Memory",
    cpuUsage: "CPU Usage",
    llmActive: "Local LLM Servers",
    gpuPanel: "GPU & Video Memory",
    memPanel: "Memory Composition",
    cpuPanel: "CPU & Per-Core Load",
    llmPanel: "Local LLM Endpoints",
    storagePanel: "Storage & Disk I/O",
    networkPanel: "Network & Throughput",
    sensorsPanel: "Hardware Sensors & Activity",
    clock: "GPU Clock",
    carveout: "BIOS Carveout (VRAM)",
    gtt: "Shared Pool (GTT)",
    systemApps: "System & Apps",
    available: "Available",
    cache: "Page Cache",
    swap: "Swap",
    gpuProcs: "Active GPU Processes",
    noGpuProcs: "No active GPU memory processes detected",
    loadAvg: "Load Avg",
    freq: "Frequency",
    temp: "Temp",
    cores: "Per-Core Load",
    addPort: "Add Port",
    online: "Online",
    offline: "Idle / Offline",
    model: "Model",
    noLlmOnline: "No local LLM servers detected",
    mount: "Mount",
    type: "FS",
    used: "Used",
    free: "Free",
    diskIo: "Live Disk I/O",
    read: "Read",
    write: "Write",
    iface: "Interface",
    ip: "IP Address",
    speed: "Link",
    rx: "RX",
    tx: "TX",
    sensors: "Sensors",
    activity: "Recent Activity",
    unknown: "Unknown",
    unifiedTag: "UMA Unified",
    discreteTag: "Discrete VRAM",
    oomLow: "Healthy",
    oomMed: "Elevated",
    oomHigh: "Tight",
    procName: "Process",
    portPlaceholder: "Port",
    poll: "Poll",
  },
} as const;

let lang: Lang = (localStorage.getItem("local-dash-lang") as Lang) || "zh";
let theme: Theme = (localStorage.getItem("local-dash-theme") as Theme) || "dark";
let wsConnected = false;
let latest: DashboardSnapshot | null = null;
let portInputDraft = "";

document.documentElement.dataset.theme = theme;

function t<K extends keyof typeof TEXT.zh>(key: K): string {
  return TEXT[lang][key];
}

function esc(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtMB(mb: number | null): string {
  if (mb == null || !Number.isFinite(mb)) return "—";
  if (mb >= 1024) return `${(mb / 1024).toFixed(mb >= 10240 ? 1 : 2)} GiB`;
  return `${Math.round(mb)} MiB`;
}

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtRate(bps: number): string {
  return `${fmtBytes(bps)}/s`;
}

function fmtUptime(secs: number | null): string {
  if (secs == null) return "—";
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${secs % 60}s`;
}

function fmtClock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour12: false });
}

interface SeriesSpec {
  label: string;
  color: string;
  values: (number | null)[];
  max?: number;
  fill?: boolean;
}

function renderSvgChart(series: SeriesSpec[], unit = "", fixedMax?: number): string {
  const w = 520;
  const h = 110;
  const padY = 8;
  const count = Math.max(...series.map((s) => s.values.length), 2);
  let yMax = fixedMax ?? 0;
  if (!fixedMax) {
    for (const s of series) {
      for (const v of s.values) {
        if (v != null && v > yMax) yMax = v;
      }
    }
    yMax = yMax <= 0 ? 100 : yMax * 1.15;
  }

  const gridLines = [0.25, 0.5, 0.75]
    .map((f) => {
      const y = padY + (h - padY * 2) * f;
      return `<line x1="0" y1="${y.toFixed(1)}" x2="${w}" y2="${y.toFixed(1)}" stroke="var(--grid)" stroke-width="1" />`;
    })
    .join("");

  const paths = series
    .map((s) => {
      const localMax = s.max ?? yMax;
      const pts: string[] = [];
      const n = s.values.length;
      if (n < 2) return "";
      for (let i = 0; i < n; i++) {
        const val = s.values[i];
        if (val == null) continue;
        const x = (i / Math.max(count - 1, 1)) * w;
        const ratio = Math.min(1, Math.max(0, val / Math.max(localMax, 0.001)));
        const y = h - padY - ratio * (h - padY * 2);
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      if (pts.length < 2) return "";
      const poly = pts.join(" ");
      const firstX = pts[0].split(",")[0];
      const lastX = pts[pts.length - 1].split(",")[0];
      const area = s.fill
        ? `<polygon points="${firstX},${h - padY} ${poly} ${lastX},${h - padY}" fill="${s.color}" fill-opacity="0.14" />`
        : "";
      return `${area}<polyline fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${poly}" />`;
    })
    .join("");

  const legend = series
    .map(
      (s) =>
        `<span class="legend-item"><span class="legend-dot" style="background:${s.color}"></span>${esc(s.label)}</span>`,
    )
    .join("");

  const topLabel = `${fixedMax ?? Math.round(yMax)}${unit}`;

  return `
    <div class="chart-wrap">
      <div class="chart-head">
        <div class="chart-legend">${legend}</div>
        <span class="mono">${esc(topLabel)}</span>
      </div>
      <svg class="spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        ${gridLines}
        ${paths}
      </svg>
    </div>
  `;
}

function sliceRecent(history: HistoryPoint[], maxPoints = 120): HistoryPoint[] {
  return history.length > maxPoints ? history.slice(history.length - maxPoints) : history;
}

function render(snap: DashboardSnapshot): void {
  const app = document.getElementById("app");
  if (!app) return;

  // Preserve port input value/focus across re-renders
  const activeEl = document.activeElement as HTMLElement | null;
  const wasPortFocused = activeEl?.id === "llm-port-input";

  const recent = sliceRecent(snap.history, 120);
  const onlineLlms = snap.llm.filter((e) => e.online);
  const activeDecodeTps = onlineLlms
    .map((e) => e.decodeTps)
    .filter((v): v is number => v != null)
    .reduce((a, b) => a + b, 0);
  const hasDecodeTps = onlineLlms.some((e) => e.decodeTps != null);

  const gpuDev = snap.gpu.devices[0];
  const gpuClockPct =
    snap.gpu.clockMHz != null && snap.gpu.clockMaxMHz
      ? Math.min(100, Math.round((snap.gpu.clockMHz / snap.gpu.clockMaxMHz) * 100))
      : 0;

  const mem = snap.memory;
  const memGpuVramPct = mem.totalMB > 0 ? (mem.gpuVramUsedMB / mem.totalMB) * 100 : 0;
  const memGpuGttPct = mem.totalMB > 0 ? (mem.gpuGttUsedMB / mem.totalMB) * 100 : 0;
  const memSysPct = mem.totalMB > 0 ? (mem.systemUsedMB / mem.totalMB) * 100 : 0;

  const oomClass =
    mem.oomRisk === "high" ? "pill--danger" : mem.oomRisk === "medium" ? "pill--warn" : "pill--ok";
  const oomText =
    mem.oomRisk === "high" ? t("oomHigh") : mem.oomRisk === "medium" ? t("oomMed") : t("oomLow");

  const healthHtml = snap.health.length
    ? `<div class="health-banner">${snap.health
        .map(
          (f) =>
            `<div class="health-chip health-chip--${f.severity}"><strong>${esc(f.title)}</strong><span>${esc(f.detail)}</span></div>`,
        )
        .join("")}</div>`
    : "";

  const gpuProcessesHtml = snap.gpu.processes.length
    ? `<table class="data-table">
        <thead><tr><th>${t("procName")}</th><th class="num-col">PID</th><th class="num-col">VRAM</th><th class="num-col">GTT</th><th class="num-col">${t("used")}</th></tr></thead>
        <tbody>
          ${snap.gpu.processes
            .map(
              (p) =>
                `<tr><td>${esc(p.name)}</td><td class="num-col mono">${p.pid}</td><td class="num-col mono">${fmtMB(p.vramMB)}</td><td class="num-col mono">${fmtMB(p.gttMB)}</td><td class="num-col mono">${fmtMB(p.totalMB)}</td></tr>`,
            )
            .join("")}
        </tbody>
      </table>`
    : `<div class="empty-note">${t("noGpuProcs")}</div>`;

  const coreCellsHtml = snap.cpu.perCore
    .map((pct, i) => {
      const color = pct >= 85 ? "var(--danger)" : pct >= 60 ? "var(--warning)" : "var(--info)";
      return `<div class="core-cell">
        <div class="core-cell__top mono"><span>C${i}</span><span>${pct}%</span></div>
        <div class="core-bar"><div class="core-bar__fill" style="width:${pct}%;background:${color}"></div></div>
      </div>`;
    })
    .join("");

  const llmCardsHtml = snap.llm
    .map((ep) => {
      const statusPill = ep.online
        ? `<span class="pill pill--ok">${esc(ep.backend || t("online"))}</span>`
        : `<span class="pill">${t("offline")}</span>`;
      const details = ep.online
        ? `<div style="font-size:12px;color:var(--text-strong);font-weight:600;word-break:break-all">${esc(ep.activeModel || "—")}</div>
           <div class="mono" style="font-size:11px;color:var(--muted);display:flex;flex-wrap:wrap;gap:10px">
             ${ep.decodeTps != null ? `<span>Dec ${ep.decodeTps} tok/s</span>` : ""}
             ${ep.prefillTps != null ? `<span>Pre ${ep.prefillTps} tok/s</span>` : ""}
             ${ep.activeRequests != null ? `<span>Req ${ep.activeRequests}${ep.queuedRequests ? ` (+${ep.queuedRequests}q)` : ""}</span>` : ""}
             ${ep.kvCachePercent != null ? `<span>KV ${ep.kvCachePercent}%</span>` : ""}
             ${ep.latencyMs != null ? `<span>${ep.latencyMs}ms</span>` : ""}
           </div>`
        : `<div class="mono" style="font-size:11px;color:var(--faint)">127.0.0.1:${ep.port}</div>`;
      return `<div class="llm-card ${ep.online ? "llm-card--online" : ""}">
        <div class="llm-card__head">
          <span class="mono" style="font-weight:700;color:var(--text-strong)">:${ep.port}</span>
          <div style="display:flex;align-items:center;gap:4px">
            ${statusPill}
            <button class="btn btn--ghost" data-remove-port="${ep.port}" title="Remove">×</button>
          </div>
        </div>
        ${details}
      </div>`;
    })
    .join("");

  const fsRowsHtml = snap.storage.filesystems
    .map((f) => {
      const barColor =
        f.usedPercent >= 95 ? "var(--danger)" : f.usedPercent >= 85 ? "var(--warning)" : "var(--cyan)";
      return `<tr>
        <td>
          <div class="mono" style="font-weight:600;color:var(--text-strong)">${esc(f.mount)}</div>
          <div class="mono" style="font-size:11px;color:var(--faint)">${esc(f.device)} · ${esc(f.fsType)}</div>
        </td>
        <td style="width:36%">
          <div class="bar-track"><div class="bar-seg" style="width:${f.usedPercent}%;background:${barColor}"></div></div>
        </td>
        <td class="num-col mono">${fmtBytes(f.usedBytes)} / ${fmtBytes(f.totalBytes)}</td>
        <td class="num-col mono">${f.usedPercent}%</td>
      </tr>`;
    })
    .join("");

  const diskIoHtml = snap.storage.diskIo.length
    ? `<div class="metric-row">${snap.storage.diskIo
        .map(
          (d) => `<div class="metric-box">
            <div class="metric-box__label mono">${esc(d.device)}</div>
            <div class="metric-box__val mono" style="font-size:14px">R ${fmtRate(d.readBytesPerSec)}</div>
            <div class="metric-box__sub mono">W ${fmtRate(d.writeBytesPerSec)}</div>
          </div>`,
        )
        .join("")}</div>`
    : "";

  const netRowsHtml = snap.network.interfaces
    .map(
      (i) => `<tr>
        <td>
          <span class="mono" style="font-weight:600;color:var(--text-strong)">${esc(i.name)}</span>
          ${i.isPrimary ? `<span class="pill pill--accent" style="margin-left:6px">default</span>` : ""}
        </td>
        <td class="mono">${esc(i.ip || "—")}</td>
        <td class="mono">${i.linkSpeedMbps ? `${i.linkSpeedMbps >= 1000 ? `${i.linkSpeedMbps / 1000} Gb/s` : `${i.linkSpeedMbps} Mb/s`}` : i.operstate}</td>
        <td class="num-col mono" style="color:var(--success)">↓ ${fmtRate(i.rxBytesPerSec)}</td>
        <td class="num-col mono" style="color:var(--info)">↑ ${fmtRate(i.txBytesPerSec)}</td>
      </tr>`,
    )
    .join("");

  const sensorsHtml = snap.sensors
    .map(
      (s) => `<div class="sensor-item">
        <div style="min-width:0">
          <div style="font-weight:600;font-size:12px">${esc(s.chip)}</div>
          <div class="sensor-chip">${esc(s.label)}</div>
        </div>
        <span class="mono" style="font-weight:700;color:${s.unit === "C" && s.value >= 80 ? "var(--warning)" : "var(--text-strong)"}">${s.value}${s.unit === "C" ? " °C" : ` ${s.unit}`}</span>
      </div>`,
    )
    .join("");

  const eventsHtml = snap.events
    .slice(0, 20)
    .map((e) => {
      const badgeColor =
        e.severity === "error"
          ? "var(--danger)"
          : e.severity === "warn"
            ? "var(--warning)"
            : e.severity === "success"
              ? "var(--success)"
              : "var(--info)";
      return `<div class="event-row">
        <span class="dot" style="background:${badgeColor};margin-top:4px;flex-shrink:0"></span>
        <span class="event-time mono">${fmtClock(e.ts)}</span>
        <span>${esc(e.message)}</span>
      </div>`;
    })
    .join("");

  const vramPct =
    snap.gpu.vramTotalMB && snap.gpu.vramUsedMB != null
      ? Math.min(100, Math.round((snap.gpu.vramUsedMB / snap.gpu.vramTotalMB) * 100))
      : 0;
  const gttPct =
    snap.gpu.gttTotalMB && snap.gpu.gttUsedMB != null
      ? Math.min(100, Math.round((snap.gpu.gttUsedMB / snap.gpu.gttTotalMB) * 100))
      : 0;

  app.innerHTML = `
    <header class="topbar">
      <div class="topbar-left">
        <div class="brand-mark">⚡</div>
        <div style="min-width:0">
          <div class="host-title-row">
            <h1 class="host-name">${esc(snap.host.hostname)}</h1>
            <span class="pill pill--accent">${t("localBadge")}</span>
            <span class="pill ${wsConnected ? "pill--ok" : "pill--danger"}">
              <span class="dot ${wsConnected ? "dot--live" : "dot--offline"}"></span>
              ${wsConnected ? t("live") : t("reconnecting")}
            </span>
            <span class="pill mono">${t("uptime")} ${fmtUptime(snap.host.uptimeSeconds)}</span>
          </div>
          <div class="host-sub">
            ${esc(snap.host.cpuModel)} · ${esc(snap.host.gpuSummary || "No GPU")} · ${snap.host.totalMemoryGB} GiB · ${esc(snap.host.osName)} (${esc(snap.host.kernel)})
          </div>
        </div>
      </div>

      <div class="topbar-controls">
        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--muted)">
          ${t("poll")}
          <select id="poll-select" class="select-input mono">
            <option value="1000" ${snap.settings.pollIntervalMs === 1000 ? "selected" : ""}>1s</option>
            <option value="2000" ${snap.settings.pollIntervalMs === 2000 ? "selected" : ""}>2s</option>
            <option value="5000" ${snap.settings.pollIntervalMs === 5000 ? "selected" : ""}>5s</option>
          </select>
        </label>
        <button id="lang-btn" class="btn">${lang === "zh" ? "EN" : "中文"}</button>
        <button id="theme-btn" class="btn">${theme === "dark" ? "☀ Light" : "☾ Dark"}</button>
      </div>
    </header>

    ${healthHtml}

    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">${t("gpuUsage")}</div>
        <div class="kpi-value mono">${snap.gpu.usage != null ? `${snap.gpu.usage}%` : "—"}</div>
        <div class="kpi-sub mono">${snap.gpu.clockMHz != null ? `${snap.gpu.clockMHz} / ${snap.gpu.clockMaxMHz ?? "?"} MHz` : esc(gpuDev?.name || t("unknown"))}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${t("gpuTempPower")}</div>
        <div class="kpi-value mono">${snap.gpu.temperature != null ? `${snap.gpu.temperature.toFixed(1)}°C` : "—"}</div>
        <div class="kpi-sub mono">${snap.gpu.powerDraw != null ? `${snap.gpu.powerDraw.toFixed(1)} W${snap.gpu.powerLabel ? ` (${snap.gpu.powerLabel})` : ""}${snap.gpu.powerLimit ? ` / ${snap.gpu.powerLimit}W` : ""}` : t("unknown")}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${mem.memoryModel === "unified" ? t("unifiedMem") : t("sysMem")}</div>
        <div class="kpi-value mono">${mem.usedPercent.toFixed(1)}%</div>
        <div class="kpi-sub mono">${fmtMB(mem.usedMB)} / ${fmtMB(mem.totalMB)} · ${t("free")} ${fmtMB(mem.availableMB)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${t("cpuUsage")}</div>
        <div class="kpi-value mono">${snap.cpu.usage.toFixed(1)}%</div>
        <div class="kpi-sub mono">${snap.cpu.temperature != null ? `${snap.cpu.temperature.toFixed(1)}°C (${snap.cpu.temperatureLabel})` : ""} · Load ${snap.cpu.loadAvg[0].toFixed(2)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">${t("llmActive")}</div>
        <div class="kpi-value mono">${onlineLlms.length} <span style="font-size:14px;color:var(--muted)">/ ${snap.llm.length}</span></div>
        <div class="kpi-sub mono">${onlineLlms.length > 0 ? (hasDecodeTps ? `${activeDecodeTps.toFixed(1)} tok/s · ${esc(onlineLlms[0].activeModel || onlineLlms[0].backend || "")}` : esc(onlineLlms[0].activeModel || onlineLlms[0].backend || "")) : t("noLlmOnline")}</div>
      </div>
    </section>

    <main class="panel-grid">
      <!-- GPU Panel -->
      <section class="panel span-7">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">
              ${t("gpuPanel")}
              <span class="pill ${snap.gpu.isUnified ? "pill--accent" : ""}">${snap.gpu.isUnified ? t("unifiedTag") : t("discreteTag")}</span>
            </h2>
            <div class="panel-subtitle">${esc(gpuDev?.name || t("unknown"))}${gpuDev?.pciAddress ? ` · ${esc(gpuDev.pciAddress)}` : ""}${gpuDev?.carveoutLabel ? ` · UMA ${esc(gpuDev.carveoutLabel)}` : ""}</div>
          </div>
          <span class="pill mono">${esc(gpuDev?.driver || "—")}</span>
        </div>

        <div class="metric-row">
          <div class="metric-box">
            <div class="metric-box__label">${t("gpuUsage")}</div>
            <div class="metric-box__val mono">${snap.gpu.usage != null ? `${snap.gpu.usage}%` : "—"}</div>
            <div class="metric-box__sub">gpu_busy_percent</div>
          </div>
          <div class="metric-box">
            <div class="metric-box__label">${t("temp")}</div>
            <div class="metric-box__val mono">${snap.gpu.temperature != null ? `${snap.gpu.temperature.toFixed(1)} °C` : "—"}</div>
            <div class="metric-box__sub">${esc(gpuDev?.temperatureLabel || "edge")}</div>
          </div>
          <div class="metric-box">
            <div class="metric-box__label">Power (${esc(snap.gpu.powerLabel || "GPU")})</div>
            <div class="metric-box__val mono">${snap.gpu.powerDraw != null ? `${snap.gpu.powerDraw.toFixed(1)} W` : "—"}</div>
            <div class="metric-box__sub">${snap.gpu.powerLimit != null ? `Cap ${snap.gpu.powerLimit} W` : "No cap exposed"}</div>
          </div>
          <div class="metric-box">
            <div class="metric-box__label">${t("clock")}</div>
            <div class="metric-box__val mono">${snap.gpu.clockMHz != null ? `${snap.gpu.clockMHz} MHz` : "—"}</div>
            <div class="metric-box__sub mono">${snap.gpu.clockMaxMHz ? `Max ${snap.gpu.clockMaxMHz} MHz (${gpuClockPct}%)` : "sclk"}</div>
          </div>
        </div>

        ${renderSvgChart(
          [
            { label: "GPU %", color: "var(--accent)", values: recent.map((p) => p.gpuUsage), max: 100, fill: true },
            { label: "Temp °C", color: "var(--danger)", values: recent.map((p) => p.gpuTemp), max: 100 },
            { label: "Power W", color: "var(--cyan)", values: recent.map((p) => p.gpuPower), max: 140 },
          ],
          "",
          100,
        )}

        <div style="display:grid;gap:10px">
          <div>
            <div class="bar-label-row">
              <span>${t("carveout")}</span>
              <span class="mono">${fmtMB(snap.gpu.vramUsedMB)} / ${fmtMB(snap.gpu.vramTotalMB)} (${vramPct}%)</span>
            </div>
            <div class="bar-track"><div class="bar-seg" style="width:${vramPct}%;background:var(--cyan)"></div></div>
          </div>
          ${
            snap.gpu.gttTotalMB != null
              ? `<div>
                  <div class="bar-label-row">
                    <span>${t("gtt")}</span>
                    <span class="mono">${fmtMB(snap.gpu.gttUsedMB)} / ${fmtMB(snap.gpu.gttTotalMB)} (${gttPct}%)</span>
                  </div>
                  <div class="bar-track"><div class="bar-seg" style="width:${gttPct}%;background:var(--violet)"></div></div>
                </div>`
              : ""
          }
        </div>

        <div>
          <div class="panel-subtitle" style="margin-bottom:6px;font-weight:600">${t("gpuProcs")}</div>
          ${gpuProcessesHtml}
        </div>
      </section>

      <!-- Unified Memory Panel -->
      <section class="panel span-5">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">${mem.memoryModel === "unified" ? t("unifiedMem") : t("sysMem")}</h2>
            <div class="panel-subtitle">${t("memPanel")} · ${fmtMB(mem.totalMB)}</div>
          </div>
          <span class="pill ${oomClass}">${oomText}</span>
        </div>

        <div>
          <div class="bar-label-row">
            <span style="font-weight:600">${fmtMB(mem.usedMB)} ${t("used")}</span>
            <span class="mono">${fmtMB(mem.availableMB)} ${t("available")}</span>
          </div>
          <div class="bar-track bar-track--lg">
            <div class="bar-seg" style="width:${memGpuVramPct.toFixed(2)}%;background:var(--cyan)" title="GPU VRAM"></div>
            <div class="bar-seg" style="width:${memGpuGttPct.toFixed(2)}%;background:var(--accent)" title="GPU GTT"></div>
            <div class="bar-seg" style="width:${memSysPct.toFixed(2)}%;background:var(--violet)" title="System"></div>
          </div>
          <div class="chart-legend" style="margin-top:8px">
            <span class="legend-item"><span class="legend-dot" style="background:var(--cyan)"></span>GPU VRAM ${fmtMB(mem.gpuVramUsedMB)}</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--accent)"></span>GPU GTT ${fmtMB(mem.gpuGttUsedMB)}</span>
            <span class="legend-item"><span class="legend-dot" style="background:var(--violet)"></span>${t("systemApps")} ${fmtMB(mem.systemUsedMB)}</span>
          </div>
        </div>

        <div class="metric-row">
          <div class="metric-box">
            <div class="metric-box__label">GPU Total</div>
            <div class="metric-box__val mono">${fmtMB(mem.gpuTotalUsedMB)}</div>
            <div class="metric-box__sub">VRAM + GTT</div>
          </div>
          <div class="metric-box">
            <div class="metric-box__label">${t("cache")}</div>
            <div class="metric-box__val mono">${fmtMB(mem.buffersCacheMB)}</div>
            <div class="metric-box__sub">Buffers + Cached</div>
          </div>
          <div class="metric-box">
            <div class="metric-box__label">${t("swap")}</div>
            <div class="metric-box__val mono">${fmtMB(mem.swapUsedMB)}</div>
            <div class="metric-box__sub">/ ${fmtMB(mem.swapTotalMB)}</div>
          </div>
        </div>

        ${renderSvgChart(
          [
            { label: "RAM %", color: "var(--violet)", values: recent.map((p) => p.memUsedPercent), max: 100, fill: true },
          ],
          "%",
          100,
        )}
      </section>

      <!-- CPU Panel -->
      <section class="panel span-6">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">${t("cpuPanel")}</h2>
            <div class="panel-subtitle">${esc(snap.cpu.model)} (${snap.cpu.physicalCores ?? "?"}C / ${snap.cpu.logicalCores}T)</div>
          </div>
          <span class="pill mono">${snap.cpu.usage.toFixed(1)}%</span>
        </div>

        <div class="metric-row">
          <div class="metric-box">
            <div class="metric-box__label">${t("loadAvg")}</div>
            <div class="metric-box__val mono" style="font-size:14px">${snap.cpu.loadAvg.map((v) => v.toFixed(2)).join(" · ")}</div>
            <div class="metric-box__sub">1m · 5m · 15m</div>
          </div>
          <div class="metric-box">
            <div class="metric-box__label">${t("freq")}</div>
            <div class="metric-box__val mono">${snap.cpu.freqMHz != null ? `${snap.cpu.freqMHz} MHz` : "—"}</div>
            <div class="metric-box__sub">${snap.cpu.freqMaxMHz ? `Max ${snap.cpu.freqMaxMHz} MHz` : ""}</div>
          </div>
          <div class="metric-box">
            <div class="metric-box__label">${t("temp")}</div>
            <div class="metric-box__val mono">${snap.cpu.temperature != null ? `${snap.cpu.temperature.toFixed(1)} °C` : "—"}</div>
            <div class="metric-box__sub">${esc(snap.cpu.temperatureLabel || "—")}</div>
          </div>
        </div>

        ${renderSvgChart(
          [
            { label: "CPU %", color: "var(--info)", values: recent.map((p) => p.cpuUsage), max: 100, fill: true },
            { label: "Temp °C", color: "var(--warning)", values: recent.map((p) => p.cpuTemp), max: 100 },
          ],
          "",
          100,
        )}

        <div>
          <div class="panel-subtitle" style="margin-bottom:6px;font-weight:600">${t("cores")} (${snap.cpu.perCore.length})</div>
          <div class="core-grid">${coreCellsHtml}</div>
        </div>
      </section>

      <!-- Local LLM Panel -->
      <section class="panel span-6">
        <div class="panel-header">
          <div>
            <h2 class="panel-title">${t("llmPanel")}</h2>
            <div class="panel-subtitle">llama.cpp · vLLM · SGLang · Ollama · LM Studio (127.0.0.1)</div>
          </div>
          <form id="llm-port-form" class="llm-controls">
            <input id="llm-port-input" class="text-input mono" type="number" min="1" max="65535" placeholder="${t("portPlaceholder")}" value="${esc(portInputDraft)}" />
            <button type="submit" class="btn btn--accent">+ ${t("addPort")}</button>
          </form>
        </div>

        <div class="preset-row">
          <button class="btn preset-btn mono" data-preset-port="8080">llama.cpp :8080</button>
          <button class="btn preset-btn mono" data-preset-port="8000">vLLM :8000</button>
          <button class="btn preset-btn mono" data-preset-port="11434">Ollama :11434</button>
          <button class="btn preset-btn mono" data-preset-port="1234">LM Studio :1234</button>
          <button class="btn preset-btn mono" data-preset-port="8888">Custom :8888</button>
        </div>

        <div class="llm-list">${llmCardsHtml}</div>
      </section>

      <!-- Storage Panel -->
      <section class="panel span-6">
        <div class="panel-header">
          <h2 class="panel-title">${t("storagePanel")}</h2>
          <span class="panel-subtitle">${snap.storage.filesystems.length} mounts</span>
        </div>
        <table class="data-table">
          <thead><tr><th>${t("mount")}</th><th></th><th class="num-col">${t("used")}</th><th class="num-col">%</th></tr></thead>
          <tbody>${fsRowsHtml}</tbody>
        </table>
        ${diskIoHtml}
      </section>

      <!-- Network Panel -->
      <section class="panel span-6">
        <div class="panel-header">
          <h2 class="panel-title">${t("networkPanel")}</h2>
          <span class="mono" style="font-size:12px;color:var(--muted)">
            ↓ ${fmtRate(snap.network.totalRxBytesPerSec)} · ↑ ${fmtRate(snap.network.totalTxBytesPerSec)}
          </span>
        </div>
        ${renderSvgChart(
          [
            { label: `${t("rx")} (KB/s)`, color: "var(--success)", values: recent.map((p) => p.netRxBps / 1024), fill: true },
            { label: `${t("tx")} (KB/s)`, color: "var(--info)", values: recent.map((p) => p.netTxBps / 1024) },
          ],
          " KB/s",
        )}
        <table class="data-table">
          <thead><tr><th>${t("iface")}</th><th>${t("ip")}</th><th>${t("speed")}</th><th class="num-col">${t("rx")}</th><th class="num-col">${t("tx")}</th></tr></thead>
          <tbody>${netRowsHtml}</tbody>
        </table>
      </section>

      <!-- Sensors & Activity Panel -->
      <section class="panel span-12">
        <div class="panel-header">
          <h2 class="panel-title">${t("sensorsPanel")}</h2>
          <span class="panel-subtitle mono">${fmtClock(snap.ts)}</span>
        </div>
        <div class="panel-grid" style="gap:16px">
          <div class="span-7">
            <div class="panel-subtitle" style="margin-bottom:8px;font-weight:600">${t("sensors")}</div>
            <div class="sensor-grid">${sensorsHtml}</div>
          </div>
          <div class="span-5">
            <div class="panel-subtitle" style="margin-bottom:8px;font-weight:600">${t("activity")}</div>
            <div class="event-list">${eventsHtml}</div>
          </div>
        </div>
      </section>
    </main>
  `;

  wireInteractions();

  if (wasPortFocused) {
    const input = document.getElementById("llm-port-input") as HTMLInputElement | null;
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }
}

function wireInteractions(): void {
  document.getElementById("lang-btn")?.addEventListener("click", () => {
    lang = lang === "zh" ? "en" : "zh";
    localStorage.setItem("local-dash-lang", lang);
    if (latest) render(latest);
  });

  document.getElementById("theme-btn")?.addEventListener("click", () => {
    theme = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("local-dash-theme", theme);
    if (latest) render(latest);
  });

  document.getElementById("poll-select")?.addEventListener("change", async (e) => {
    const val = Number.parseInt((e.target as HTMLSelectElement).value, 10);
    await fetch("/api/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pollIntervalMs: val }),
    });
  });

  const portInput = document.getElementById("llm-port-input") as HTMLInputElement | null;
  portInput?.addEventListener("input", () => {
    portInputDraft = portInput.value;
  });

  document.getElementById("llm-port-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const port = Number.parseInt(portInputDraft, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return;
    portInputDraft = "";
    await fetch("/api/llm/ports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ port }),
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-preset-port]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const port = Number.parseInt(btn.dataset.presetPort || "", 10);
      if (!Number.isInteger(port)) return;
      await fetch("/api/llm/ports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ port }),
      });
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-remove-port]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const port = Number.parseInt(btn.dataset.removePort || "", 10);
      if (!Number.isInteger(port)) return;
      await fetch(`/api/llm/ports/${port}`, { method: "DELETE" });
    });
  });
}

function connectWs(): void {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(`${proto}//${location.host}/ws`);

  ws.addEventListener("open", () => {
    wsConnected = true;
    if (latest) render(latest);
  });

  ws.addEventListener("message", (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as { type?: string; data?: DashboardSnapshot };
      if (msg.type === "snapshot" && msg.data) {
        latest = msg.data;
        render(latest);
      }
    } catch {
      /* ignore malformed frame */
    }
  });

  ws.addEventListener("close", () => {
    wsConnected = false;
    if (latest) render(latest);
    setTimeout(connectWs, 2000);
  });
}

async function boot(): Promise<void> {
  try {
    const res = await fetch("/api/snapshot");
    if (res.ok) {
      latest = (await res.json()) as DashboardSnapshot;
      render(latest);
    }
  } catch {
    /* ws will populate */
  }
  connectWs();
}

void boot();
