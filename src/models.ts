import { commonHeaders, userAgent, kimiBaseUrl } from "./device";

export interface ModelEntry {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  display_name?: string;
  context_length?: number;
}

/** Used until the live catalog is fetched, and if that fetch ever fails. */
export const FALLBACK_MODELS: ModelEntry[] = [
  { id: "kimi-for-coding", object: "model", created: 1761264000, owned_by: "moonshot" },
  { id: "kimi-for-coding-highspeed", object: "model", created: 1761264000, owned_by: "moonshot" },
  { id: "k3", object: "model", created: 1761264000, owned_by: "moonshot" },
  { id: "k3-256k", object: "model", created: 1761264000, owned_by: "moonshot" },
];

export const DEFAULT_MODEL = () => process.env.KIMI_DEFAULT_MODEL || "kimi-for-coding";

const CATALOG_TTL_MS = 10 * 60 * 1000;

let cached: { models: ModelEntry[]; at: number } | null = null;

/**
 * Maps whatever model the client asked for onto something Kimi accepts.
 *
 * Exact ids pass through. Namespaced ids ("moonshot/k3", "kimi/k3") are
 * unwrapped, as are Claude Code's context-window suffixes ("k3[1m]"), which
 * the upstream rejects outright. Anything unknown - including the `gpt-*` /
 * `claude-*` names clients hardcode - falls back to the default coding model.
 */
export function resolveModel(requested: unknown, known: ModelEntry[] = FALLBACK_MODELS): string {
  const fallback = DEFAULT_MODEL();
  if (typeof requested !== "string" || requested.trim() === "") return fallback;

  const ids = new Set(known.map((m) => m.id));
  const raw = requested.trim();
  if (ids.has(raw)) return raw;

  // "moonshot/k3[1m]" -> "k3"
  const bare = raw.slice(raw.lastIndexOf("/") + 1).replace(/\[[^\]]*\]$/, "");
  if (ids.has(bare)) return bare;

  // "kimi-k3" / "kimi-for-coding-latest" -> nearest known id
  const stripped = bare.replace(/^kimi-/, "");
  if (ids.has(stripped)) return stripped;

  return fallback;
}

export async function fetchModels(token: string): Promise<ModelEntry[]> {
  const res = await fetch(`${kimiBaseUrl()}/models`, {
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": userAgent(),
      ...commonHeaders(),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GET /models -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as any;
  const data = Array.isArray(body?.data) ? body.data : [];
  const models: ModelEntry[] = data
    .filter((m: any) => typeof m?.id === "string")
    .map((m: any) => ({
      id: m.id,
      object: "model" as const,
      created: typeof m.created === "number" ? m.created : 0,
      owned_by: m.owned_by ?? "moonshot",
      ...(m.display_name ? { display_name: m.display_name } : {}),
      ...(m.context_length ? { context_length: m.context_length } : {}),
    }));
  if (models.length === 0) throw new Error("model catalog was empty");
  return models;
}

/** Cached catalog; never throws - stale or fallback data beats a 500. */
export async function getModels(token: string, force = false): Promise<ModelEntry[]> {
  const now = Date.now();
  if (!force && cached && now - cached.at < CATALOG_TTL_MS) return cached.models;
  try {
    const models = await fetchModels(token);
    cached = { models, at: now };
    return models;
  } catch (e: any) {
    console.warn(`[models] catalog refresh failed: ${e.message}`);
    return cached?.models ?? FALLBACK_MODELS;
  }
}

export function resetModelCache() {
  cached = null;
}
