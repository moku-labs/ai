# claude

> Text provider over the local Claude Code CLI (`claude -p --output-format json`). Complex tier. Registers `("prompt-gen", "claude")` with the registry in `onInit`. No events. State: the teamclaude gate, only when `teamclaude` is set.

## Purpose

Claude Code runs on the user's Claude plan, so the marginal price of one answer is $0. `costUsd` is always `0`.
The CLI's own list-price figure (`total_cost_usd`) is kept in `meta.listCostUsd` for reference.

Each call owns one temp dir, `moku-claude-*`, under `workDir` (or `os.tmpdir()` when `workDir` is `""`):

1. `params.images` are copied in as `image-1.png`, `image-2.jpg`, ... Store paths have no extension, and the Read tool needs one.
2. `claude -p` runs with the dir as cwd. The dir is outside the repo, so no project `CLAUDE.md` is loaded.
3. The prompt goes to stdin, then stdin is closed. stdout is the JSON result.
4. The dir is removed in `finally`, on success and on every failure.

## Configuration

Set via `createApp({ pluginConfigs: { claude: { ... } } })`.

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `bin` | `string` | `"claude"` | Executable. A bare name is looked up on PATH. |
| `textModel` | `string` | `""` | Model when mapping gives none. `""` = no `--model`, the CLI's default. |
| `modelMap` | `Record<string, string>` | `{}` | Exact request-model id to claude model. Checked before the built-in mapping. |
| `timeoutMs` | `number` | `600_000` | Kill the CLI (SIGTERM) after this long. |
| `workDir` | `string` | `""` | Root for per-call temp dirs. `""` = `os.tmpdir()`. |
| `baseUrl` | `string` (optional) | absent | Set as `ANTHROPIC_BASE_URL` on the child only, e.g. a local proxy `http://127.0.0.1:3456`. Absent: the CLI's own endpoint. With `teamclaude` set, the child endpoint is `teamclaude.url`. |
| `teamclaude` | `{ url, ensure?, bin?, pollMs? }` (optional) | absent | Turns teamclaude mode on. Absent: off, the plugin behaves as before. See [teamclaude mode](#teamclaude-mode). |
| `teamclaude.url` | `string` | none | The proxy, e.g. `http://127.0.0.1:3456`. A trailing `/` is dropped. |
| `teamclaude.ensure` | `boolean` | `false` | Spawn `teamclaude server --headless` when a poll finds the proxy silent. |
| `teamclaude.bin` | `string` | `"teamclaude"` | Executable `ensure` spawns. |
| `teamclaude.pollMs` | `number` | `30_000` | Poll interval while the gate is closed. |

## Command

```
claude -p --output-format json --no-session-persistence
  --setting-sources user --strict-mcp-config --disable-slash-commands
  --system-prompt <request.system or the default>
  --restricted --tools Read --allowedTools Read --permission-prompts none    (with images)
  --tools ""                                                    (without images)
  [--model <mapped>] [--effort <low|medium|high>] [--json-schema <schema>]
```

- The default system prompt is `Answer the request directly. Output only the answer.` It replaces Claude Code's coding-agent prompt.
- No `--bare`: it disables OAuth, so plan billing breaks.
- The child gets the parent env without `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN`. Either one makes the CLI bill the API, not the plan.
- `ANTHROPIC_BASE_URL` is always removed from the inherited env. It is set again only from `baseUrl`, so a stray shell value never picks the endpoint.
- `--json-schema` carries `params.responseSchema` as compact JSON, without a top-level `$schema`. The CLI rejects
  that key. It accepts `propertyNames`, record maps and optional keys (checked live with 2.1.280). The schema is
  not in the prompt.
- The flag takes only a root `type: "object"`. Any other root, an array for example, goes in the prompt instead,
  with the answer rule. The zod check is the same.

## Params

| Param | Shape | Effect |
| --- | --- | --- |
| `params.images` | `ImageFile` or `ImageFile[]` | Copied into the call dir. The prompt lists them by relative path, to be read with the Read tool. |
| `params.responseSchema` | plain JSON-schema object | Passed as `--json-schema` when the root is `type: "object"`, else put in the prompt. The answer is `structured_output`. Without it, `result` is parsed with one ```` ```json ```` fence stripped. Either is checked with `z.fromJSONSchema(schema)`. `text` is the validated JSON, re-stringified. |
| `params.reasoning` | `"off" \| "low" \| "medium" \| "high"` | `--effort <x>`. `off` becomes `low`. Echoed in `meta.effort`. Absent: no flag. |
| `temperature` | number | Ignored. Listed in `meta.ignored`. |
| any other param | | Ignored. |

A bad `images`, `responseSchema` or `reasoning` throws a plain `Error` before anything is spawned, from `estimate()` too.

## Model mapping

| Request `model` | `--model` |
| --- | --- |
| a key of `modelMap` | `modelMap[model]` |
| none | `textModel` (none when `""`) |
| `anthropic/claude-opus-5.5` | `claude-opus-5-5` (prefix stripped, dots to dashes) |
| `claude-*`, `opus`, `sonnet`, `haiku`, `fable` | passed through |
| anything else, e.g. `openai/gpt-6-sol` | `textModel` (none when `""`) |

`meta.modelRequested` keeps the original id whenever the request names a model.

`meta.effort` holds the `--effort` level whenever one is passed, for example `"low"` for `reasoning: "off"`. No reasoning: no flag, no `meta.effort`.

## Result

```ts
{
  text: "ok",
  costUsd: 0,
  toolCalls: [],
  finishReason: "stop",
  usage: { promptTokens: 12, completionTokens: 3, cachedTokens: 0, cacheWriteTokens: 0, cachedReadTokens: 0 },
  meta: {
    provider: "claude",
    model: "claude-opus-5-5",
    modelRequested: "anthropic/claude-opus-5.5",
    effort: "low", // only when params.reasoning is set
    listCostUsd: 0.11422,
    usage: { inputTokens: 12, outputTokens: 3 },
    ignored: ["temperature"]
  }
}
```

`usage` is typed. `promptTokens` is `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`.
`completionTokens` is `output_tokens`. `cachedTokens` is `cache_read_input_tokens`. `cacheWriteTokens` is
`cache_creation_input_tokens`. A count the CLI does not report is 0. `meta.usage` keeps its old keys.
`cachedReadTokens` and `cachedWriteTokens` hold the same two cache counts only when the CLI reports them; otherwise the key is absent.

`toolCalls` is always `[]` and `finishReason` always `"stop"`. `cacheSystem` and `cacheTtl` are ignored.

## teamclaude mode

teamclaude is a local proxy that rotates Claude accounts. Set
`teamclaude: { url }` and every `claude -p` call goes through it, behind a gate.

```ts
const app = createApp({
  pluginConfigs: { claude: { teamclaude: { url: "http://127.0.0.1:3456", ensure: true } } }
});
```

**The gate is failure-driven.**

- It is created open. It reads no status at start, before a call or in `waitOpen`. While it is open, there are zero status requests.
- A call that fails with `offline` or `limit` closes it, and the call waits. Any other failure is thrown at once.
- Closed, there is ONE poll timer. The first tick comes `pollMs` after the close. Each tick sends at most one `GET <url>/teamclaude/status`, even with 100 callers waiting. All waiters share one promise.
- The status answers `defaultTarget: "<account>"`: the gate opens and the waiters retry. `defaultTarget: null`: every account is at its limit, the gate stays closed (`limit`). No answer, a non-2xx or no JSON: stays closed (`offline`).
- The wait has no cap. Abort the call's signal to stop waiting: it rejects with `signal.reason`.
- The poll timer keeps the process alive only while a call waits. `app.stop()` clears it and rejects the waiters.
- Every change is logged through `ctx.log`: `claude:teamclaude:gate-closed`, `claude:teamclaude:gate-open`.

In this mode `offline` and `limit` never leave `execute`, so promptGen never falls back on them. Params, model and
the one-turn check run once, before the gate. Each retry gets a fresh temp dir.

**`ensure`.** With `ensure: true`, a poll that finds the proxy silent runs `<bin> server --headless`, detached, with
stdout and stderr in `<workDir or os.tmpdir()>/teamclaude.log`. The first spawn of the process clears that file, later ones append.
Only one proxy at a time, and not again within 60 s of the last spawn. A missing binary logs one `claude:teamclaude:missing` error.
Nothing is installed and nobody is logged in. The proxy keeps running when the app stops.

**Port rule.** teamclaude has no `--port` flag. It reads its port from `~/.config/teamclaude.json` (`proxy.port`).
The port in `teamclaude.url` must match it. When the spawned proxy is alive and still silent, the plugin logs
`claude:teamclaude:no-answer` once and names this rule.

**`CLAUDE_CODE_MAX_RETRIES=1`.** On a closed port claude 2.1.347 retries for 184 s before it fails. With
`CLAUDE_CODE_MAX_RETRIES=1` it fails in 3.7 s (measured 2026-12-16, port 9). In this mode the child gets
`ANTHROPIC_BASE_URL=<teamclaude.url>` and `CLAUDE_CODE_MAX_RETRIES=1`. The value is exported as `TEAMCLAUDE_CHILD_ENV`
from the package root, so another caller of the same proxy (an Agent SDK chat) uses the same one.

```ts
import { TEAMCLAUDE_CHILD_ENV } from "@moku-labs/ai";
```

## API

```ts
app.claude.info(); // => { provider: "claude", configured: true }
```

`configured` is true when `bin` exists: a path-like bin is checked directly, a bare name is searched in PATH.
PATH is read through `ctx.env`.

```ts
await app.claude.teamclaude.waitOpen(signal); // resolves when the gate is open; at once when it is open or the mode is off
app.claude.teamclaude.state(); // => { status: "open", since } | { status: "closed", reason: "offline" | "limit", since } | { status: "off" }
app.claude.teamclaude.close("offline"); // a chat saw the proxy fail: close the same gate. No-op when the mode is off
```

`state()` reads the cache and never calls the proxy.

## Errors

stdout JSON is parsed first, even on a non-zero exit: the not-logged-in result exits 1 with valid JSON.

| Case | Error | promptGen |
| --- | --- | --- |
| `messages`, `tools` or `toolChoice` set (`estimate()` and `execute()`, before any spawn) | `PromptGenUnavailableError` `"unsupported"`, `[ai] Claude prompt-gen does not support messages or tools.` | falls back |
| `bin` not found | `PromptGenUnavailableError` `"missing"`, `[ai] Claude CLI not found: <bin>.` | falls back |
| Not logged in (`not logged in`, `/login`, `invalid api key`, status 401/403) | `PromptGenUnavailableError` `"auth"` | falls back |
| Plan or rate limit (`usage limit`, `limit reached`, `hit your limit`, `rate limit`, status 429) | `PromptGenUnavailableError` `"limit"` | falls back |
| Endpoint offline (`ECONNREFUSED`, `connection refused`, `unable to connect to api`, `overloaded_error`, `draining`) | `PromptGenUnavailableError` `"offline"`, `[ai] Claude CLI cannot reach its endpoint.` | falls back (teamclaude mode: the gate closes and the call is retried) |
| `bin` not executable | `TerminalProviderError` `[ai] Claude CLI could not start: <code>.` | rethrown |
| Other reported error | `TerminalProviderError` `[ai] Claude returned an error: <first line>.` | rethrown |
| No JSON, non-zero exit | `TerminalProviderError` with the last stderr line | rethrown |
| Empty answer | `TerminalProviderError` `[ai] Claude wrote no answer.` | rethrown |
| Answer off-schema or not JSON | `TerminalProviderError` `[ai] Claude answer does not match params.responseSchema.` | rethrown |
| Timeout | `RetryableProviderError` with `kind: "timeout"` | rethrown |

On a closed port claude 2.1.347 retries for about 3 minutes, then exits 1 with
`API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)`
(in `result` with `--output-format json`, `api_error: "connection_failed"`). That is the `"offline"` row.
A caller that must stay on claude passes `promptGen.generate(request, { provider: "claude", fallback: [] })`
and gets this error back instead of a switch to the next provider.
| Caller abort | `signal.reason`, unchanged | rethrown |

The login and limit patterns also apply to stderr when stdout is not JSON.

## Usage

```ts
import { createApp } from "@moku-labs/ai";

// claude is a default framework plugin: no `plugins` entry needed.
const app = createApp({
  pluginConfigs: {
    promptGen: { defaultProvider: "claude", fallback: ["codex"] },
    limits: { lanes: { "prompt-gen/claude": { concurrency: 2 } } }
  }
});

await app.promptGen.generate({
  prompt: "Score this frame.",
  model: "anthropic/claude-opus-5.5",
  params: { images: [frame], responseSchema: SCORE_SCHEMA, reasoning: "low" }
});
```

The `"prompt-gen/claude"` lane caps how many local claude processes run at once, for `generate` and for runner builds.

## Logging

`ctx.log.info("claude:prompt-gen:done", { model, chars })`. `chars` is the answer length. The prompt and the answer are never logged.

teamclaude mode: `claude:teamclaude:gate-closed` (warn, `{ reason }`), `claude:teamclaude:gate-open` (info, `{ closedMs }`),
`claude:teamclaude:spawned` (info, `{ pid, log }`), `claude:teamclaude:no-answer` (warn), `claude:teamclaude:missing` (error, `{ bin }`).

## Tests

Unit and integration tests use a fake `bin`: a small shell script written into a temp dir. The real claude is never called.
teamclaude tests add a `node:http` status server on 127.0.0.1 port 0 that counts requests, and a fake `teamclaude` bin. No network, $0.
