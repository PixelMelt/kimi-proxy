/**
 * Resolves the identity the proxy presents to Kimi's servers.
 *
 * The Python `kimi-cli` this proxy originally impersonated is now legacy: the
 * shipping client is `kimi-code` (https://code.kimi.com/kimi-code/install.sh),
 * a native binary published as `@moonshot-ai/kimi-code`. Its identity values
 * are compiled into that binary rather than published as scrapeable source, so
 * they are pinned here and only the version is resolved at runtime.
 */

const LATEST_URL = "https://code.kimi.com/kimi-code/latest";
const NPM_LATEST_URL = "https://registry.npmjs.org/@moonshot-ai/kimi-code/latest";

/** Values mirrored from the kimi-code bundle (dist/main.mjs). */
export const PINNED = {
  version: "0.29.1",
  userAgentProduct: "kimi-code-cli",
  platform: "kimi_code_cli",
  clientId: "17e5f671-d194-4dfb-9706-5516cb48c098",
  oauthHost: "https://auth.kimi.com",
  baseUrl: "https://api.kimi.com/coding/v1",
} as const;

export interface UpstreamConfig {
  version: string; // e.g. "0.29.1"
  userAgent: string; // e.g. "kimi-code-cli/0.29.1"
  platform: string; // X-Msh-Platform value
  clientId: string; // OAuth client ID
  oauthHost: string; // e.g. "https://auth.kimi.com"
  baseUrl: string; // e.g. "https://api.kimi.com/coding/v1"
  /** Where the version came from: the CDN, npm, an env override, or the pin. */
  versionSource: "cdn" | "npm" | "env" | "pinned";
}

const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

async function fetchText(url: string, timeoutMs = 10_000): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return res.text();
}

/** CDN first (what install.sh uses), npm as a backstop, else the pin. */
export async function resolveVersion(): Promise<{
  version: string;
  source: UpstreamConfig["versionSource"];
}> {
  const override = process.env.KIMI_CODE_VERSION;
  if (override) return { version: override.trim(), source: "env" };

  try {
    const version = (await fetchText(LATEST_URL)).trim();
    if (VERSION_RE.test(version)) return { version, source: "cdn" };
    console.warn(`[upstream] ${LATEST_URL} returned an unexpected value; trying npm`);
  } catch (e: any) {
    console.warn(`[upstream] version lookup failed (${e.message}); trying npm`);
  }

  try {
    const meta = JSON.parse(await fetchText(NPM_LATEST_URL));
    const version = String(meta?.version ?? "").trim();
    if (VERSION_RE.test(version)) return { version, source: "npm" };
  } catch (e: any) {
    console.warn(`[upstream] npm lookup failed (${e.message})`);
  }

  console.warn(`[upstream] falling back to pinned version ${PINNED.version}`);
  return { version: PINNED.version, source: "pinned" };
}

export async function fetchUpstreamConfig(): Promise<UpstreamConfig> {
  const { version, source } = await resolveVersion();

  const config: UpstreamConfig = {
    version,
    userAgent: `${PINNED.userAgentProduct}/${version}`,
    platform: PINNED.platform,
    clientId: process.env.KIMI_CODE_CLIENT_ID || PINNED.clientId,
    oauthHost: stripTrailingSlash(
      process.env.KIMI_CODE_OAUTH_HOST || process.env.KIMI_OAUTH_HOST || PINNED.oauthHost,
    ),
    baseUrl: stripTrailingSlash(
      process.env.KIMI_CODE_BASE_URL || process.env.KIMI_BASE_URL || PINNED.baseUrl,
    ),
    versionSource: source,
  };

  console.log(`[upstream] kimi-code v${config.version} (${config.versionSource})`);
  console.log(`[upstream] User-Agent: ${config.userAgent}`);
  console.log(`[upstream] Base URL: ${config.baseUrl}`);

  return config;
}
