import { readFileSync, writeFileSync, existsSync, chmodSync } from "fs";
import { API_KEY_FILE, CREDENTIALS_DIR, ensureDir } from "./device";

/** Kimi Code API keys are `sk-kimi-...`; accept any non-empty string though. */
export function isApiKey(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().startsWith("sk-");
}

export function loadApiKey(): string | null {
  const fromEnv = process.env.KIMI_API_KEY || process.env.KIMI_CODE_API_KEY;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  if (existsSync(API_KEY_FILE)) {
    const key = readFileSync(API_KEY_FILE, "utf-8").trim();
    if (key) return key;
  }
  return null;
}

export function saveApiKey(key: string) {
  ensureDir(CREDENTIALS_DIR);
  writeFileSync(API_KEY_FILE, key.trim(), "utf-8");
  try {
    chmodSync(API_KEY_FILE, 0o600);
  } catch {}
}
