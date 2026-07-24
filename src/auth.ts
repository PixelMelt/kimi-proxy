import { loadApiKey } from "./apikey";
import { ensureFreshToken, loadToken } from "./oauth";

export type Credential = { type: "api_key"; token: string } | { type: "oauth"; token: string };

/**
 * An API key wins over stored OAuth credentials - it needs no refresh and is
 * what `kimi-code` itself prefers (`KIMI_API_KEY`).
 */
export async function resolveCredential(): Promise<Credential> {
  const apiKey = loadApiKey();
  if (apiKey) return { type: "api_key", token: apiKey };
  return { type: "oauth", token: await ensureFreshToken() };
}

export function credentialKind(): "api_key" | "oauth" | "none" {
  if (loadApiKey()) return "api_key";
  if (loadToken()) return "oauth";
  return "none";
}
