type Capability = "chat" | "vision" | "image" | "embedding";

type Confidence = "confirmed" | "probable" | "compatible" | "unknown";

type FrameworkProfile = {
  framework: {
    id: string;
    name: string;
    family: string;
    confidence: Confidence;
    version?: string;
    systemName?: string;
    evidence: string[];
  };
  quota: {
    available: boolean;
    scope: "api_key";
    mode?: string;
    total?: number;
    used?: number;
    remaining?: number;
    unit?: string;
    unlimited?: boolean;
    expiresAt?: number | string;
    planName?: string;
    rateMultiplier?: number;
    source?: string;
    message: string;
  };
};

type ProbeRequest = {
  action?: "list" | "probe" | "identify";
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  capability?: Capability;
};

type NormalizedTarget = {
  apiBase: string;
  siteBase: string;
};

function normalizeTarget(input: string): NormalizedTarget {
  const parsed = new URL(input.trim());
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error("仅支持 HTTP 或 HTTPS 接口地址");
  parsed.hash = "";
  parsed.search = "";
  let path = parsed.pathname.replace(/\/+$/, "");
  path = path.replace(/\/(?:chat\/completions|responses|models)$/i, "");
  if (!path) path = "/v1";

  const versionMatch = path.match(/^(.*)\/v1$/i);
  const sitePath = versionMatch ? versionMatch[1].replace(/\/api$/i, "") : "";
  const origin = parsed.origin;
  return {
    apiBase: `${origin}${path}`,
    siteBase: `${origin}${sitePath}`,
  };
}

function classifyError(status: number, text: string) {
  const detail = text.toLowerCase();
  if (status === 401 || /api[_ -]?key[_ -]?disabled|invalid api key|incorrect api key/.test(detail)) return "密钥无效或已停用";
  if (status === 402 || /insufficient_quota|insufficient balance|余额不足|额度不足/.test(detail)) return "余额或额度不足";
  if (status === 403) return "无权限或渠道受限";
  if (status === 404) return "模型或接口路由不存在";
  if (status === 408) return "请求超时";
  if (status === 429) return /quota|billing|balance|额度|余额/.test(detail) ? "余额或额度不足" : "触发频率限制";
  if (status >= 300 && status < 400) return "接口发生重定向，请填写最终地址";
  if (status >= 500) return "上游渠道故障";
  if (status >= 400) return "请求参数或协议不兼容";
  return "未知故障";
}

function extractMessage(value: unknown, fallback: string) {
  if (!value || typeof value !== "object") return fallback;
  const object = value as Record<string, unknown>;
  const error = object.error;
  if (typeof error === "string") return error.slice(0, 420);
  if (error && typeof error === "object") {
    const errorObject = error as Record<string, unknown>;
    if (typeof errorObject.message === "string") return errorObject.message.slice(0, 420);
    if (typeof errorObject.code === "string") return errorObject.code.slice(0, 420);
  }
  if (typeof object.message === "string") return object.message.slice(0, 420);
  return fallback;
}

async function callUpstream(url: string, init: RequestInit, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, redirect: "manual" });
    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    const contentType = response.headers.get("content-type") ?? "";
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let received = 0;
    const limit = 1024 * 1024;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > limit) {
          await reader.cancel();
          throw new Error("上游响应超过 1 MB 安全限制");
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
    }
    const raw = chunks.join("");
    let data: unknown = null;
    if (contentType.includes("json") || raw.trim().startsWith("{") || raw.trim().startsWith("[")) {
      try { data = JSON.parse(raw); } catch { data = null; }
    }
    return { response, latencyMs, data, raw: raw.slice(0, 1200) };
  } finally {
    clearTimeout(timer);
  }
}

async function optionalUpstream(url: string, init: RequestInit) {
  try {
    return await callUpstream(url, init, 8000);
  } catch {
    return { response: new Response("", { status: 599 }), latencyMs: 8000, data: null as unknown, raw: "" };
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function numberValue(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function statusPayload(value: unknown) {
  const outer = record(value);
  return record(outer?.data) ?? outer;
}

function frameworkFromStatus(data: Record<string, unknown> | null): FrameworkProfile["framework"] | null {
  if (!data || !("version" in data) || !("system_name" in data) || !("quota_per_unit" in data)) return null;
  const version = stringValue(data.version);
  const systemName = stringValue(data.system_name);
  if ("idcflare_oauth" in data || ("check_in_enabled" in data && "aff_enabled" in data)) {
    return { id: "veloera", name: "Veloera", family: "One API 系", confidence: "confirmed", version, systemName, evidence: ["/api/status 命中 Veloera 专属状态字段"] };
  }
  if ("quota_display_type" in data || "api_info_enabled" in data || "uptime_kuma_enabled" in data) {
    return { id: "new-api", name: "New API", family: "New API 系", confidence: "confirmed", version, systemName, evidence: ["/api/status 命中 New API 专属状态字段"] };
  }
  if ("lark_client_id" in data || "oidc_well_known" in data || "oidc_token_endpoint" in data) {
    return { id: "one-api", name: "One API", family: "One API 系", confidence: "confirmed", version, systemName, evidence: ["/api/status 命中 One API 专属状态字段"] };
  }
  return { id: "new-api-family", name: "New API 系", family: "One API / New API 系", confidence: "probable", version, systemName, evidence: ["/api/status 返回 One API 系标准配置结构"] };
}

function emptyQuota(message: string): FrameworkProfile["quota"] {
  return { available: false, scope: "api_key", message };
}

function quotaFromSub2(usage: unknown, billing: unknown): FrameworkProfile["quota"] {
  const data = record(usage) ?? {};
  const quota = record(data.quota);
  const billingData = record(billing);
  const remaining = numberValue(quota?.remaining ?? data.remaining);
  const total = numberValue(quota?.limit);
  const used = numberValue(quota?.used);
  const unit = stringValue(quota?.unit ?? data.unit) ?? "USD";
  const rateMultiplier = numberValue(billingData?.effective_rate_multiplier);
  const available = remaining !== undefined || total !== undefined || used !== undefined;
  return {
    available,
    scope: "api_key",
    mode: stringValue(data.mode),
    total,
    used,
    remaining,
    unit,
    expiresAt: numberValue(data.expires_at) ?? stringValue(data.expires_at),
    planName: stringValue(data.planName),
    rateMultiplier,
    source: "/v1/usage",
    message: available ? "已读取当前 API Key 的额度与用量" : "已识别 Sub2API，但这把 Key 没有返回固定额度",
  };
}

function quotaFromNewApi(value: unknown, status: Record<string, unknown> | null): FrameworkProfile["quota"] | null {
  const outer = record(value);
  const data = record(outer?.data);
  if (data?.object !== "token_usage") return null;
  const quotaPerUnit = numberValue(status?.quota_per_unit);
  const divisor = quotaPerUnit && quotaPerUnit > 0 ? quotaPerUnit : 1;
  const convert = (input: unknown) => {
    const value = numberValue(input);
    return value === undefined ? undefined : value / divisor;
  };
  return {
    available: true,
    scope: "api_key",
    mode: data.unlimited_quota === true ? "unlimited" : "quota_limited",
    total: convert(data.total_granted),
    used: convert(data.total_used),
    remaining: convert(data.total_available),
    unit: quotaPerUnit ? "USD" : "额度点",
    unlimited: data.unlimited_quota === true,
    expiresAt: numberValue(data.expires_at),
    source: "/api/usage/token/",
    message: quotaPerUnit ? "已按站点 quota_per_unit 换算当前 Key 额度" : "已读取当前 API Key 的原始额度",
  };
}

function quotaFromDashboard(subscriptionValue: unknown, usageValue: unknown, status: Record<string, unknown> | null): FrameworkProfile["quota"] | null {
  const subscription = record(subscriptionValue);
  const usage = record(usageValue);
  if (subscription?.object !== "billing_subscription") return null;
  const total = numberValue(subscription.hard_limit_usd ?? subscription.system_hard_limit_usd);
  const usedRaw = numberValue(usage?.total_usage);
  const used = usedRaw === undefined ? undefined : usedRaw / 100;
  const remaining = total === undefined || used === undefined ? undefined : Math.max(0, total - used);
  const currency = status?.display_in_currency === true;
  return {
    available: total !== undefined,
    scope: "api_key",
    mode: total && total >= 100000000 ? "unlimited" : "quota_limited",
    total,
    used,
    remaining,
    unit: currency ? "USD" : "额度点",
    unlimited: Boolean(total && total >= 100000000),
    expiresAt: numberValue(subscription.access_until),
    source: "/dashboard/billing/subscription",
    message: "已读取 One API 兼容计费接口中的当前 Key 额度",
  };
}

async function identifySite(target: NormalizedTarget, apiKey: string): Promise<FrameworkProfile> {
  const publicHeaders = { Accept: "application/json" };
  const authHeaders = { Accept: "application/json", Authorization: `Bearer ${apiKey}` };
  const statusPromise = optionalUpstream(`${target.siteBase}/api/status`, { method: "GET", headers: publicHeaders });

  if (!apiKey) {
    const statusResult = await statusPromise;
    const status = statusPayload(statusResult.data);
    const framework = frameworkFromStatus(status);
    return {
      framework: framework ?? { id: "unknown", name: "暂未识别", family: "OpenAI 兼容接口", confidence: "unknown", evidence: ["未提供 API Key，仅完成公开特征探测"] },
      quota: emptyQuota("填写 API Key 后才能查询密钥额度"),
    };
  }

  const [statusResult, sub2UsageResult, sub2BillingResult, tokenUsageResult, subscriptionResult, usageResult] = await Promise.all([
    statusPromise,
    optionalUpstream(`${target.apiBase}/usage`, { method: "GET", headers: authHeaders }),
    optionalUpstream(`${target.apiBase}/sub2api/billing`, { method: "GET", headers: authHeaders }),
    optionalUpstream(`${target.siteBase}/api/usage/token/`, { method: "GET", headers: authHeaders }),
    optionalUpstream(`${target.siteBase}/dashboard/billing/subscription`, { method: "GET", headers: authHeaders }),
    optionalUpstream(`${target.siteBase}/dashboard/billing/usage`, { method: "GET", headers: authHeaders }),
  ]);
  const status = statusPayload(statusResult.data);
  let framework = frameworkFromStatus(status);
  const sub2Usage = record(sub2UsageResult.data);
  const sub2Billing = record(sub2BillingResult.data);
  const isSub2Usage = sub2Usage && ["quota_limited", "unrestricted"].includes(String(sub2Usage.mode)) && "isValid" in sub2Usage;
  const isSub2Billing = sub2Billing?.object === "sub2api.key_billing";
  if (isSub2Usage || isSub2Billing) {
    return {
      framework: {
        id: "sub2api",
        name: "Sub2API",
        family: "Sub2API",
        confidence: "confirmed",
        evidence: [isSub2Billing ? "/v1/sub2api/billing 返回专属对象" : "/v1/usage 返回 Sub2API 用量结构"],
      },
      quota: quotaFromSub2(sub2UsageResult.data, sub2BillingResult.data),
    };
  }

  const newApiQuota = quotaFromNewApi(tokenUsageResult.data, status);
  if (newApiQuota) {
    framework ??= { id: "new-api-family", name: "New API 系", family: "New API 系", confidence: "confirmed", evidence: ["/api/usage/token/ 返回 token_usage 对象"] };
    if (!framework.evidence.some((item) => item.includes("token_usage"))) framework.evidence.push("额度接口返回 token_usage 对象");
    return { framework, quota: newApiQuota };
  }

  const dashboardQuota = quotaFromDashboard(subscriptionResult.data, usageResult.data, status);
  if (dashboardQuota) {
    framework ??= { id: "one-api-compatible", name: "One API 兼容", family: "One API 系", confidence: "probable", evidence: ["命中 OpenAI Dashboard 兼容计费结构"] };
    return { framework, quota: dashboardQuota };
  }

  return {
    framework: framework ?? { id: "unknown", name: "未识别框架", family: "OpenAI 兼容接口", confidence: "unknown", evidence: ["标准模型接口可继续检测，未命中已知框架特征"] },
    quota: emptyQuota(framework ? "框架已识别，但当前版本未开放 API Key 额度接口" : "站点未开放可识别的 API Key 额度接口"),
  };
}

function modelList(data: unknown) {
  let values: unknown[] = [];
  if (Array.isArray(data)) values = data;
  if (data && typeof data === "object") {
    const object = data as Record<string, unknown>;
    if (Array.isArray(object.data)) values = object.data;
    else if (Array.isArray(object.models)) values = object.models;
  }
  const normalized = values.flatMap((value) => {
    if (typeof value === "string") return [{ id: value }];
    if (value && typeof value === "object") {
      const item = value as Record<string, unknown>;
      const id = typeof item.id === "string" ? item.id : typeof item.name === "string" ? item.name : "";
      if (id) return [{ id, ownedBy: typeof item.owned_by === "string" ? item.owned_by : typeof item.ownedBy === "string" ? item.ownedBy : undefined }];
    }
    return [];
  });
  return Array.from(new Map(normalized.map((item) => [item.id, item])).values()).sort((a, b) => a.id.localeCompare(b.id));
}

function probeBody(model: string, capability: Capability) {
  if (capability === "embedding") {
    return {
      path: "/embeddings",
      body: { model, input: "health check" },
    };
  }
  if (capability === "image") {
    return {
      path: "/images/generations",
      body: { model, prompt: "A single small cyan circle on a plain dark background", n: 1, size: "256x256", response_format: "url" },
    };
  }
  if (capability === "vision") {
    return {
      path: "/chat/completions",
      body: {
        model,
        messages: [{ role: "user", content: [{ type: "text", text: "Reply with OK only." }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" } }] }],
        max_tokens: 2,
        temperature: 0,
      },
    };
  }
  return {
    path: "/chat/completions",
    body: { model, messages: [{ role: "user", content: "Reply with OK only." }], max_tokens: 2, temperature: 0 },
  };
}

export async function POST(request: Request) {
  let payload: ProbeRequest;
  try {
    payload = (await request.json()) as ProbeRequest;
  } catch {
    return Response.json({ ok: false, status: 400, latencyMs: 0, category: "请求格式错误", message: "无法解析本地检测请求" }, { status: 400 });
  }

  let target: NormalizedTarget;
  try {
    target = normalizeTarget(payload.baseUrl ?? "");
  } catch (error) {
    return Response.json({ ok: false, status: 400, latencyMs: 0, category: "接口地址无效", message: error instanceof Error ? error.message : "请检查接口地址" }, { status: 400 });
  }

  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  if (payload.apiKey?.trim()) headers.Authorization = `Bearer ${payload.apiKey.trim()}`;

  try {
    if (payload.action === "identify") {
      const profile = await identifySite(target, payload.apiKey?.trim() ?? "");
      return Response.json({ ok: true, status: 200, latencyMs: 0, profile });
    }

    if (payload.action === "list") {
      const result = await callUpstream(`${target.apiBase}/models`, { method: "GET", headers });
      if (!result.response.ok) {
        return Response.json({ ok: false, status: result.response.status, latencyMs: result.latencyMs, category: classifyError(result.response.status, result.raw), message: extractMessage(result.data, result.raw || result.response.statusText) });
      }
      const models = modelList(result.data);
      if (!models.length) return Response.json({ ok: false, status: result.response.status, latencyMs: result.latencyMs, category: "响应格式不兼容", message: "接口请求成功，但没有识别到模型 ID" });
      return Response.json({ ok: true, status: result.response.status, latencyMs: result.latencyMs, models });
    }

    if (payload.action !== "probe" || !payload.model || !payload.capability) {
      return Response.json({ ok: false, status: 400, latencyMs: 0, category: "检测参数缺失", message: "模型或能力类型为空" }, { status: 400 });
    }

    const probe = probeBody(payload.model, payload.capability);
    const result = await callUpstream(`${target.apiBase}${probe.path}`, { method: "POST", headers, body: JSON.stringify(probe.body) });
    if (!result.response.ok) {
      return Response.json({ ok: false, status: result.response.status, latencyMs: result.latencyMs, category: classifyError(result.response.status, result.raw), message: extractMessage(result.data, result.raw || result.response.statusText) });
    }
    return Response.json({ ok: true, status: result.response.status, latencyMs: result.latencyMs, message: "真实请求已成功返回" });
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    return Response.json({ ok: false, status: aborted ? 408 : 0, latencyMs: 30000, category: aborted ? "请求超时" : "网络或连接故障", message: aborted ? "上游接口 30 秒内没有响应" : error instanceof Error ? error.message : "无法连接上游接口" });
  }
}
