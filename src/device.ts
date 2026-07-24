import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { homedir, hostname, release as osRelease, type as osType } from "os";
import { randomUUID } from "crypto";
import { arch } from "process";
import type { UpstreamConfig } from "./upstream";

let _upstream: UpstreamConfig | null = null;

export function setUpstream(config: UpstreamConfig) {
  _upstream = config;
}

export function upstream(): UpstreamConfig {
  if (!_upstream) throw new Error("Upstream config not loaded. Call fetchUpstreamConfig() first.");
  return _upstream;
}

const KIMI_DIR = join(homedir(), ".kimi");
const KIMI_CODE_DIR = join(homedir(), ".kimi-code");
export const CREDENTIALS_DIR = join(KIMI_DIR, "credentials");
export const TOKEN_FILE = join(CREDENTIALS_DIR, "kimi-proxy.json");
export const API_KEY_FILE = join(CREDENTIALS_DIR, "kimi-proxy-key");
/** kimi-code writes its device id here; the legacy Python CLI used ~/.kimi. */
const DEVICE_ID_FILES = [join(KIMI_CODE_DIR, "device_id"), join(KIMI_DIR, "device_id")];

export function ensureDir(dir: string) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

function getDeviceId(): string {
  for (const file of DEVICE_ID_FILES) {
    if (existsSync(file)) {
      const id = readFileSync(file, "utf-8").trim();
      if (id) return id;
    }
  }
  const id = randomUUID();
  const target = DEVICE_ID_FILES[0]!;
  ensureDir(KIMI_CODE_DIR);
  writeFileSync(target, id, "utf-8");
  return id;
}

/** Mirrors kimi-code's deviceModel(): "<os> <release> <arch>". */
function deviceModel(): string {
  const os = osType();
  if (os === "Darwin") return `macOS ${osRelease()} ${arch}`;
  if (os === "Windows_NT") return `Windows ${osRelease()} ${arch}`;
  return `${os} ${osRelease()} ${arch}`.trim();
}

/** Strips non-ASCII, as kimi-code does before putting values in headers. */
function asciiHeader(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[^\x20-\x7E]/g, "").trim();
}

export function commonHeaders(): Record<string, string> {
  const u = upstream();
  return {
    "X-Msh-Platform": u.platform,
    "X-Msh-Version": u.version,
    "X-Msh-Device-Id": getDeviceId(),
    "X-Msh-Device-Name": asciiHeader(hostname()),
    "X-Msh-Device-Model": asciiHeader(deviceModel()),
    "X-Msh-Os-Version": asciiHeader(osRelease()),
  };
}

export function userAgent(): string {
  return upstream().userAgent;
}

export function kimiBaseUrl(): string {
  return upstream().baseUrl;
}
