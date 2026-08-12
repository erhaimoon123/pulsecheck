"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type Capability = "chat" | "vision" | "image" | "embedding";
type CheckState = "inferred" | "verified" | "failed";
type ModelStatus = "untested" | "testing" | "healthy" | "partial" | "failed" | "inferred";

type ModelRow = {
  id: string;
  ownedBy?: string;
  capabilities: Capability[];
  checks: Partial<Record<Capability, CheckState>>;
  status: ModelStatus;
  latencyMs?: number;
  message?: string;
  errorCategory?: string;
  testedAt?: string;
};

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

type ProbeResponse = {
  ok: boolean;
  status: number;
  latencyMs: number;
  category?: string;
  message?: string;
  models?: Array<{ id: string; ownedBy?: string }>;
  profile?: FrameworkProfile;
};

type ModelStats = Record<string, { runs: number; successes: number; avgLatencyMs: number }>;

const CAPABILITY_LABELS: Record<Capability, string> = {
  chat: "对话",
  vision: "视觉",
  image: "生图",
  embedding: "向量",
};

const STATUS_LABELS: Record<ModelStatus, string> = {
  untested: "待检测",
  testing: "检测中",
  healthy: "可用",
  partial: "部分可用",
  failed: "不可用",
  inferred: "待深测",
};

const CONFIDENCE_LABELS: Record<Confidence, string> = {
  confirmed: "已确认",
  probable: "高度疑似",
  compatible: "兼容接口",
  unknown: "未识别",
};

function inferCapabilities(id: string): Capability[] {
  const name = id.toLowerCase();
  if (/(embedding|embed-|text-embedding|bge-|e5-|jina-embeddings)/.test(name)) return ["embedding"];
  const imageOnly = /(gpt-image|dall-e|imagen|flux|stable-diffusion|sdxl|ideogram)/.test(name);
  if (imageOnly) return ["image"];

  const capabilities: Capability[] = ["chat"];
  if (/(vision|gpt-4o|gpt-4\.1|gpt-5|gemini|claude-3|claude-4|qwen-vl|qwen2\.5-vl|pixtral|llava)/.test(name)) {
    capabilities.push("vision");
  }
  return capabilities;
}

function maskEndpoint(value: string) {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  } catch {
    return value;
  }
}

function downloadFile(name: string, content: string, type: string) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

function formatQuota(value: number | undefined, unit = "") {
  if (value === undefined || !Number.isFinite(value)) return "—";
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
  const formatted = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: digits }).format(value);
  if (unit === "USD") return `$${formatted}`;
  if (unit === "额度点") return `${formatted} 点`;
  return unit ? `${formatted} ${unit}` : formatted;
}

function formatExpiry(value: number | string | undefined) {
  if (value === undefined || value === 0 || value === "0") return "长期有效";
  const parsed = typeof value === "number" ? value : Number(value) || Date.parse(value);
  const timestamp = parsed < 1_000_000_000_000 ? parsed * 1000 : parsed;
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? "有效期未知" : date.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}

export default function Home() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [apiKey, setApiKey] = useState("");
  const [deepProbe, setDeepProbe] = useState(false);
  const [parallelism, setParallelism] = useState(3);
  const [models, setModels] = useState<ModelRow[]>([]);
  const [stats, setStats] = useState<ModelStats>({});
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState<"idle" | "discovering" | "testing">("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [notice, setNotice] = useState("填入接口信息，先获取模型清单。");
  const [inventoryLatency, setInventoryLatency] = useState<number | null>(null);
  const [siteProfile, setSiteProfile] = useState<FrameworkProfile | null>(null);
  const cancelRef = useRef(false);

  useEffect(() => {
    const savedTheme = localStorage.getItem("pulsecheck:theme");
    const activeTheme = savedTheme === "light" || savedTheme === "dark"
      ? savedTheme
      : document.documentElement.dataset.theme === "light" ? "light" : "dark";
    setTheme(activeTheme);
    document.documentElement.dataset.theme = activeTheme;

    const savedEndpoint = localStorage.getItem("pulsecheck:endpoint");
    const savedStats = localStorage.getItem("pulsecheck:stats");
    if (savedEndpoint) setBaseUrl(savedEndpoint);
    if (savedStats) {
      try {
        setStats(JSON.parse(savedStats) as ModelStats);
      } catch {
        localStorage.removeItem("pulsecheck:stats");
      }
    }
  }, []);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    localStorage.setItem("pulsecheck:theme", next);
  }

  const filteredModels = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? models.filter((model) => model.id.toLowerCase().includes(term)) : models;
  }, [models, query]);

  const summary = useMemo(() => {
    const tested = models.filter((model) => ["healthy", "partial", "failed"].includes(model.status));
    const usable = tested.filter((model) => model.status === "healthy" || model.status === "partial").length;
    const latencies = tested.flatMap((model) => (model.latencyMs ? [model.latencyMs] : []));
    const average = latencies.length ? Math.round(latencies.reduce((sum, value) => sum + value, 0) / latencies.length) : 0;
    const successRate = tested.length ? Math.round((usable / tested.length) * 100) : 0;
    return { tested: tested.length, usable, average, successRate };
  }, [models]);

  async function requestProbe(payload: Record<string, unknown>) {
    const response = await fetch("/api/probe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseUrl, apiKey, ...payload }),
    });
    return (await response.json()) as ProbeResponse;
  }

  async function discoverModels() {
    if (!baseUrl.trim()) {
      setNotice("请先填写接口地址。");
      return;
    }
    setPhase("discovering");
    setSiteProfile(null);
    setNotice("正在识别站点框架、读取密钥额度和模型清单…");
    try {
      const [result, identity] = await Promise.all([
        requestProbe({ action: "list" }),
        requestProbe({ action: "identify" }),
      ]);
      let profile = identity.profile ?? null;
      if (profile?.framework.confidence === "unknown" && result.ok) {
        profile = {
          ...profile,
          framework: {
            ...profile.framework,
            name: "OpenAI 兼容接口",
            confidence: "compatible",
            evidence: ["/v1/models 返回标准模型清单"],
          },
        };
      }
      setSiteProfile(profile);
      setInventoryLatency(result.latencyMs);
      if (!result.ok || !result.models) {
        setModels([]);
        const identified = profile && profile.framework.confidence !== "unknown" ? `已识别为 ${profile.framework.name}；` : "";
        setNotice(`${identified}${result.category ?? "获取失败"}：${result.message ?? "接口未返回模型清单"}`);
        return;
      }
      const next = result.models.map<ModelRow>((model) => ({
        id: model.id,
        ownedBy: model.ownedBy,
        capabilities: inferCapabilities(model.id),
        checks: Object.fromEntries(inferCapabilities(model.id).map((capability) => [capability, "inferred"])) as Partial<Record<Capability, CheckState>>,
        status: "untested",
      }));
      setModels(next);
      localStorage.setItem("pulsecheck:endpoint", baseUrl.trim());
      setNotice(`已识别为 ${profile?.framework.name ?? "OpenAI 兼容接口"}，发现 ${next.length} 个模型，清单响应 ${result.latencyMs} ms。`);
    } catch (error) {
      setNotice(`本地检测服务异常：${error instanceof Error ? error.message : "未知错误"}`);
    } finally {
      setPhase("idle");
    }
  }

  function patchModel(id: string, patch: Partial<ModelRow>) {
    setModels((current) => current.map((model) => (model.id === id ? { ...model, ...patch } : model)));
  }

  async function testOne(model: ModelRow) {
    patchModel(model.id, { status: "testing", message: "正在发起最小化探测…" });

    if (model.capabilities.includes("image") && !deepProbe) {
      patchModel(model.id, {
        status: "inferred",
        message: "已识别为生图模型；开启深度检测后可实测（可能计费）",
      });
      return;
    }

    const primary: Capability = model.capabilities.includes("image") ? "image" : model.capabilities.includes("embedding") ? "embedding" : "chat";
    const first = await requestProbe({ action: "probe", model: model.id, capability: primary });
    const checks: Partial<Record<Capability, CheckState>> = {
      ...model.checks,
      [primary]: first.ok ? "verified" : "failed",
    };

    let status: ModelStatus = first.ok ? "healthy" : "failed";
    let message = first.ok ? `${CAPABILITY_LABELS[primary]}调用成功` : first.message ?? "调用失败";
    let errorCategory = first.category;
    let totalLatency = first.latencyMs;

    if (first.ok && deepProbe && model.capabilities.includes("vision")) {
      const vision = await requestProbe({ action: "probe", model: model.id, capability: "vision" });
      checks.vision = vision.ok ? "verified" : "failed";
      totalLatency += vision.latencyMs;
      if (vision.ok) {
        message = "对话与视觉调用均成功";
      } else {
        status = "partial";
        message = `对话可用；视觉探测失败：${vision.message ?? "未知原因"}`;
        errorCategory = vision.category;
      }
    }

    const testedAt = new Date().toISOString();
    patchModel(model.id, { status, checks, latencyMs: totalLatency, message, errorCategory, testedAt });

    setStats((current) => {
      const old = current[model.id] ?? { runs: 0, successes: 0, avgLatencyMs: 0 };
      const runs = old.runs + 1;
      const next = {
        ...current,
        [model.id]: {
          runs,
          successes: old.successes + (first.ok ? 1 : 0),
          avgLatencyMs: Math.round((old.avgLatencyMs * old.runs + totalLatency) / runs),
        },
      };
      localStorage.setItem("pulsecheck:stats", JSON.stringify(next));
      return next;
    });
  }

  async function testAll() {
    if (!models.length) {
      setNotice("请先获取模型清单。");
      return;
    }
    cancelRef.current = false;
    setPhase("testing");
    setProgress({ done: 0, total: models.length });
    setNotice(`正在以 ${parallelism} 路并发逐个验证模型…`);

    let cursor = 0;
    let completed = 0;
    const workers = Array.from({ length: Math.min(parallelism, models.length) }, async () => {
      while (!cancelRef.current) {
        const index = cursor++;
        if (index >= models.length) break;
        try {
          await testOne(models[index]);
        } catch (error) {
          patchModel(models[index].id, {
            status: "failed",
            errorCategory: "本地请求异常",
            message: error instanceof Error ? error.message : "未知错误",
            testedAt: new Date().toISOString(),
          });
        }
        completed += 1;
        setProgress({ done: completed, total: models.length });
      }
    });

    await Promise.all(workers);
    setPhase("idle");
    setNotice(cancelRef.current ? `检测已停止，完成 ${completed}/${models.length} 个模型。` : `体检完成：已处理 ${models.length} 个模型。`);
  }

  function exportReport(format: "markdown" | "json") {
    const generatedAt = new Date();
    const payload = {
      product: "PulseCheck AI 接口体检站",
      generatedAt: generatedAt.toISOString(),
      endpoint: maskEndpoint(baseUrl),
      inventoryLatencyMs: inventoryLatency,
      summary,
      settings: { deepProbe, parallelism },
      siteProfile,
      models: models.map((model) => ({ ...model, history: stats[model.id] ?? null })),
    };
    const stamp = generatedAt.toISOString().slice(0, 19).replace(/[:T]/g, "-");
    if (format === "json") {
      downloadFile(`ai-health-report-${stamp}.json`, JSON.stringify(payload, null, 2), "application/json");
      return;
    }

    const rows = models.map((model) => {
      const history = stats[model.id];
      const rate = history ? `${Math.round((history.successes / history.runs) * 100)}%` : "—";
      return `| ${model.id.replace(/\|/g, "\\|")} | ${STATUS_LABELS[model.status]} | ${model.capabilities.map((item) => CAPABILITY_LABELS[item]).join(" / ")} | ${model.latencyMs ?? "—"} | ${rate} | ${(model.message ?? "—").replace(/\|/g, "\\|")} |`;
    });
    const quotaSummary = siteProfile?.quota.unlimited
      ? "不限额"
      : siteProfile?.quota.available
        ? formatQuota(siteProfile.quota.remaining, siteProfile.quota.unit)
        : "当前站点未开放";
    const markdown = `# AI 接口体检报告\n\n- 生成时间：${generatedAt.toLocaleString("zh-CN")}\n- 接口地址：${maskEndpoint(baseUrl)}\n- 站点框架：${siteProfile?.framework.name ?? "未识别"}${siteProfile?.framework.version ? ` ${siteProfile.framework.version}` : ""}\n- 识别可信度：${siteProfile ? CONFIDENCE_LABELS[siteProfile.framework.confidence] : "—"}\n- API Key 剩余额度：${quotaSummary}\n- 模型总数：${models.length}\n- 实测可用：${summary.usable}\n- 本轮成功率：${summary.successRate}%\n- 平均响应：${summary.average || "—"} ms\n- 深度能力检测：${deepProbe ? "已开启" : "未开启"}\n\n> 安全说明：报告不包含 API Key。“额度”指当前 API Key 的可用额度，不等同于站点账号钱包余额。能力标签包含模型名推断；标记为“已验证”的能力才经过真实请求。\n\n| 模型 | 状态 | 能力 | 本轮延迟(ms) | 历史成功率 | 说明 |\n| --- | --- | --- | ---: | ---: | --- |\n${rows.join("\n")}\n`;
    downloadFile(`ai-health-report-${stamp}.md`, markdown, "text/markdown;charset=utf-8");
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand-mark"><span>PC</span></div>
          <div>
            <p className="eyebrow">LOCAL AI OPERATIONS</p>
            <h1>PulseCheck <span>接口体检站</span></h1>
          </div>
        </div>
        <div className="topbar-actions">
          <span className="privacy-pill"><i />密钥仅用于当前检测</span>
          <button className="theme-button" type="button" onClick={toggleTheme} aria-label={`切换为${theme === "dark" ? "浅色" : "深色"}主题`} title={`切换为${theme === "dark" ? "浅色" : "深色"}主题`}>
            <span className="theme-symbol" aria-hidden="true">{theme === "dark" ? "☾" : "☀"}</span>
            <span className="theme-label">{theme === "dark" ? "深色" : "浅色"}</span>
            <i className="theme-track"><b /></i>
          </button>
          <button className="ghost-button" onClick={() => exportReport("json")} disabled={!models.length}>导出 JSON</button>
          <button className="primary-button compact" onClick={() => exportReport("markdown")} disabled={!models.length}>导出报告</button>
        </div>
      </header>

      <section className="hero-grid">
        <div className="intro-panel">
          <div className="hero-meta"><p className="section-kicker">AI API HEALTH CHECK</p><span>VERSION 1.2</span></div>
          <div className="hero-art" aria-hidden="true">
            <div className="hero-art-grid" />
            <div className="radar">
              <i className="radar-ring outer" />
              <i className="radar-ring inner" />
              <span className="radar-core"><b /></span>
            </div>
            <div className="waveform">
              {[12, 18, 30, 54, 78, 42, 22, 15, 26, 48, 68, 38, 20, 14, 24, 44, 64, 34, 18, 12, 20, 36, 52, 28, 16].map((height, index) => <span key={`${height}-${index}`} style={{ height }} />)}
            </div>
            <div className="art-node node-one"><i /></div>
            <div className="art-node node-two"><i /></div>
            <div className="art-node node-three"><i /></div>
            <div className="art-status"><span /><span /><span /><span /></div>
          </div>
          <div className="feature-pills" aria-label="核心能力">
            <span><i>01</i>识别站点</span>
            <span><i>02</i>读取额度</span>
            <span><i>03</i>逐个验证</span>
            <span><i>04</i>定位问题</span>
          </div>
          <div className="signal-line"><span className="signal-dot" />本地检测服务已就绪</div>
        </div>

        <div className="config-card">
          <div className="card-heading">
            <div><span className="step-number">01</span><div><h3>连接配置</h3><p>接入 OpenAI 兼容接口</p></div></div>
            <span className="safe-tag"><i />不会导出密钥</span>
          </div>
          <div className="connection-fields">
            <div className="field-group">
              <label className="field-label" htmlFor="endpoint">接口地址</label>
              <div className="input-wrap">
                <span className="input-prefix">URL</span>
                <input id="endpoint" value={baseUrl} onChange={(event) => { setBaseUrl(event.target.value); setSiteProfile(null); }} placeholder="https://api.example.com/v1" spellCheck={false} />
              </div>
            </div>
            <div className="field-group">
              <label className="field-label" htmlFor="key">API Key</label>
              <div className="input-wrap">
                <span className="input-prefix">KEY</span>
                <input id="key" type="password" value={apiKey} onChange={(event) => { setApiKey(event.target.value); setSiteProfile(null); }} placeholder="sk-••••••••••••••••" autoComplete="off" />
              </div>
            </div>
          </div>
          <div className="config-row">
            <label className="toggle-row">
              <input type="checkbox" checked={deepProbe} onChange={(event) => setDeepProbe(event.target.checked)} />
              <span className="toggle"><i /></span>
              <span><b>深度能力检测</b><small>实测图片 / 视觉，可能产生费用</small></span>
            </label>
            <label className="parallel-field">并发数
              <select value={parallelism} onChange={(event) => setParallelism(Number(event.target.value))}>
                {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
          </div>
          <button className="discover-button" onClick={discoverModels} disabled={phase !== "idle"}>
            <span>{phase === "discovering" ? "正在连接…" : "获取模型清单"}</span><b>→</b>
          </button>
        </div>
      </section>

      <section className={`identity-card ${siteProfile ? "ready" : "waiting"}`} aria-label="站点框架与密钥额度" aria-live="polite">
        <div className="identity-heading">
          <div>
            <p className="section-kicker">SITE INTELLIGENCE</p>
            <div className="identity-title"><h3>站点识别与额度</h3><span>只查询当前 API Key</span></div>
          </div>
          <div className="adapter-list" aria-label="已支持框架">
            <span>New API</span><span>Sub2API</span><span>One API</span><span>Veloera</span>
          </div>
        </div>
        <div className="identity-grid">
          <article className="identity-framework">
            <span className="identity-label">FRAMEWORK</span>
            <div className="framework-value">
              <strong>{siteProfile?.framework.name ?? "等待识别"}</strong>
              <span className={`confidence ${siteProfile?.framework.confidence ?? "unknown"}`}>{siteProfile ? CONFIDENCE_LABELS[siteProfile.framework.confidence] : "未检测"}</span>
            </div>
            <p>{siteProfile?.framework.systemName ?? siteProfile?.framework.family ?? "获取模型清单时自动判断"}{siteProfile?.framework.version ? ` · ${siteProfile.framework.version}` : ""}</p>
          </article>
          <article>
            <span className="identity-label">KEY REMAINING</span>
            <strong className="quota-value">{siteProfile?.quota.unlimited ? "不限额" : siteProfile?.quota.available ? formatQuota(siteProfile.quota.remaining, siteProfile.quota.unit) : "—"}</strong>
            <p>当前密钥剩余额度</p>
          </article>
          <article>
            <span className="identity-label">USED / TOTAL</span>
            <strong className="quota-split"><b>{formatQuota(siteProfile?.quota.used, siteProfile?.quota.unit)}</b><i>/</i><span>{siteProfile?.quota.unlimited ? "∞" : formatQuota(siteProfile?.quota.total, siteProfile?.quota.unit)}</span></strong>
            <p>{siteProfile?.quota.planName ? `套餐：${siteProfile.quota.planName}` : "密钥累计用量与总额度"}</p>
          </article>
          <article>
            <span className="identity-label">VALIDITY</span>
            <strong className="validity-value">{siteProfile?.quota.available || siteProfile?.quota.expiresAt ? formatExpiry(siteProfile?.quota.expiresAt) : "—"}</strong>
            <p>{siteProfile?.quota.rateMultiplier !== undefined ? `当前计费倍率 ×${siteProfile.quota.rateMultiplier}` : siteProfile?.quota.source ?? "等待额度接口响应"}</p>
          </article>
        </div>
        <div className="identity-note">
          <span className={siteProfile?.quota.available ? "note-dot success" : "note-dot"} />
          <p>{siteProfile?.quota.message ?? "连接后会自动识别框架，并尝试读取当前 API Key 的额度、用量与有效期。"}</p>
          <em>API Key 额度 ≠ 站点账号钱包余额</em>
        </div>
      </section>

      <section className="metrics-grid" aria-label="检测概览">
        <article className="metric-card accent-blue"><div className="metric-top"><span>MODELS</span><i>模型库</i></div><div className="metric-value"><strong>{models.length || "—"}</strong><span>01</span></div><p>已发现模型</p></article>
        <article className="metric-card accent-green"><div className="metric-top"><span>AVAILABLE</span><i>可用性</i></div><div className="metric-value"><strong>{summary.usable || "—"}</strong><span>02</span></div><p>实测可用</p></article>
        <article className="metric-card accent-cyan"><div className="metric-top"><span>SUCCESS RATE</span><i>成功率</i></div><div className="metric-value"><strong>{summary.tested ? `${summary.successRate}%` : "—"}</strong><span>03</span></div><p>本轮成功率</p></article>
        <article className="metric-card accent-amber"><div className="metric-top"><span>AVG LATENCY</span><i>响应</i></div><div className="metric-value"><strong>{summary.average ? `${summary.average}` : "—"}<small>{summary.average ? "ms" : ""}</small></strong><span>04</span></div><p>平均响应时间</p></article>
      </section>

      <section className="workspace-card">
        <div className="workspace-heading">
          <div>
            <p className="section-kicker">MODEL INVENTORY</p>
            <div className="workspace-title"><h3>模型检测台</h3><span>{models.length ? `${models.length} 个模型` : "等待连接"}</span></div>
          </div>
          <div className="workspace-actions">
            <div className="search-box"><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="筛选模型…" /></div>
            {phase === "testing" ? (
              <button className="stop-button" onClick={() => { cancelRef.current = true; setNotice("正在停止，等待当前请求结束…"); }}>停止检测</button>
            ) : (
              <button className="primary-button" onClick={testAll} disabled={!models.length}>开始全部体检 <span>↗</span></button>
            )}
          </div>
        </div>

        <div className="status-strip">
          <div className="notice"><span className={phase === "idle" ? "pulse idle" : "pulse"} />{notice}</div>
          {progress.total > 0 && <div className="progress-wrap"><span>{progress.done}/{progress.total}</span><div className="progress-track"><i style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} /></div></div>}
        </div>

        <div className="table-wrap">
          <table>
            <thead><tr><th>模型</th><th>能力判断</th><th>当前状态</th><th>本轮延迟</th><th>历史成功率</th><th>诊断说明</th></tr></thead>
            <tbody>
              {!filteredModels.length ? (
                <tr><td colSpan={6}><div className="empty-state"><span>◎</span><b>{models.length ? "没有匹配的模型" : "等待接入接口"}</b><p>{models.length ? "换一个关键词试试" : "获取清单后，模型会在这里逐个接受体检"}</p></div></td></tr>
              ) : filteredModels.map((model) => {
                const history = stats[model.id];
                return (
                  <tr key={model.id}>
                    <td><div className="model-name"><span>{model.id.slice(0, 2).toUpperCase()}</span><div><b>{model.id}</b><small>{model.ownedBy || "OpenAI compatible"}</small></div></div></td>
                    <td><div className="capabilities">{model.capabilities.map((capability) => <span key={capability} className={`capability ${model.checks[capability] ?? "inferred"}`}>{CAPABILITY_LABELS[capability]}<i /></span>)}</div></td>
                    <td><span className={`status-badge ${model.status}`}><i />{STATUS_LABELS[model.status]}</span></td>
                    <td className="mono-cell">{model.latencyMs ? `${model.latencyMs} ms` : "—"}</td>
                    <td className="mono-cell">{history ? `${Math.round((history.successes / history.runs) * 100)}% · ${history.runs}次` : "—"}</td>
                    <td><div className="diagnosis"><b>{model.errorCategory}</b><span>{model.message || "尚未发起真实请求"}</span></div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="legend"><span><i className="verified-dot" />已验证能力</span><span><i className="inferred-dot" />根据模型名推断</span><span><i className="failed-dot" />能力探测失败</span><em>API Key 不会写入本地历史与导出报告</em></div>
      </section>

      <footer><span>PulseCheck / Local-first diagnostics</span><p>为 OpenAI 兼容接口设计 · 检测结果仅保存在当前设备</p></footer>
    </main>
  );
}
