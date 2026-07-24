import { resolveCredential, credentialKind, type Credential } from "./auth";
import { isApiKey } from "./apikey";
import { commonHeaders, kimiBaseUrl, setUpstream, userAgent } from "./device";
import { fetchUpstreamConfig } from "./upstream";
import { getModels, resolveModel, FALLBACK_MODELS } from "./models";

const DEFAULT_PORT = 8362;

let cachedCredential: Credential | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;

async function getCredential(): Promise<Credential> {
  if (!cachedCredential) cachedCredential = await resolveCredential();
  return cachedCredential;
}

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "*",
  };
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: corsHeaders() });
}

function errorResponse(message: string, type: string, status: number): Response {
  return json({ error: { message, type } }, status);
}

/**
 * A client may present its own `sk-kimi-...` key; otherwise the proxy's own
 * credential (KIMI_API_KEY or stored OAuth token) is used. Set
 * KIMI_ALLOW_CLIENT_KEY=0 to always use the proxy's own credential.
 */
function clientKey(req: Request): string | null {
  if (process.env.KIMI_ALLOW_CLIENT_KEY === "0") return null;
  const header = req.headers.get("authorization") ?? "";
  const bearer = header.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (isApiKey(bearer)) return bearer!;
  // Anthropic clients send the key here instead.
  const apiKeyHeader = req.headers.get("x-api-key")?.trim();
  return isApiKey(apiKeyHeader) ? apiKeyHeader! : null;
}

async function tokenFor(req: Request): Promise<string> {
  return clientKey(req) ?? (await getCredential()).token;
}

function upstreamHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "User-Agent": userAgent(),
    ...commonHeaders(),
    ...extra,
  };
}

export async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  switch (url.pathname) {
    case "/":
    case "/health":
      return json({ status: "ok", proxy: "kimi-openai-proxy", auth: credentialKind() });

    case "/v1/models":
    case "/models":
      return await handleModels(req);

    case "/v1/usages":
    case "/usages":
      return await handleUsages(req);

    case "/v1/chat/completions":
    case "/chat/completions":
      if (req.method !== "POST") break;
      return await proxyChatCompletions(req);

    // Anthropic Messages API - what Claude Code speaks. api.kimi.com/coding/v1
    // serves it natively, so this is a passthrough with the model normalised.
    case "/v1/messages":
    case "/messages":
      if (req.method !== "POST") break;
      return await proxyMessages(req, "/messages", url.search);

    case "/v1/messages/count_tokens":
    case "/messages/count_tokens":
      if (req.method !== "POST") break;
      return await proxyMessages(req, "/messages/count_tokens", url.search);
  }

  return errorResponse(`Not found: ${req.method} ${url.pathname}`, "invalid_request_error", 404);
}

async function handleModels(req: Request): Promise<Response> {
  let models = FALLBACK_MODELS;
  try {
    models = await getModels(await tokenFor(req));
  } catch (e: any) {
    console.warn(`[models] using fallback list: ${e.message}`);
  }
  return json({ object: "list", data: models });
}

/** Quota/limits for the current key - handy for checking a key works at all. */
async function handleUsages(req: Request): Promise<Response> {
  let token: string;
  try {
    token = await tokenFor(req);
  } catch (e: any) {
    return errorResponse(`Auth error: ${e.message}`, "auth_error", 401);
  }
  try {
    const res = await fetch(`${kimiBaseUrl()}/usages`, {
      headers: upstreamHeaders(token),
      signal: AbortSignal.timeout(20_000),
    });
    return new Response(await res.text(), {
      status: res.status,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  } catch (e: any) {
    return errorResponse(`Upstream request failed: ${e.message}`, "upstream_error", 502);
  }
}

async function proxyMessages(req: Request, path: string, search: string): Promise<Response> {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body", "invalid_request_error", 400);
  }

  let token: string;
  try {
    token = await tokenFor(req);
  } catch (e: any) {
    return errorResponse(`Auth error: ${e.message}`, "auth_error", 401);
  }

  const kimiModel = resolveModel(body.model, await getModels(token));
  const isStreaming = body.stream === true;
  const isCount = path.endsWith("count_tokens");

  if (!isCount) {
    console.log(
      `[proxy] ${isStreaming ? "stream" : "sync"} messages ${body.model ?? "(unset)"} -> ${kimiModel}`,
    );
  }

  // Anthropic clients negotiate features through these; pass them along.
  const passthrough: Record<string, string> = {
    "Content-Type": "application/json",
    "anthropic-version": req.headers.get("anthropic-version") ?? "2023-06-01",
  };
  const beta = req.headers.get("anthropic-beta");
  if (beta) passthrough["anthropic-beta"] = beta;

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${kimiBaseUrl()}${path}${search}`, {
      method: "POST",
      headers: upstreamHeaders(token, passthrough),
      body: JSON.stringify({ ...body, model: kimiModel }),
      signal: req.signal,
    });
  } catch (e: any) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    console.error("[proxy] upstream request failed:", e.message);
    return errorResponse(`Upstream request failed: ${e.message}`, "upstream_error", 502);
  }

  if (!upstreamRes.ok) {
    const errText = await upstreamRes.text();
    console.error(`[proxy] Kimi returned ${upstreamRes.status}:`, errText.slice(0, 500));
    return new Response(errText, {
      status: upstreamRes.status,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  }

  if (isStreaming) {
    return new Response(upstreamRes.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        ...corsHeaders(),
      },
    });
  }

  return new Response(await upstreamRes.text(), {
    status: 200,
    headers: { "Content-Type": "application/json", ...corsHeaders() },
  });
}

async function proxyChatCompletions(req: Request): Promise<Response> {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Invalid JSON body", "invalid_request_error", 400);
  }

  let token: string;
  try {
    token = await tokenFor(req);
  } catch (e: any) {
    return errorResponse(`Auth error: ${e.message}`, "auth_error", 401);
  }

  const kimiModel = resolveModel(body.model, await getModels(token));
  const isStreaming = body.stream === true;
  const kimiBody = { ...body, model: kimiModel };

  console.log(
    `[proxy] ${isStreaming ? "stream" : "sync"} ${body.model ?? "(unset)"} -> ${kimiModel}`,
  );

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${kimiBaseUrl()}/chat/completions`, {
      method: "POST",
      headers: upstreamHeaders(token, { "Content-Type": "application/json" }),
      body: JSON.stringify(kimiBody),
      signal: req.signal,
    });
  } catch (e: any) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    console.error("[proxy] upstream request failed:", e.message);
    return errorResponse(`Upstream request failed: ${e.message}`, "upstream_error", 502);
  }

  if (!upstreamRes.ok) {
    const errText = await upstreamRes.text();
    console.error(`[proxy] Kimi returned ${upstreamRes.status}:`, errText.slice(0, 500));
    return new Response(errText, {
      status: upstreamRes.status,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  }

  if (isStreaming) {
    return new Response(upstreamRes.body, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        ...corsHeaders(),
      },
    });
  }

  return new Response(await upstreamRes.text(), {
    status: 200,
    headers: { "Content-Type": "application/json", ...corsHeaders() },
  });
}

export async function startServer(port = parseInt(process.env.PORT || String(DEFAULT_PORT))) {
  console.log("Resolving kimi-code identity...");
  setUpstream(await fetchUpstreamConfig());

  const credential = await getCredential();
  console.log(`[auth] Using ${credential.type === "api_key" ? "API key" : "OAuth token"}`);

  // OAuth access tokens expire; API keys don't need refreshing.
  if (credential.type === "oauth") {
    refreshTimer = setInterval(async () => {
      try {
        cachedCredential = await resolveCredential();
      } catch (e) {
        console.error("[refresh] Failed:", e);
      }
    }, 60_000);
    refreshTimer.unref?.();
  }

  // Warm the model catalog so the first request doesn't pay for it.
  const models = await getModels(credential.token);
  console.log(`[models] ${models.map((m) => m.id).join(", ")}`);

  const server = Bun.serve({ port, fetch: handleRequest, idleTimeout: 0 });

  console.log(`\nKimi proxy running on http://localhost:${server.port}`);
  console.log(`  OpenAI    : POST /v1/chat/completions`);
  console.log(`  Anthropic : POST /v1/messages\n`);
  console.log(`To use with Claude Code:\n`);
  console.log(`  ANTHROPIC_BASE_URL=http://localhost:${server.port} \\`);
  console.log(`  ANTHROPIC_AUTH_TOKEN=dummy \\`);
  console.log(`  ANTHROPIC_MODEL=k3 claude\n`);

  return server;
}
