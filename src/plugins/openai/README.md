# openai

> OpenAI provider adapter — one plugin, five capabilities: voiceover (tts), translate, prompt-gen, image and watch via the official `openai` SDK.

## Purpose

`openai` is a provider plugin: it owns every OpenAI capability in the build system through the
official fetch-based `openai` SDK (v5+, no axios). It does not define any task of its own —
instead it implements the task-owned contracts of five task plugins and registers a handler for
each in `onInit`: `("voiceover", "openai")` from the tts submodule, `("translate", "openai")` over
Chat Completions, `("prompt-gen", "openai")` over the Responses API (GPT-6 tool calling
requires Responses), `("image", "openai")` over the Images API, registered with
`{ default: false }`, and `("watch", "openai")` over the Responses API with the `video_read` tool. Task facades (`app.voiceover`,
`app.translate`, `app.promptGen`, `app.image`, `app.watch`) and the `runner` pipeline resolve those handlers through the
`registry` — consumers never call this plugin's handlers directly.

The plugin earns its Complex tier by covering five capabilities behind one shared boundary:
submodules never import each other; the lazy SDK client (`client.ts`) and the bundled price table
plus cost math (`prices.ts`) live at the plugin root and are shared by all five handlers. The
plugin's job is to translate each task contract into SDK calls, price every request in USD (both
pre-flight estimates for the runner's budget gate and usage-based actual costs), and map every
SDK failure onto the runner's retry taxonomy — with strict redaction (prompts, completions, and
API keys never appear in errors, logs, or result metadata).

## Configuration

Configured under the `openai` key of `pluginConfigs`.

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `apiKeyEnv` | `string` | `"OPENAI_API_KEY"` | Name of the env var holding the API key. Resolved via `ctx.env.get` at request time — never at init, never logged or echoed. |
| `baseUrl` | `string` (optional) | `undefined` | API base URL override for proxies / OpenAI-compatible endpoints. When omitted, the SDK's default OpenAI endpoint is used. |
| `models` | `{ tts: string; chat: string }` | `{ tts: "gpt-4o-mini-tts", chat: "gpt-4o-mini" }` | Default model per capability. Every request may override via its own `model` field. |
| `timeoutMs` | `number` | `60_000` | Request timeout for tts and translate, ms — the SDK client's own `timeout` option. A timeout surfaces as a retryable error. |
| `promptGenTimeoutMs` | `number` | `900_000` | Request timeout for prompt-gen, ms, passed on each `responses.create` call: reasoning calls run for minutes. |
| `imageTimeoutMs` | `number` | `300_000` | Request timeout for image calls, ms, passed on each `images.edit` / `images.generate` call. One call took 13-25 s in research2 (41 calls); high quality runs longer. A timeout is a terminal 408, see `## Image`. |
| `watchTimeoutMs` | `number` | `600_000` | Request timeout for one model call of a watch, ms. A timeout is a terminal 408, see `## Watch`. |
| `imagePriceOverrides` | `Record<string, Partial<ImagePrice>>` | `{}` | Image price overrides keyed by the **sent** model id (`gpt-image-2.6-sunburst`). Merged field by field over the bundled row (`textInPerM`, `imageInPerM`, `textOutPerM`, `imageOutPerM`); `estimateUsd` is one field, so it is replaced whole. |
| `priceOverrides` | `Record<string, { inputPerM?, cachedInputPerM?, cacheWritePerM?, cacheWrite12hPerM?, outputPerM?, ttsPerMChars? }>` | `{}` | USD price overrides by model, merged field-by-field over the bundled table. Required for custom/unlisted models — an unpriced model costs $0 (prompt-gen logs `openai:prompt-gen:unpriced` once per model). |

### Environment variables

- **`OPENAI_API_KEY`** (or whatever `apiKeyEnv` names) — the API key. Read lazily through
  `ctx.env` on the first `execute()` call; `info()` and every `estimate()` work without it.
  When unset at execute time, the pinned two-line error is thrown:

  ```
  [ai] OPENAI_API_KEY is not set.
    Export it or set config.apiKeyEnv to the variable that holds your key.
  ```

  prompt-gen `execute` throws `PromptGenUnavailableError` with reason `"auth"` instead, so a
  `promptGen` fallback chain moves on (for example to `fal`):

  ```
  [ai] OPENAI_API_KEY is not set.
    Export it, or use another prompt-gen provider.
  ```

### Account pools

M0 has no account pools: the plugin holds a single API key and the runner schedules its work on
the lane `"{task}/openai/default"` (the literal `"default"` account). Multi-account rotation is a
lane-level concern that arrives with pools — nothing in this plugin's config addresses it yet.

### Bundled price table

`prices.ts` ships USD prices per one million tokens / characters; `config.priceOverrides` merges
over it (computed once, cached in state):

| Model | Input /M | Cached input /M | Cache write 30m /M | Cache write 12h /M | Output /M | TTS /M chars |
|-------|----------|-----------------|--------------------|--------------------|-----------|--------------|
| `gpt-6.3-astra` | $8 | $0.40 | $10 | $20 | $40 | — |
| `gpt-6-astra` | $10 | $1 | $12.50 | $25 | $50 | — |
| `gpt-6.1-sol` | $2 | $0.10 | $2.50 | $5 | $10 | — |
| `gpt-6-sol` | $2 | $0.20 | $2.50 | $5 | $10 | — |
| `gpt-6-luna` | $0.10 | $0.01 | $0.125 | $0.25 | $0.50 | — |
| `gpt-4o-mini` | $0.15 | $0.075 | — | — | $0.60 | — |
| `gpt-4o` | $2.50 | $1.25 | — | — | $10.00 | — |
| `gpt-4o-mini-tts` | — | — | — | — | — | $15 |
| `tts-1` | — | — | — | — | — | $15 |
| `tts-1-hd` | — | — | — | — | — | $30 |

- **Long context:** a GPT-6 request above 272K input tokens pays every input-side rate ×2 and
  the output rate ×1.5.
- **Missing cache rates** fall back to the next rate up: cached input → input, 30m write → input,
  12h write → 30m write.
- Token counts for estimates use a `chars / 4` heuristic (`estimateTokenCount`) — a fast,
  dependency-free approximation, not a real tokenizer.

## API reference

### `app.openai.info()`

```ts
info(): { provider: "openai"; configured: boolean; models: { tts: string; chat: string } };
```

Provider health/info snapshot — the plugin's only public API method. `configured` is
`ctx.env.get(config.apiKeyEnv) !== undefined`; the call never throws and never constructs the
SDK client.

```ts
app.openai.info();
// => { provider: "openai", configured: true, models: { tts: "gpt-4o-mini-tts", chat: "gpt-4o-mini" } }
```

### Registered handlers

Everything else the plugin does is exposed through the five handlers it registers with the
registry. Each implements its task's contract (`estimate` + `execute`) and is reached via that
task's facade or the runner — with `provider: "openai"`.

#### `("voiceover", "openai")` — `tts/handler.ts`, implements `VoiceoverHandler`

```ts
estimate(request: VoiceoverRequest): { usd: number };
execute(request: VoiceoverRequest, opts: { signal?: AbortSignal }): Promise<VoiceoverResult>;
```

- **estimate** — `text.length` characters x the model's `ttsPerMChars` price. Deterministic:
  OpenAI tts pricing is per character, so estimate and actual cost use the same formula.
- **execute** — calls `audio.speech.create` and returns `{ audio: Uint8Array, mimeType, costUsd,
  meta: { characters, model } }`. Model resolves from `request.model ?? config.models.tts`.
  Format mapping: `"wav"` → `wav` (`audio/wav`), `"ogg"` → `opus` (`audio/ogg`, OpenAI's closest
  container-compatible codec), omitted/`"mp3"` → `mp3` (`audio/mpeg`).
- **throws** — missing-key error, or a classified provider error (see below).

```ts
const result = await app.voiceover.generate(
  { text: "Hello!", voice: "alloy", format: "mp3" },
  { provider: "openai" }
);
// result.audio: Uint8Array, result.mimeType: "audio/mpeg", result.costUsd: number
```

#### `("translate", "openai")` — `translate/handler.ts`, implements `TranslateHandler`

```ts
estimate(request: TranslateRequest): { usd: number };
execute(request: TranslateRequest, opts: { signal?: AbortSignal }): Promise<TranslateResult>;
```

- **estimate** — `chars / 4` token heuristic for the system prompt + input text (input) and the
  source text again (output — translated output is assumed the same order of magnitude), priced
  at the chat model's per-million-token rates.
- **execute** — calls `chat.completions.create` with a fixed translation system prompt
  (`sourceLang` interpolated, or "auto-detect" when omitted; `targetLang` required) and
  `temperature: 0` (translation needs no creative sampling). Returns `{ text, costUsd, meta:
  { model, promptTokens, completionTokens } }`. Cost is usage-based when the provider reports
  `usage`, else falls back to the heuristic. `detectedSourceLang` is intentionally never set — a
  chat completion gives no reliable signal for it.
- **throws** — missing-key error, classified provider errors, `TerminalProviderError` when the
  response has no choices, `FlaggedProviderError` when the model returns a non-null `refusal`.

```ts
const result = await app.translate.generate(
  { text: "Hello, world!", targetLang: "es" },
  { provider: "openai" }
);
// result.text: "Hola, mundo!", result.costUsd from reported usage
```

#### `("prompt-gen", "openai")` — `prompt-gen/handler.ts`, implements `PromptGenHandler`

```ts
estimate(request: PromptGenRequest): { usd: number };
execute(request: PromptGenRequest, opts: { signal?: AbortSignal }): Promise<PromptGenResult>;
```

Calls the **Responses API** (`responses.create`) with `store: false` and
`timeout: config.promptGenTimeoutMs`. It reads the same request contract as fal's prompt-gen, so
the studio switches provider by name only.

**Models** (`models.ts`). `model` defaults to `config.models.chat`; an `openai/<id>`
alias is sent as `<id>`.

| Model | Kind | `params.reasoning: "off"` sends | `temperature` |
|-------|------|----------------------------------|---------------|
| `gpt-6.3-astra`, `gpt-6-astra`, `gpt-6.1-sol` | GPT-6 reasoning | effort `low` (`none` is a 400 there) | never sent |
| `gpt-6-sol`, `gpt-6-luna` | GPT-6 reasoning | effort `none` | never sent |
| any other (gpt-4o family) | chat | no `reasoning` field | forwarded when set |

**Params** (every other param is ignored):

| Param | Type | Default | Sent as |
|-------|------|---------|---------|
| `params.reasoning` | `"off" \| "low" \| "medium" \| "high"` | `"medium"` | `reasoning.effort` + `include: ["reasoning.encrypted_content"]` (GPT-6 only) |
| `params.max_tokens` | positive integer | `32_000` | `max_output_tokens` |
| `params.responseSchema` | JSON schema object | none | `text.format: { type: "json_schema", name: "answer", schema, strict }` |
| `params.strictSchema` | `boolean` | `false` | `strict` of the format above |
| `params.images` | `{ path, mimeType, hash }` or a list | none | `input_image` base64 data URLs after the prompt text |

**Request mapping** (`prompt-gen/request.ts`):

- `system` → a developer message (`input_text`). `cacheSystem` adds
  `prompt_cache_breakpoint: { mode: "explicit" }` on GPT-6 models.
- A text part with `cache: true` gets the same breakpoint on GPT-6 (ignored on gpt-4o models).
  More than 4 marks in one request: the first 4 in request order are kept, the system first.
- `cacheTtl` is ignored on openai.
- `prompt` → a user message; with `messages` the prompt is ignored and the turns are sent:
  user parts, assistant text, `function_call { call_id, name, arguments }` (without ids), and
  `function_call_output { call_id, output }` with a string or `input_text` / `input_image` parts.
  Image parts are read from disk as data URLs.
- **Reasoning replay:** the reasoning items of a tool-call answer are kept in plugin state under
  the answer's first call id (at most 500 turns, oldest dropped) and sent back before that turn's
  assistant text and function calls, in the order the model produced them. After a restart they
  are gone and the turn is sent without them, which OpenAI accepts.
- `tools` → `{ type: "function", name, description, parameters, strict: false }`; `toolChoice` →
  `"auto"` / `"none"` / `"required"` / `{ type: "function", name }`.
- Refused before any I/O with a terminal 400: an empty prompt or empty `messages`, a bad
  `params.reasoning`, a `responseSchema` that is not an object, `params.images` with `messages`, an
  image that is not `{ path, mimeType, hash }`.

**Answer** (`answer.ts`):

| Answer | Result |
|--------|--------|
| `output_text` parts of the messages | `text`, joined |
| `function_call` items | `toolCalls` (`arguments` not JSON → `ToolArgumentsError`) |
| function calls present | `finishReason: "tool_calls"` |
| `incomplete` + `max_output_tokens` | `finishReason: "length"` |
| `completed` | `finishReason: "stop"`; anything else `"other"` |
| a `refusal` part, or `incomplete` + `content_filter` | `FlaggedProviderError` |
| `failed` | `TerminalProviderError` with the error code |

**Usage and cost.** `usage.promptTokens` is `input_tokens` (all input), `cachedReadTokens` is
`input_tokens_details.cached_tokens`, `cachedWriteTokens` is `.cache_write_tokens`, each set only
when reported. Cost = uncached input × input + cache reads × cached input + 30m writes × write 30m
+ 12h writes × write 12h + output × output, with the long-context tier above. Writes split by
`cache_write_tokens_details.ttl_30m_tokens` / `ttl_12h_tokens`; without a breakdown every write is
a 30m write. No usage in the answer: chars/4 of what was sent and received.

**Estimate** — offline, no key: chars/4 of all input text plus 1 600 tokens per image in,
`max_output_tokens` out, at the model's price (an upper bound).

**Errors** — a missing key is `PromptGenUnavailableError` (`"auth"`, see above); SDK errors use
the classification table below.

```ts
const result = await app.promptGen.generate(
  { prompt: "Describe a sunset over the ocean.", temperature: 0.7 },
  { provider: "openai" }
);

// GPT-6 Astra with a schema and a frame to check.
const review = await app.promptGen.generate(
  {
    prompt: "Is the subject in frame?",
    model: "gpt-6-astra",
    params: {
      reasoning: "high",
      responseSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      images: [{ path: "frames/s3-012.png", mimeType: "image/png", hash: "9f2c1a" }]
    }
  },
  { provider: "openai" }
);
```

## Image

`("image", "openai")` — `image/handler.ts`, implements `ImageHandler` (`estimate` + `execute`, no job
form: one call answers in seconds). It calls the Images API directly, takes `markup`, and prices the
call from `usage`. **openai is never the image default:** it registers with `{ default: false }`, so
`registry.providers("image")` lists it last and a build item with no `provider` keeps landing on
`codex`. Name it with `provider: "openai"`.

```ts
estimate(request: ImageRequest): { usd: number };
execute(request: ImageRequest, opts: { signal?: AbortSignal }): Promise<ImageResult>;
```

**Model** (`image/models.ts`). `gpt-image-2.6-sunburst` is the only GPT Image model the key sees
(checked 2026-12-09).

| Request `model` | Sent as |
|---|---|
| absent | `gpt-image-2.6-sunburst` |
| `gpt-image-2.6` | `gpt-image-2.6-sunburst` |
| `gpt-image-2.6-sunburst` | the same |
| anything else | 400 `[ai] openai image model "<model>" is not supported.` |

**Request mapping** (`image/request.ts`, pure, no I/O). Every refusal is a `TerminalProviderError`
with status 400, thrown by `estimate` and by `execute` before the key or any file is read.

| Request | OpenAI field | Rule |
|---|---|---|
| `prompt` + `negative` | `prompt` | `"<prompt>\n\nAvoid: <negative>"` |
| `refs` | `image` (`image[]` parts) | With refs: `POST /v1/images/edits` (multipart). Without: `POST /v1/images/generations` (JSON). More than 16 refs is refused. |
| `markup` | `markup` (file) | Edits only. |
| `aspect` | `size` | See the sizes table. Absent: `9:16`. |
| `params.resolution` | `size` | `"1080"` (or the number `1080`), `"2K"`, `"1K"`, `"4K"`, or absent. The same set fal's `gpt-image-2.6` row takes. Anything else is refused. |
| `params.quality` | `quality` | `low`, `medium`, `high`, `xhigh`, `max`, `auto` (fal's `GPT_QUALITIES`). Absent: `medium`. |
| `params.output_format` | `output_format` | `png`, `jpeg`, `webp`. Absent: not sent. |
| `params.complexity` | `complexity` | `low`, `medium`, `high`. Absent: not sent. |
| `params.background` | `background` | `transparent`, `opaque`, `auto`. Absent: not sent. |
| `params.moderation` | `moderation` | `low`, `auto`. Absent: not sent. |
| `params.input_fidelity` | `input_fidelity` | `high`, `low`, edits only. Absent or no refs: not sent. |
| other `params` keys | none | Never sent. |
| always | `n: 1` | |

Sizes, copied from fal's GPT Image 2.6 tables (`GPT_26_1080_SIZES`, `GPT_2K_SIZES`), so a build
file moves from fal to openai with the same params. `1K` and `4K` send the 1080 size, as fal does
(it ignores both for GPT Image). With a `markup` the size is still sent from this table: the
caller makes the markup the same size as `refs[0]`.

| aspect | `1080`, `1K`, `4K`, absent | `2K` |
|---|---|---|
| `9:16` | `1088x1920` | `1152x2048` |
| `16:9` | `1920x1088` | `2048x1152` |
| `1:1` | `1088x1088` | `2048x2048` |
| `3:4` | `1440x1920` | `1536x2048` |
| `4:3` | `1920x1440` | `2048x1536` |

**Not verified on the direct API:** `2K` sizes and the qualities `xhigh` and `max`. No paid call
has sent them; research2 (2026-12-09) tested only `medium` at `1088x1920`. They are copied from
fal so the params match; OpenAI may refuse them with a 400.

**Markup, and why not mask.** `markup` is a transparent PNG with annotations only (circles,
arrows), the same size as `refs[0]`. It guides the edit of `refs[0]`, so it needs a ref. Three
refusals, in this order:

| # | When | Message |
|---|---|---|
| 1 | `markup` and `mask` both set | `[ai] openai image takes input.markup or input.mask, not both.` |
| 2 | `markup` or `mask` with no refs | `[ai] openai image input.<kind> edits input.refs[0], but there are no refs.` |
| 3 | `mask` set | `[ai] openai image does not take input.mask.` followed by `Use input.markup, or provider "fal" with model "gpt-image-2.6" for a mask.` |

OpenAI reads a mask by transparency; the contract's mask is white and black (fal). Converting
would need image decoding, so openai refuses it.

**Unresolved files.** `estimate` accepts a `$ref` / `$file` object in `refs` or `markup`: the
runner estimates the unresolved form. `execute` refuses it before the key is read:
`[ai] openai image got an unresolved reference.`

**Estimate and cost** (`prices.ts`). `estimate` is a fixed upper bound by quality: `low` and
`medium` 0.15, `high` and `auto` 0.35, `xhigh` 0.5, `max` 0.7 USD. Medium 0.15 is above the
highest of 41 measured medium calls (0.133); low equals medium because input tokens dominate with
refs. **High and auto are a guess** (output about 4x medium). **`xhigh` and `max` are an upper
bound above high, not measured.** The estimate does not grow with `2K`, also not measured. A token-based estimate would need the size of each ref in image
tokens, which is unknown before the call. The journal gets the real cost from `usage`:

```
cost = (text in x 5 + image in x 8 + text out x 10 + image out x 30) / 1_000_000
```

A missing count is 0. Without `output_tokens_details`, all `output_tokens` are priced as image out.
The same formula research2 used on 41 real calls: 338 text in, 3044 image in and 994 image out
cost 0.055862 USD. An answer with no `usage` costs the estimate, and `openai:image:no-usage`
`{ model }` is logged once per model.

**Result.** `image` is the decoded `data[0].b64_json`; `mimeType` follows the sent `output_format`
(`jpeg`, `webp`, else `image/png`); `costUsd` is the actual cost. `meta` is
`{ model, endpoint: "edits" | "generations", size, quality, usage: { textIn, imageIn, textOut, imageOut } }`,
never the prompt, and `usage` is left out when the answer had none. An answer with no
`data[0].b64_json` throws `[ai] OpenAI returned no image.`

**Errors.** 401 and 403 are `TerminalProviderError` with that status, 429 is a
`RetryableProviderError` (429), `moderation_blocked` is a `FlaggedProviderError`. **A timeout is
terminal, never retried:** `TerminalProviderError("[ai] OpenAI image request timed out.", 408)`,
because the call may already be billed. The studio falls back to fal on its own rules. SDK
`maxRetries` stays 0.

```ts
// Fix one frame: the keyframe and a face to keep, with circles drawn on a transparent PNG.
const fixed = await app.image.generate(
  {
    prompt: "The bartender looks down at the glass he is polishing.",
    model: "gpt-image-2.6",
    refs: [keyframe, bartenderFace],
    markup: { path: "fix/F04.markup.png", mimeType: "image/png", hash: "sha256:ab12" },
    params: { quality: "high", complexity: "high" }
  },
  { provider: "openai" }
);
```

In a build file the files are references, resolved and hashed by the runner:

```yaml
input:
  prompt: The bartender looks down at the glass he is polishing.
  refs: [{ $ref: s01.keyframe }, { $ref: s01.bartender }]
  markup: { $file: fix/F04.markup.png }
```

## Watch

`("watch", "openai")` — `watch/handler.ts`, implements `WatchHandler`. `gpt-6.3-astra` watches videos
with their sound over the Responses API tool `video_read` with `execution: "client"`: the model asks
for a stretch, the caller's reader gives it. Nothing is uploaded. The contract, the reader and the
step are in [watch](../watch/README.md).

```ts
estimate(request: { model: string; maxCostUsd: number }): { usd: number };
execute(request: WatchRequest, opts: WatchOptions): Promise<Omit<WatchResult, "notWatched">>;
```

**Model.** `gpt-6.3-astra` only, with or without `openai/`. Anything else is a 400, from `estimate` too.

**Params** (every other param is ignored):

| Param | Type | Default | Sent as |
|-------|------|---------|---------|
| `params.reasoning` | `"low" \| "medium" \| "high" \| "xhigh" \| "max"` | `"medium"` | `reasoning.effort` |
| `params.max_tokens` | integer, 16 or more | `12_000` | `max_output_tokens` of each call |

**Every call** sends `store: false` and the whole conversation: each answer goes back as it came, with
its encrypted reasoning, then the answers to its calls. The last turn, and the turn after the cost
limit, send `tool_choice: "none"`.

**What a read is answered with:**

| The model asks for | It gets |
|---|---|
| a stretch inside the video | frames with their seconds, and the sound as WAV |
| an end past the video | the stretch up to the end |
| a start outside `fromSec` to `durationSec` | words that name the seconds there are |
| the sound of a file without it | the frames alone, or words when only the sound was asked for |
| frames, and the reader gave none | words: no frame was returned |
| a stretch the reader failed on | words: the read failed; `openai:watch:read-failed` is logged |
| more than one read may hold | words: 16,384 frames, 50 MiB a frame, 20 minutes or 50 MiB of sound as a data URL |
| more than the conversation may hold | words: 64 MiB of sound, 400 MiB of data URLs |
| anything after the cost limit | words: answer from what you have seen |

OpenAI takes 512 MiB in one request. The limit here is 400 MiB because the body is one JavaScript
string, and Node holds no string that long.

**Cost** comes from `usage` at the price table, with cached input and the long-context tier. An answer
without token counts ends the watch, because the limit could not hold. `usage` has no separate count
for sound.

**Errors.** A 429, a 5xx and a dropped connection are sent again twice, after 8 and 16 seconds, or after
`Retry-After` when it is longer. These are never sent again:

| Failure | Thrown |
|---|---|
| a timeout, `watchTimeoutMs` | `TerminalProviderError` 408: the call may be billed |
| a 429 for missing credit or a spend limit | `TerminalProviderError` 402, with the code in the message |
| a bad request | `TerminalProviderError` 400, before any call |
| a refusal | `FlaggedProviderError`, after the step has seen the cost |
| an answer without `usage` or `output` | `TerminalProviderError`: its cost is not known |

**Not verified:** no live call has been made from this package. The shapes are from OpenAI's docs.

## Events

None. The plugin emits nothing and listens to nothing — all communication is through the
registry (five `register` calls in `onInit`) and thrown/returned values. Diagnostics go through
`ctx.log` only: `openai:tts:done`, `openai:translate:done`, `openai:prompt-gen:done` on success
(model + token/character counts, never text), `openai:image:done` (`{ model, endpoint, costUsd, bytes }`)
and `openai:tts:failed` /
`openai:translate:failed` / `openai:prompt-gen:failed` / `openai:image:failed` on failure (redacted error class +
status/kind only), `openai:prompt-gen:unpriced` (model only) once per model without a price, and
`openai:image:no-usage` (model only) once per model when an image answer carries no `usage`.
Watch logs `openai:watch:turn` (model, tokens, cost) per model call, `openai:watch:retry`,
`openai:watch:read-failed` (the video id), `openai:watch:done` (turns, cost, reads) and
`openai:watch:failed` (redacted error class, plus the turns and the cost paid before it).

## Usage examples

```ts
import { createApp } from "@moku-labs/ai";

const app = createApp({
  pluginConfigs: {
    openai: {
      apiKeyEnv: "OPENAI_API_KEY",
      models: { tts: "gpt-4o-mini-tts", chat: "gpt-4o" },
      timeoutMs: 60_000,
      promptGenTimeoutMs: 900_000,
      priceOverrides: {
        // Price a custom model so estimates and budget gates are non-zero.
        "gpt-4o-2024-11-20": { inputPerM: 2.5, outputPerM: 10 }
      }
    }
  }
});

await app.start();

// Provider health — safe with no API key configured.
const { configured } = app.openai.info();

// Pre-flight cost estimate — also key-free.
const { usd } = app.voiceover.estimate(
  { text: "Welcome to the show!", voice: "alloy" },
  { provider: "openai" }
);

// One-off generation through the task facades (registry-resolved).
const speech = await app.voiceover.generate(
  { text: "Welcome to the show!", voice: "alloy", format: "ogg" },
  { provider: "openai" }
);
const translated = await app.translate.generate(
  { text: "Welcome to the show!", targetLang: "ja" },
  { provider: "openai" }
);

await app.stop();
```

Cancelling an in-flight request:

```ts
const controller = new AbortController();
const pending = app.promptGen.generate(
  { prompt: "Write a haiku about build systems." },
  { provider: "openai", signal: controller.signal }
);
controller.abort(); // propagates to the SDK request; the abort error resurfaces unchanged
```

Using an OpenAI-compatible endpoint:

```ts
const app = createApp({
  pluginConfigs: {
    openai: {
      apiKeyEnv: "MY_PROXY_KEY",
      // prompt-gen calls /v1/responses: the proxy must serve it, not only /v1/chat/completions.
      baseUrl: "https://my-proxy.example.com/v1",
      models: { tts: "gpt-4o-mini-tts", chat: "gpt-4o-mini" },
      timeoutMs: 60_000,
      priceOverrides: {}
    }
  }
});
```

## Integration

### Registration

`openai` depends on `registryPlugin` (mandatory-depends). In `onInit` it registers all five
handlers via `ctx.require(registryPlugin)`; nothing happens in `onStart`/`onStop` — the SDK
client is stateless HTTP over fetch, created lazily. After init, `"openai"` appears in
`app.voiceover.providers()`, `app.translate.providers()`, `app.promptGen.providers()`,
`app.watch.providers()` and `app.image.providers()` (registration order decides each task's implicit default provider —
`elevenlabs` registers before `openai` in the framework assembly, so `openai` is the voiceover
fallback, not the default). The image handler is registered with `{ default: false }`, so it
sorts last in `app.image.providers()` and never becomes the image default: `openaiPlugin` runs
`onInit` before `codex`, `fal` and `ark`, and without the opt-out every build item with no
`provider` would move from codex to the paid OpenAI API.

### Lazy client

`getOpenaiClient` (`client.ts`) constructs the SDK client on the first `execute()` and caches it
in plugin state. `info()` and `estimate()` never touch it, so a keyless environment can still
inspect providers and price work. The client is a thin structurally-typed wrapper
(`OpenaiClient` in `types.ts`) covering exactly the SDK calls the handlers make
(`audio.speech.create`, `chat.completions.create`, `responses.create`, `images.edit`,
`images.generate`) — deliberately not the SDK's own namespace type, which `.d.ts` bundling drops.
`toUploadable` (`client.ts`, the only file that imports the SDK's `toFile`) reads a local file as
an upload named by its basename; the image handler calls it from `execute` only, after every
refusal.

### Error classification and retries

The SDK's internal retry loop is disabled (`maxRetries: 0`): retry timing, backoff, and jitter
are owned entirely by the `runner` (`src/plugins/runner/retry.ts`), so each provider failure
surfaces exactly once per attempt. `classifyOpenaiError` maps every caught SDK error onto three
error classes (defined in this plugin's `errors.ts`), carrying the structural
`ProviderErrorHint` fields (`status` / `kind` / `retryAfterMs`) the runner's `classifyError`
reads:

| Failure | Thrown class | Hint fields | Runner outcome |
|---------|--------------|-------------|----------------|
| Request timeout | `RetryableProviderError` | `kind: "timeout"` | retried with backoff |
| Network / connection failure | `RetryableProviderError` | `kind: "network"` | retried with backoff |
| HTTP 429 rate limit | `RetryableProviderError` | `status: 429`, `retryAfterMs` | retried; `Retry-After` honored |
| HTTP 5xx | `RetryableProviderError` | `status` | retried with backoff |
| image request timeout | `TerminalProviderError` | `status: 408` | terminal `failed`, never retried: the call may be billed |
| watch request timeout | `TerminalProviderError` | `status: 408` | never retried: the call may be billed |
| watch 429 for credit or a spend limit | `TerminalProviderError` | `status: 402` | never retried |
| Other HTTP 4xx | `TerminalProviderError` | `status` | terminal `failed`, never retried |
| Content policy / refusal | `FlaggedProviderError` | `kind: "content-policy"` | terminal `flagged`, never re-queued |
| prompt-gen `execute` without an API key | `PromptGenUnavailableError` | `reason: "auth"` | promptGen falls back to the next provider |
| prompt-gen answer `failed` | `TerminalProviderError` | — | terminal `failed`, never retried |

Content policy is detected two ways: an SDK error whose body carries a
`content_policy` / `content_filter` / `moderation` marker, or a successful answer that refuses:
a non-null `refusal` (translate), a `refusal` part or `incomplete` + `content_filter`
(prompt-gen). Every thrown message is a fixed, redacted
string — the caught SDK error's own message (which may embed request/response text) is never
echoed.

### Retry-After handling

On a 429, `retryAfterMsFromHeaders` reads the `Retry-After` response header in both forms — a
delay in seconds, or an HTTP-date converted to a delay from now (proxies behind `baseUrl` may
emit either) — and attaches it as `retryAfterMs`. The runner's `backoffMs` uses it whenever it
exceeds the computed jittered backoff, so the provider's own pacing wins over blind exponential
retry.

### Abort / clean pause

Every `execute()` forwards `opts.signal` to the SDK per request. A caller-initiated abort is the
runner's deliberate clean pause, not a provider failure, and is kept out of the taxonomy on two
paths: the SDK's `APIUserAbortError` is returned unchanged by `classifyOpenaiError`, and the
request boundary rethrows the original error whenever `signal.aborted` is already true. Either
way the abort never classifies as retryable — which would penalize the circuit breaker and burn
a retry attempt.

### Rate-limit interplay with `limits`

The plugin never talks to `limits` directly. The runner acquires lane capacity
(`limits.acquire("{task}/openai/default")`) before dispatching, then reports each outcome back:
a `RetryableProviderError` (including 429s) is reported as `"retryable-error"`, feeding the
lane's circuit breaker so a struggling provider is throttled across the whole run; successes
report `"ok"`. Accurate classification in this plugin is therefore what keeps openai's lane
health signal honest.

## File layout

```
openai/
├── index.ts             # createPlugin: depends [registry], onInit registers 5 handlers
├── types.ts             # Config/State/OpenaiClient/request-response shapes (error classes re-exported as types)
├── errors.ts            # RetryableProviderError / TerminalProviderError / FlaggedProviderError (runtime values)
├── state.ts             # { client: null, prices: null, imagePrices: null, turns: Map } — client and prices lazy
├── api.ts               # app.openai.info()
├── client.ts            # lazy SDK factory, call options, error classification, redaction
├── prices.ts            # bundled price tables + chat, tts, cache-aware and image cost math
├── images.ts            # local image files as base64 data URLs
├── models.ts            # Responses model ids, GPT-6 family, effort map, long-context tier
├── answer.ts            # Responses answer reading, usage, cost, tool-turn memory
├── tts/handler.ts       # VoiceoverHandler ("voiceover", "openai")
├── translate/handler.ts # TranslateHandler ("translate", "openai"), Chat Completions
├── prompt-gen/
│   ├── handler.ts       # PromptGenHandler ("prompt-gen", "openai"), Responses API
│   └── request.ts       # checks before I/O + the Responses request body
├── image/
│   ├── handler.ts       # ImageHandler ("image", "openai", default: false), Images API
│   ├── models.ts        # gpt-image-2.6 -> gpt-image-2.6-sunburst, the sizes table
│   └── request.ts       # checks before I/O + the request plan (endpoint, fields, files)
├── watch/
│   ├── handler.ts       # WatchHandler ("watch", "openai"), the conversation, retries, spend
│   ├── request.ts       # checks before I/O + the first message and the body
│   └── reads.ts         # answers the model's calls through the caller's reader
└── __tests__/           # unit + integration (mocked SDK boundary, no network)
```
