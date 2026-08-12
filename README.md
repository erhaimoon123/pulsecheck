# PulseCheck · 本地 AI 接口体检站

**Local health diagnostics for OpenAI-compatible API endpoints.**

PulseCheck is a local diagnostic tool for OpenAI-compatible API endpoints. It
fetches the real model list, probes each model with minimal requests,
classifies common failure modes, and records response times and historical
success rates. It is built for developers and teams who run API credits from
gateway/relay services and need to know — before hitting it in production —
whether a key is valid, why a model fails, and how much quota is left.

## Features

- Normalizes base URLs with or without a trailing `/v1`
- Auto-detects gateway families: One API, New API, Sub2API, Veloera and
  compatible frameworks
- Reads the current API key's total / used / remaining quota, expiry and rate
  multiplier where the gateway exposes it
- Fetches and normalizes the `/models` listing
- Real chat and embedding probes per model
- Name-based image / vision capability hints; optional deep probes (may incur
  API costs)
- Classifies failures: invalid key, insufficient balance, no permission, rate
  limit, missing route, upstream outage, timeout
- Per-model local history: success rate and average latency
- Exports Markdown or JSON diagnostic reports — reports never contain the API
  key
- Responsive mobile and desktop UI

## Privacy & security

- The API key is sent only to your local server, which forwards it to the
  endpoint you configured. Upstream redirects are never followed, so the key
  cannot be exfiltrated to another host.
- The key is never written to `localStorage`, never enters history, and never
  appears in exported reports.
- Only endpoint URLs and non-sensitive statistics are kept on your device.
- Upstream requests are bounded: protocol whitelist (`http:`/`https:`),
  8–30 s timeouts, 1 MB response cap.
- This tool is designed for **local use only** and should not be deployed as a
  public service.

## Quick start

Requirements: Node.js >= 22.13

```bash
npm install
npm run dev
```

Open http://localhost:3000.

On macOS you can also double-click `启动体检站.command`, which installs
dependencies on first run and opens the browser automatically.

## Usage

1. Enter an OpenAI-compatible base URL and API key.
2. Click "获取模型清单" to fetch the model list.
3. Optionally enable "深度能力检测" — this makes real image/vision calls and
   may incur API costs.
4. Click "开始全部体检" to run all probes.
5. Export the report as Markdown or JSON.

## Verification

```bash
npm run check
```

Runs strict type checking, a production build, and the automated test suite
(which includes security tests for malformed URLs and credential leakage).

## Tech stack

- [vinext](https://www.npmjs.com/package/vinext) (Vite + Next.js hybrid)
- React 19, TypeScript 5.9, Tailwind CSS 4
- Optional Drizzle ORM (SQLite / Cloudflare D1)
- Cloudflare Workers deployable (`wrangler`)

## License

MIT

---

## 中文说明

一个面向 OpenAI 兼容接口的本地诊断工具。它会获取真实模型清单，逐模型发起
最小化调用，分类常见故障，并记录响应时间与历史成功率。

- 自动兼容带或不带 `/v1` 的接口地址
- 自动识别 New API、Sub2API、One API、Veloera 及同源兼容框架
- 查询当前 API Key 的总额度、已用、剩余、有效期和计费倍率（以站点实际开放接口为准）
- 真实探测对话、向量模型；可选深度探测生图与视觉能力（可能产生接口费用）
- 识别密钥失效、余额不足、无权限、限流、路由不存在、上游故障和超时
- 导出不含 API Key 的 Markdown 或 JSON 报告
- API Key 不写入 localStorage、不进入历史统计、不进入导出报告；上游重定向不被跟随

启动：`npm run dev` 后访问 http://localhost:3000（macOS 也可双击 `启动体检站.command`）。
验证：`npm run check`。
