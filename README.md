![AI SLOP](resources/slop-warning-88x31.png)

# kimi-proxy

A local proxy in front of Kimi Code (`https://api.kimi.com/coding/v1`), speaking
both the **OpenAI** (`/v1/chat/completions`) and **Anthropic** (`/v1/messages`)
APIs, so either kind of client can talk to a Kimi coding subscription.

It presents itself as the current `kimi-code` CLI (the native binary installed by
`https://code.kimi.com/kimi-code/install.sh`, published as `@moonshot-ai/kimi-code`),
which replaced the legacy Python `kimi-cli`.

## Install

```bash
bun install
```

## Authenticate

Two options - an API key takes precedence over OAuth.

**API key** (recommended, no refresh needed):

```bash
export KIMI_API_KEY=sk-kimi-...        # or:
bun run login --api-key sk-kimi-...    # stores it in ~/.kimi/credentials/kimi-proxy-key (0600)
```

**OAuth device flow** (uses the kimi-code client id, browser sign-in):

```bash
bun run login
```

## Run

```bash
bun start          # or: bun run dev   (hot reload)
```

### Claude Code

Claude Code speaks the Anthropic API, so point `ANTHROPIC_BASE_URL` at the proxy
root (no `/v1` suffix - the client appends it):

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:8362 \
ANTHROPIC_AUTH_TOKEN=dummy \
ANTHROPIC_MODEL=k3 \
claude
```

### OpenAI clients

```bash
OPENAI_BASE_URL=http://127.0.0.1:8362/v1 \
OPENAI_API_KEY=dummy \
<your client>
```

Clients may also present their own `sk-kimi-...` key, in `Authorization: Bearer`
or `x-api-key`, which is forwarded upstream instead of the proxy's own
credential. Set `KIMI_ALLOW_CLIENT_KEY=0` to disable that.

## Endpoints

| Route                            | Notes                                                           |
| -------------------------------- | --------------------------------------------------------------- |
| `GET /health`                    | Status plus the active auth mode (`api_key` / `oauth` / `none`) |
| `GET /v1/models`                 | Live catalog from Kimi, cached 10 min, static fallback          |
| `POST /v1/chat/completions`      | OpenAI shape, streaming and non-streaming                       |
| `POST /v1/messages`              | Anthropic shape, streaming and non-streaming                    |
| `POST /v1/messages/count_tokens` | Anthropic token counting                                        |
| `GET /v1/usages`                 | Quota / rate-limit info for the current credential              |

## Model names

Known ids (`kimi-for-coding`, `kimi-for-coding-highspeed`, `k3`, `k3-256k`) pass
through untouched. Everything else is normalised before being forwarded:

- **Context-window suffixes are stripped** - `k3[1m]` (what Claude Code sends for
  a 1M-context model) is rejected outright by the upstream, so it becomes `k3`.
- **Namespaces are unwrapped** - `moonshot/k3` becomes `k3`.
- **Unknown names fall back** - `gpt-4o`, `claude-sonnet-4-5` and friends become
  `KIMI_DEFAULT_MODEL` (default `kimi-for-coding`).

Note that every model is thinking-only (`supports_thinking_type: "only"`), so
responses carry `reasoning_content` / `thinking` blocks and a small `max_tokens`
can be consumed entirely by reasoning before any text is produced.

## Environment

| Variable                | Default                          | Purpose                             |
| ----------------------- | -------------------------------- | ----------------------------------- |
| `KIMI_API_KEY`          | -                                | API key (also `KIMI_CODE_API_KEY`)  |
| `PORT`                  | `8362`                           | Listen port                         |
| `KIMI_DEFAULT_MODEL`    | `kimi-for-coding`                | Fallback for unknown model names    |
| `KIMI_ALLOW_CLIENT_KEY` | `1`                              | Forward a client-supplied `sk-` key |
| `KIMI_CODE_BASE_URL`    | `https://api.kimi.com/coding/v1` | Upstream API (also `KIMI_BASE_URL`) |
| `KIMI_CODE_OAUTH_HOST`  | `https://auth.kimi.com`          | OAuth host (also `KIMI_OAUTH_HOST`) |
| `KIMI_CODE_VERSION`     | resolved from the CDN            | Pin the impersonated client version |
| `KIMI_CODE_CLIENT_ID`   | kimi-code's client id            | OAuth client id                     |

The kimi-code version is resolved at boot from `code.kimi.com/kimi-code/latest`,
falling back to the npm registry and then to a pinned value in `src/upstream.ts`.

## Test

```bash
bun test                       # unit tests only
KIMI_API_KEY=sk-kimi-... bun test   # also runs live tests against api.kimi.com
```

## Develop

```bash
bun run typecheck              # tsc --noEmit
bun run format                 # prettier --write . (check only: bun run format:check)
bunx knip                      # unused exports / dead code
```

Source layout: `src/upstream.ts` (kimi-code identity), `src/device.ts` (device
headers), `src/apikey.ts` / `src/oauth.ts` (credentials), `src/auth.ts`
(credential resolution), `src/models.ts` (catalog + name mapping),
`src/proxy.ts` (HTTP routing), `src/login.ts` (login CLI).
