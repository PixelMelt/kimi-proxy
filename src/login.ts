import { loadApiKey, saveApiKey } from "./apikey";
import { setUpstream } from "./device";
import { deviceLogin, loadToken } from "./oauth";
import { fetchUpstreamConfig } from "./upstream";

function argValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1];
  const inline = process.argv.find((a) => a.startsWith(`${flag}=`));
  return inline?.slice(flag.length + 1);
}

async function main() {
  // Storing an API key needs no network round-trip or identity config.
  const key = argValue("--api-key");
  if (key) {
    saveApiKey(key);
    console.log("API key saved to ~/.kimi/credentials/kimi-proxy-key");
    return;
  }

  console.log("Resolving kimi-code identity...");
  setUpstream(await fetchUpstreamConfig());

  const existingKey = loadApiKey();
  if (existingKey && !process.argv.includes("--force")) {
    console.log(
      "An API key is already configured (KIMI_API_KEY or ~/.kimi/credentials/kimi-proxy-key).",
    );
    console.log("It takes precedence over OAuth. Run with --force to log in via OAuth anyway.");
    return;
  }

  const existing = loadToken();
  if (existing) {
    const expiresIn = existing.expires_at - Date.now() / 1000;
    if (expiresIn > 60) {
      console.log(`Already logged in (token expires in ${Math.round(expiresIn / 60)} min)`);
      console.log("Run `bun run login --force` to re-login");
      if (!process.argv.includes("--force")) {
        return;
      }
      console.log("Forcing re-login...\n");
    }
  }

  await deviceLogin();
}

main().catch((e) => {
  console.error("Login failed:", e.message);
  process.exit(1);
});
