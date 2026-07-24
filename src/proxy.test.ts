import { test, expect, describe, beforeAll } from "bun:test";
import { isApiKey } from "./apikey";
import { setUpstream, commonHeaders, userAgent, kimiBaseUrl } from "./device";
import { fetchUpstreamConfig, PINNED, resolveVersion } from "./upstream";
import { resolveModel, FALLBACK_MODELS, getModels, type ModelEntry } from "./models";
import { handleRequest } from "./proxy";

const API_KEY = process.env.KIMI_API_KEY;
const live = API_KEY ? test : test.skip;

// Resolving the version hits the network; the default 5s hook timeout is tight.
beforeAll(async () => {
  setUpstream(await fetchUpstreamConfig());
}, 30_000);

describe("upstream identity", () => {
  test("resolves a version and builds kimi-code headers", async () => {
    const { version } = await resolveVersion();
    expect(version).toMatch(/^\d+\.\d+\.\d+/);

    expect(userAgent()).toStartWith("kimi-code-cli/");
    expect(kimiBaseUrl()).toBe(PINNED.baseUrl);

    const headers = commonHeaders();
    expect(headers["X-Msh-Platform"]).toBe("kimi_code_cli");
    expect(headers["X-Msh-Device-Id"]).toBeTruthy();
    expect(headers["X-Msh-Version"]).toMatch(/^\d+\.\d+\.\d+/);
  }, 30_000);
});

describe("model resolution", () => {
  const catalog: ModelEntry[] = FALLBACK_MODELS;

  test("passes known ids through", () => {
    expect(resolveModel("k3", catalog)).toBe("k3");
    expect(resolveModel("kimi-for-coding-highspeed", catalog)).toBe("kimi-for-coding-highspeed");
  });

  test("unwraps namespaced ids", () => {
    expect(resolveModel("moonshot/k3", catalog)).toBe("k3");
  });

  test("strips Claude Code's context-window suffix, which upstream rejects", () => {
    expect(resolveModel("k3[1m]", catalog)).toBe("k3");
    expect(resolveModel("kimi-k3[1m]", catalog)).toBe("k3");
  });

  test("falls back for unknown or missing models", () => {
    expect(resolveModel("gpt-4o", catalog)).toBe("kimi-for-coding");
    expect(resolveModel(undefined, catalog)).toBe("kimi-for-coding");
    expect(resolveModel("", catalog)).toBe("kimi-for-coding");
  });
});

describe("api key detection", () => {
  test("recognises sk- keys only", () => {
    expect(isApiKey("sk-kimi-abc")).toBe(true);
    expect(isApiKey("dummy")).toBe(false);
    expect(isApiKey(null)).toBe(false);
  });
});

describe("routing", () => {
  test("health reports auth mode", async () => {
    const res = await handleRequest(new Request("http://localhost/health"));
    expect(res.status).toBe(200);
    expect((await res.json()) as any).toMatchObject({ status: "ok" });
  });

  test("unknown routes 404", async () => {
    const res = await handleRequest(new Request("http://localhost/nope"));
    expect(res.status).toBe(404);
  });

  test("CORS preflight", async () => {
    const res = await handleRequest(
      new Request("http://localhost/v1/chat/completions", { method: "OPTIONS" }),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});

// Live tests hit api.kimi.com; skipped unless KIMI_API_KEY is set.
describe("live upstream", () => {
  const auth = { Authorization: `Bearer ${API_KEY}` };

  live("fetches the model catalog", async () => {
    const models = await getModels(API_KEY!, true);
    expect(models.map((m) => m.id)).toContain("kimi-for-coding");
  });

  live(
    "proxies a non-streaming completion",
    async () => {
      const res = await handleRequest(
        new Request("http://localhost/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...auth },
          body: JSON.stringify({
            model: "kimi-for-coding",
            messages: [{ role: "user", content: "Reply with exactly: PONG" }],
            max_tokens: 512,
          }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.choices[0].message.content).toContain("PONG");
    },
    120_000,
  );

  live(
    "proxies a streaming completion",
    async () => {
      const res = await handleRequest(
        new Request("http://localhost/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...auth },
          body: JSON.stringify({
            model: "gpt-4o", // unknown -> remapped to the default coding model
            messages: [{ role: "user", content: "Reply with exactly: PONG" }],
            stream: true,
            max_tokens: 512,
          }),
        }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/event-stream");
      const text = await res.text();
      expect(text).toContain("data: ");
      expect(text.trimEnd()).toEndWith("data: [DONE]");
    },
    120_000,
  );

  live(
    "rejects an invalid key with 401",
    async () => {
      const res = await handleRequest(
        new Request("http://localhost/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer sk-kimi-bogus" },
          body: JSON.stringify({
            model: "kimi-for-coding",
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
      );
      expect(res.status).toBe(401);
    },
    60_000,
  );

  live(
    "proxies an Anthropic /v1/messages call",
    async () => {
      const res = await handleRequest(
        new Request("http://localhost/v1/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": API_KEY!,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: "k3[1m]", // suffix must be stripped or upstream 401s
            max_tokens: 512,
            messages: [{ role: "user", content: "Reply with exactly: PONG" }],
          }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.type).toBe("message");
      expect(body.content.some((b: any) => b.type === "text" && b.text.includes("PONG"))).toBe(
        true,
      );
    },
    120_000,
  );

  live(
    "proxies a streaming /v1/messages call",
    async () => {
      const res = await handleRequest(
        new Request("http://localhost/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...auth },
          body: JSON.stringify({
            model: "k3",
            max_tokens: 512,
            stream: true,
            messages: [{ role: "user", content: "Reply with exactly: PONG" }],
          }),
        }),
      );
      expect(res.status).toBe(200);
      // Kimi omits the optional space after "event:" - both forms are valid SSE.
      const text = await res.text();
      expect(text).toMatch(/event:\s?message_start/);
      expect(text).toMatch(/event:\s?message_stop/);
      const assembled = [...text.matchAll(/"type":"text_delta","text":"([^"]*)"/g)]
        .map((m) => m[1])
        .join("");
      expect(assembled).toContain("PONG");
    },
    120_000,
  );

  live(
    "proxies count_tokens",
    async () => {
      const res = await handleRequest(
        new Request("http://localhost/v1/messages/count_tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...auth },
          body: JSON.stringify({
            model: "k3",
            messages: [{ role: "user", content: "hello there" }],
          }),
        }),
      );
      expect(res.status).toBe(200);
      expect((await res.json()) as any).toHaveProperty("input_tokens");
    },
    60_000,
  );

  live(
    "exposes usage quota",
    async () => {
      const res = await handleRequest(new Request("http://localhost/v1/usages", { headers: auth }));
      expect(res.status).toBe(200);
      expect((await res.json()) as any).toHaveProperty("usage");
    },
    60_000,
  );
});
