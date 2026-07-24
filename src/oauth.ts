import { readFileSync, writeFileSync, existsSync, chmodSync } from "fs";
import { join } from "path";
import { CREDENTIALS_DIR, TOKEN_FILE, commonHeaders, ensureDir, upstream } from "./device";

interface OAuthToken {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  scope: string;
  token_type: string;
}

export function loadToken(): OAuthToken | null {
  const candidates = [TOKEN_FILE, join(CREDENTIALS_DIR, "kimi-code.json")];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      return JSON.parse(readFileSync(file, "utf-8"));
    } catch {
      // corrupt file - fall through to the next candidate
    }
  }
  return null;
}

function saveToken(token: OAuthToken) {
  ensureDir(CREDENTIALS_DIR);
  writeFileSync(TOKEN_FILE, JSON.stringify(token, null, 2), "utf-8");
  try {
    chmodSync(TOKEN_FILE, 0o600);
  } catch {}
}

async function refreshAccessToken(token: OAuthToken): Promise<OAuthToken> {
  const u = upstream();
  const res = await fetch(`${u.oauthHost}/api/oauth/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": u.userAgent,
      ...commonHeaders(),
    },
    body: new URLSearchParams({
      client_id: u.clientId,
      grant_type: "refresh_token",
      refresh_token: token.refresh_token,
    }),
  });
  const data = (await res.json()) as any;
  if (res.status !== 200) {
    throw new Error(
      `Token refresh failed (${res.status}): ${data.error_description || JSON.stringify(data)}`,
    );
  }
  const refreshed: OAuthToken = {
    access_token: data.access_token,
    refresh_token: data.refresh_token ?? token.refresh_token,
    expires_at: Date.now() / 1000 + data.expires_in,
    scope: data.scope,
    token_type: data.token_type,
  };
  saveToken(refreshed);
  return refreshed;
}

export async function ensureFreshToken(): Promise<string> {
  let token = loadToken();
  if (!token) throw new Error("Not logged in. Run: bun run login (or set KIMI_API_KEY)");
  const now = Date.now() / 1000;
  if (token.expires_at && token.expires_at - now < 300) {
    console.log("[auth] Refreshing token...");
    token = await refreshAccessToken(token);
    console.log(
      "[auth] Token refreshed, expires in",
      Math.round(token.expires_at - Date.now() / 1000),
      "s",
    );
  }
  return token.access_token;
}

export async function deviceLogin(): Promise<OAuthToken> {
  const u = upstream();
  console.log("Starting Kimi Code OAuth login...\n");

  const authRes = await fetch(`${u.oauthHost}/api/oauth/device_authorization`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": u.userAgent,
      ...commonHeaders(),
    },
    body: new URLSearchParams({ client_id: u.clientId }),
  });
  const authData = (await authRes.json()) as any;
  if (authRes.status !== 200) {
    throw new Error(`Device authorization failed: ${JSON.stringify(authData)}`);
  }

  const { device_code, user_code, verification_uri_complete, interval: pollInterval } = authData;

  console.log("Open this URL in your browser to authorize:\n");
  console.log(`  ${verification_uri_complete}\n`);
  console.log(`User code: ${user_code}\n`);

  try {
    const proc = Bun.spawn(
      process.platform === "darwin"
        ? ["open", verification_uri_complete]
        : process.platform === "win32"
          ? ["cmd", "/c", "start", verification_uri_complete]
          : ["xdg-open", verification_uri_complete],
      { stdout: "ignore", stderr: "ignore" },
    );
    await proc.exited;
  } catch {}

  const wait = Math.max(pollInterval || 5, 1) * 1000;
  console.log("Waiting for authorization...");

  while (true) {
    await Bun.sleep(wait);
    const tokenRes = await fetch(`${u.oauthHost}/api/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": u.userAgent,
        ...commonHeaders(),
      },
      body: new URLSearchParams({
        client_id: u.clientId,
        device_code,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }),
    });
    const tokenData = (await tokenRes.json()) as any;

    if (tokenRes.status === 200 && tokenData.access_token) {
      const token: OAuthToken = {
        access_token: tokenData.access_token,
        refresh_token: tokenData.refresh_token,
        expires_at: Date.now() / 1000 + tokenData.expires_in,
        scope: tokenData.scope,
        token_type: tokenData.token_type,
      };
      saveToken(token);
      console.log("\nLogged in successfully!");
      return token;
    }

    const error = tokenData.error;
    if (error === "expired_token") {
      throw new Error("Device code expired. Please try again.");
    }
    if (error && error !== "authorization_pending" && error !== "slow_down") {
      throw new Error(`Authorization failed: ${tokenData.error_description || error}`);
    }
    process.stdout.write(".");
  }
}
