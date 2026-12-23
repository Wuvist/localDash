import type { LlmEndpointMetrics } from "../types.ts";

interface CounterBaseline {
  ts: number;
  decodeTokens?: number;
  prefillTokens?: number;
}

export interface ParsedPromMetrics {
  backendHint: string | null;
  decodeTokens: number | null;
  prefillTokens: number | null;
  decodeTps: number | null;
  prefillTps: number | null;
  activeRequests: number | null;
  queuedRequests: number | null;
  kvCachePercent: number | null;
}

/** Parse Prometheus text exposition from llama.cpp, vLLM, or SGLang. */
export function parsePrometheusMetrics(text: string): ParsedPromMetrics {
  const sumMetric = (name: string): number | null => {
    const re = new RegExp(`^${name}(?:\\{[^}]*\\})?\\s+([+-]?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)`, "gm");
    let found = false;
    let total = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const n = Number.parseFloat(m[1]);
      if (Number.isFinite(n)) {
        total += n;
        found = true;
      }
    }
    return found ? total : null;
  };

  let backendHint: string | null = null;
  if (/^llamacpp:/m.test(text)) backendHint = "llama.cpp";
  else if (/^vllm:/m.test(text)) backendHint = "vLLM";
  else if (/^sglang:/m.test(text)) backendHint = "SGLang";

  const decodeTokens =
    sumMetric("llamacpp:tokens_predicted_total") ??
    sumMetric("vllm:generation_tokens_total") ??
    sumMetric("sglang:generation_tokens_total");

  const prefillTokens =
    sumMetric("llamacpp:prompt_tokens_total") ??
    sumMetric("vllm:prompt_tokens_total") ??
    sumMetric("sglang:prompt_tokens_total");

  const decodeTps =
    sumMetric("llamacpp:predicted_tokens_seconds") ??
    sumMetric("sglang:gen_throughput");

  const prefillTps = sumMetric("llamacpp:prompt_tokens_seconds");

  const activeRequests =
    sumMetric("llamacpp:requests_processing") ??
    sumMetric("vllm:num_requests_running") ??
    sumMetric("sglang:num_running_reqs");

  const queuedRequests =
    sumMetric("llamacpp:requests_deferred") ??
    sumMetric("vllm:num_requests_waiting") ??
    sumMetric("sglang:num_queue_reqs");

  const kvRaw =
    sumMetric("vllm:gpu_cache_usage_perc") ??
    sumMetric("vllm:kv_cache_usage_perc") ??
    sumMetric("sglang:token_usage") ??
    sumMetric("llamacpp:kv_cache_usage_ratio");

  let kvCachePercent: number | null = null;
  if (kvRaw != null) {
    kvCachePercent = Math.min(100, Math.max(0, Math.round((kvRaw <= 1 ? kvRaw * 100 : kvRaw) * 10) / 10));
  }

  return {
    backendHint,
    decodeTokens,
    prefillTokens,
    decodeTps: decodeTps != null ? Math.round(decodeTps * 10) / 10 : null,
    prefillTps: prefillTps != null ? Math.round(prefillTps * 10) / 10 : null,
    activeRequests: activeRequests != null ? Math.round(activeRequests) : null,
    queuedRequests: queuedRequests != null ? Math.round(queuedRequests) : null,
    kvCachePercent,
  };
}

async function fetchWithTimeout(url: string, timeoutMs = 1500): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class LlmProbeManager {
  private baselines = new Map<number, CounterBaseline>();

  async probePorts(ports: number[], host = "127.0.0.1"): Promise<LlmEndpointMetrics[]> {
    const portSet = new Set(ports);
    for (const p of this.baselines.keys()) {
      if (!portSet.has(p)) this.baselines.delete(p);
    }
    return Promise.all(ports.map((port) => this.probeOne(host, port)));
  }

  async probeOne(host: string, port: number): Promise<LlmEndpointMetrics> {
    const baseUrl = `http://${host}:${port}`;
    const t0 = performance.now();

    // Try OpenAI /v1/models and Ollama /api/ps in parallel when port 11434 or fallback
    const modelsRes = await fetchWithTimeout(`${baseUrl}/v1/models`, 1200);
    if (!modelsRes) {
      // Fallback check for Ollama native API
      const ollamaRes = await fetchWithTimeout(`${baseUrl}/api/tags`, 1200);
      if (!ollamaRes || !ollamaRes.ok) {
        return this.offline(port, baseUrl);
      }
      return this.probeOllama(baseUrl, port, t0, ollamaRes);
    }

    const latencyMs = Math.round(performance.now() - t0);
    let backend: string | null = null;
    const serverHeader = modelsRes.headers.get("server") || "";
    if (/llama\.cpp/i.test(serverHeader)) backend = "llama.cpp";
    else if (/uvicorn|vllm/i.test(serverHeader)) backend = "vLLM";

    let models: string[] = [];
    if (modelsRes.ok) {
      try {
        const json = (await modelsRes.json()) as {
          data?: { id?: string; owned_by?: string }[];
        };
        if (Array.isArray(json.data)) {
          models = json.data
            .map((m) => (typeof m.id === "string" ? m.id.trim() : ""))
            .filter(Boolean);
          const owner = json.data[0]?.owned_by || "";
          if (!backend && /llamacpp/i.test(owner)) backend = "llama.cpp";
          else if (!backend && /vllm/i.test(owner)) backend = "vLLM";
          else if (!backend && /sglang/i.test(owner)) backend = "SGLang";
          else if (!backend && /library|ollama/i.test(owner)) backend = "Ollama";
        }
      } catch {
        /* non-JSON */
      }
    }

    // Check Ollama running models if it looks like Ollama or port 11434
    if (backend === "Ollama" || port === 11434) {
      const psRes = await fetchWithTimeout(`${baseUrl}/api/ps`, 1000);
      if (psRes && psRes.ok) {
        try {
          const ps = (await psRes.json()) as { models?: { name?: string }[] };
          const running = (ps.models || []).map((m) => m.name || "").filter(Boolean);
          return {
            port,
            url: baseUrl,
            online: true,
            backend: "Ollama",
            models: running.length > 0 ? running : models,
            activeModel: running[0] ?? models[0] ?? null,
            decodeTps: null,
            prefillTps: null,
            activeRequests: running.length > 0 ? running.length : 0,
            queuedRequests: null,
            kvCachePercent: null,
            latencyMs,
            error: null,
          };
        } catch {
          /* ignore */
        }
      }
    }

    // Probe Prometheus /metrics for live tok/s & queue counters
    let decodeTps: number | null = null;
    let prefillTps: number | null = null;
    let activeRequests: number | null = null;
    let queuedRequests: number | null = null;
    let kvCachePercent: number | null = null;

    const metricsRes = await fetchWithTimeout(`${baseUrl}/metrics`, 1000);
    if (metricsRes && metricsRes.ok) {
      try {
        const text = await metricsRes.text();
        const parsed = parsePrometheusMetrics(text);
        if (parsed.backendHint) backend = parsed.backendHint;
        activeRequests = parsed.activeRequests;
        queuedRequests = parsed.queuedRequests;
        kvCachePercent = parsed.kvCachePercent;

        const now = Date.now();
        const prev = this.baselines.get(port);
        if (prev && now > prev.ts) {
          const dt = (now - prev.ts) / 1000;
          if (parsed.decodeTokens != null && prev.decodeTokens != null && parsed.decodeTokens >= prev.decodeTokens) {
            decodeTps = Math.round(((parsed.decodeTokens - prev.decodeTokens) / dt) * 10) / 10;
          }
          if (parsed.prefillTokens != null && prev.prefillTokens != null && parsed.prefillTokens >= prev.prefillTokens) {
            prefillTps = Math.round(((parsed.prefillTokens - prev.prefillTokens) / dt) * 10) / 10;
          }
        }
        if (decodeTps == null && parsed.decodeTps != null) decodeTps = parsed.decodeTps;
        if (prefillTps == null && parsed.prefillTps != null) prefillTps = parsed.prefillTps;
        this.baselines.set(port, {
          ts: now,
          decodeTokens: parsed.decodeTokens ?? undefined,
          prefillTokens: parsed.prefillTokens ?? undefined,
        });
      } catch {
        /* ignore */
      }
    }

    if (!backend) {
      backend = port === 1234 ? "LM Studio" : "OpenAI API";
    }

    return {
      port,
      url: baseUrl,
      online: true,
      backend,
      models,
      activeModel: models[0] ?? null,
      decodeTps,
      prefillTps,
      activeRequests,
      queuedRequests,
      kvCachePercent,
      latencyMs,
      error: null,
    };
  }

  private async probeOllama(
    baseUrl: string,
    port: number,
    t0: number,
    tagsRes: Response,
  ): Promise<LlmEndpointMetrics> {
    const latencyMs = Math.round(performance.now() - t0);
    let models: string[] = [];
    try {
      const json = (await tagsRes.json()) as { models?: { name?: string }[] };
      models = (json.models || []).map((m) => m.name || "").filter(Boolean);
    } catch {
      /* ignore */
    }
    let activeModel: string | null = models[0] ?? null;
    const psRes = await fetchWithTimeout(`${baseUrl}/api/ps`, 1000);
    if (psRes && psRes.ok) {
      try {
        const ps = (await psRes.json()) as { models?: { name?: string }[] };
        const running = (ps.models || []).map((m) => m.name || "").filter(Boolean);
        if (running.length > 0) activeModel = running[0];
      } catch {
        /* ignore */
      }
    }
    return {
      port,
      url: baseUrl,
      online: true,
      backend: "Ollama",
      models,
      activeModel,
      decodeTps: null,
      prefillTps: null,
      activeRequests: null,
      queuedRequests: null,
      kvCachePercent: null,
      latencyMs,
      error: null,
    };
  }

  private offline(port: number, url: string): LlmEndpointMetrics {
    return {
      port,
      url,
      online: false,
      backend: null,
      models: [],
      activeModel: null,
      decodeTps: null,
      prefillTps: null,
      activeRequests: null,
      queuedRequests: null,
      kvCachePercent: null,
      latencyMs: null,
      error: null,
    };
  }
}
