# local-dash

独立于 `sparkDash` 的轻量级本机硬件与 LLM 实时监控面板，基于 **Bun** 原生运行，**零第三方依赖**，专为当前 **Linux + AMD Strix Halo (UMA 统一内存)** 主机优化，同时兼容通用 Linux（含 NVIDIA fallback）。

## 功能特性

- **AMD `amdgpu` 原生 sysfs / hwmon 采集**（无需安装 ROCm / `amd-smi`，无需 root）：
  - GPU 利用率（`gpu_busy_percent`）、温度（`edge`）、功耗（`PPT`）、实时与最大频率（`sclk` / `pp_dpm_sclk`）
  - 统一内存拆分：**BIOS Carveout VRAM** + **共享 GTT 显存池** + **系统与应用内存** + **可用空间** + **Swap**
  - 活跃 GPU 进程监测（通过 `/proc/*/fdinfo/*` 读取 DRM 显存占用）
- **CPU 与全核负载**：总使用率、32 线程独立负载热条、Load Avg、频率、`k10temp` 温度
- **本机 LLM 端点探针**：自动探测 `llama.cpp` / `vLLM` / `SGLang` / `Ollama` / `LM Studio` 等，展示加载模型、实时 Decode/Prefill tok/s、请求数、KV Cache 占比；支持页面直接增删监控端口并持久化到 `config/settings.json`
- **存储、网络与传感器**：真实挂载分区使用率 + NVMe 实时读写速率；网络接口 IP / 链路速率 / 实时收发速率曲线；全机 `hwmon` 传感器一览 + 健康告警 + 活动日志
- **实时 WebSocket 推送**：支持 1s / 2s / 5s 刷新频率切换、深浅色主题、中英文切换

## 快速启动

```bash
cd local-dash
bun run start
```

默认监听 `http://127.0.0.1:5566`（可通过环境变量 `PORT` / `BIND_HOST` 覆盖）：

```bash
PORT=5566 BIND_HOST=0.0.0.0 bun run start
```

开发模式（热重载）：

```bash
bun run dev
```

运行测试：

```bash
bun test
```
