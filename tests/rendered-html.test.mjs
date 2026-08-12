import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

async function loadWorker() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-${Math.random()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker;
}

function env() {
  return {
    ASSETS: {
      fetch: async () => new Response("Not found", { status: 404 }),
    },
  };
}

const executionContext = {
  waitUntil() {},
  passThroughOnException() {},
};

test("server-renders the finished PulseCheck interface", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    env(),
    executionContext,
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  const html = await response.text();
  assert.match(html, /<title>PulseCheck · 本地 AI 接口体检站<\/title>/i);
  assert.match(html, /获取模型清单/);
  assert.match(html, /模型检测台/);
  assert.match(html, /class="hero-art"/);
  assert.doesNotMatch(html, /接口里有哪些模型|一个个帮你测清楚/);
  assert.doesNotMatch(html, /填入接口地址和 API Key，自动识别站点框架/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape|Codex is working/i);
});

test("rejects malformed upstream URLs without exposing credentials", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(
    new Request("http://localhost/api/probe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "list", baseUrl: "file:///etc/passwd", apiKey: "TOP-SECRET" }),
    }),
    env(),
    executionContext,
  );

  assert.equal(response.status, 400);
  const body = await response.text();
  assert.match(body, /接口地址无效/);
  assert.doesNotMatch(body, /TOP-SECRET/);
});

test("identifies supported gateway families and normalizes API-key quota", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  async function identify(baseUrl, apiKey, upstream) {
    globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return upstream(new URL(url));
    };
    const response = await worker.fetch(
      new Request("http://localhost/api/probe", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "identify", baseUrl, apiKey }),
      }),
      env(),
      executionContext,
    );
    assert.equal(response.status, 200);
    return response.json();
  }

  try {
    const newApi = await identify("https://new.example/v1", "sk-new", (url) => {
      if (url.pathname === "/api/status") return json({ success: true, data: { version: "0.9.0", system_name: "New Example", quota_per_unit: 500000, quota_display_type: "USD" } });
      if (url.pathname === "/api/usage/token/") return json({ code: true, data: { object: "token_usage", total_granted: 1500000, total_used: 500000, total_available: 1000000, unlimited_quota: false, expires_at: 0 } });
      return json({ error: { message: "not found" } }, 404);
    });
    assert.equal(newApi.profile.framework.id, "new-api");
    assert.equal(newApi.profile.quota.total, 3);
    assert.equal(newApi.profile.quota.used, 1);
    assert.equal(newApi.profile.quota.remaining, 2);
    assert.equal(newApi.profile.quota.unit, "USD");

    const sub2 = await identify("https://sub2.example/v1", "sk-sub2", (url) => {
      if (url.pathname === "/v1/usage") return json({ mode: "quota_limited", isValid: true, status: 1, quota: { limit: 25, used: 7.5, remaining: 17.5, unit: "USD" }, expires_at: "2027-01-01T00:00:00Z" });
      if (url.pathname === "/v1/sub2api/billing") return json({ object: "sub2api.key_billing", schema_version: 1, billing_scope: "token", effective_rate_multiplier: 1.2 });
      return json({ error: { message: "not found" } }, 404);
    });
    assert.equal(sub2.profile.framework.id, "sub2api");
    assert.equal(sub2.profile.quota.remaining, 17.5);
    assert.equal(sub2.profile.quota.rateMultiplier, 1.2);

    const oneApi = await identify("https://one.example/v1", "sk-one", (url) => {
      if (url.pathname === "/api/status") return json({ success: true, data: { version: "0.6.10", system_name: "One Example", quota_per_unit: 500000, display_in_currency: true, lark_client_id: "" } });
      if (url.pathname === "/dashboard/billing/subscription") return json({ object: "billing_subscription", hard_limit_usd: 40, access_until: 0 });
      if (url.pathname === "/dashboard/billing/usage") return json({ object: "list", total_usage: 1250 });
      return json({ error: { message: "not found" } }, 404);
    });
    assert.equal(oneApi.profile.framework.id, "one-api");
    assert.equal(oneApi.profile.quota.total, 40);
    assert.equal(oneApi.profile.quota.used, 12.5);
    assert.equal(oneApi.profile.quota.remaining, 27.5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("removes all disposable starter artifacts", async () => {
  const [page, layout, packageJson] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(page, /SkeletonPreview|codex-preview/);
  assert.match(layout, /PulseCheck/);
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);
  await assert.rejects(access(new URL("../app/_sites-preview/SkeletonPreview.tsx", import.meta.url)));
  await assert.rejects(access(new URL("../app/_sites-preview/preview.css", import.meta.url)));
  await access(root);
});

test("ships a persistent dark and light theme switch", async () => {
  const [page, layout, css] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);

  assert.match(page, /pulsecheck:theme/);
  assert.match(page, /切换为.*主题/);
  assert.match(layout, /prefers-color-scheme: light/);
  assert.match(css, /html\[data-theme="dark"\]/);
  assert.match(css, /html\[data-theme="light"\]/);
});

test("shows framework identification and quota scope in the interface and reports", async () => {
  const [page, route] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/probe/route.ts", import.meta.url), "utf8"),
  ]);

  assert.match(page, /站点识别与额度/);
  assert.match(page, /API Key 额度 ≠ 站点账号钱包余额/);
  assert.match(page, /New API.*Sub2API.*One API.*Veloera/s);
  assert.match(route, /sub2api\.key_billing/);
  assert.match(route, /token_usage/);
  assert.match(route, /dashboard\/billing\/subscription/);
  assert.match(route, /redirect: "manual"/);
});
