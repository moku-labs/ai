# Changelog

All notable changes to `@moku-labs/ai` are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Added

- **anthropic, fal: Claude Opus 5.6.** The alias `anthropic/claude-opus-5.6` runs on `claude-opus-5-6`, 4 / 20 USD per 1M,
  cache read 0.20, cache writes 5 and 8: the prices of Opus 5.5. `app.fal.models("prompt-gen")` lists it. The defaults
  stay on Opus 5.5.
- **fal: Muse Video 2.** The alias `muse-video-2` posts to `meta/muse-video-2/reference-to-video`, or to
  `…/video-to-video` when the request has video refs (guides). The first frame is optional. The alias
  `muse-video-2-continue` continues the clip in `input.image` on `…/continue-video`. Length (whole seconds, 4 to 30),
  resolution (720p), counts, prompt length and guide lengths (from 4 s each, 30 s together) are checked before any
  upload. Price: $0.08 per output second and per input video second, half of both until midnight Pacific on
  January 1, 2027; the clock is read at each call. An unresolved or unreadable guide counts as 30 s. An override of
  a list price drops its discount.
- **watch: a new task, with the OpenAI provider.** `app.watch.generate(request, { read, step?, signal? })`: a model
  watches videos with their sound and answers. `gpt-6.3-astra` asks for stretches through the Responses API tool
  `video_read`, the caller's `read` gives the frames and a WAV, and nothing is uploaded or stored. `maxCostUsd` closes
  the reads, then one more call answers. Every model call goes through `step` with its cost, so a watch that breaks still
  shows what was spent, and a journal can replay it. The result lists `reads` and names the rest in `notWatched`. New
  config `openai.watchTimeoutMs` (600 000) and `watch.defaultProvider`. No live call has been made yet.
  **Upgrade note:** an app that registers its own `("watch", "openai")` handler must remove it in the same change. The
  registry throws on a second registration and the app does not start.
- **openai: `gpt-6.3-astra` in the price table**, 8 / 0.40 cached / 10 and 20 cache write / 40 USD per 1M, with the
  long-context tier. prompt-gen now treats it as a GPT-6 model too: reasoning effort, cache marks, no `temperature`.
- **claude: teamclaude mode.** `claude: { teamclaude: { url, ensure?, bin?, pollMs? } }` puts every `claude -p` call
  behind a failure-driven gate. The gate starts open and reads no status at start or per call. A call that fails
  with `offline` or `limit` closes it and waits; ONE poll timer then reads `GET <url>/teamclaude/status` every
  `pollMs`, at most one request in flight, however many calls wait. When an account answers, the calls are retried
  with a fresh temp dir. No cap on the wait; a caller's abort signal ends it. With `ensure: true` a silent poll spawns
  `teamclaude server --headless` detached (log in `<workDir or tmpdir>/teamclaude.log`, one at a time, 60 s cooldown);
  teamclaude has no `--port` flag, so the port in `url` must match `~/.config/teamclaude.json`. The child gets
  `ANTHROPIC_BASE_URL=<url>` and `CLAUDE_CODE_MAX_RETRIES=1`: a dead proxy fails in 3.7 s instead of 184 s
  (claude 2.1.347). New API `app.claude.teamclaude.waitOpen(signal?)`, `.state()` and `.close(reason)` (`close` lets an
  Agent SDK chat close the same gate), new types `Claude.TeamclaudeConfig`, `Claude.TeamclaudeState`,
  `Claude.TeamclaudeApi`, and the value `TEAMCLAUDE_CHILD_ENV` exported from the package root. Without `teamclaude`
  nothing changes.
- **claude: `baseUrl` config (teamclaude mode).** `claude: { baseUrl: "http://127.0.0.1:3456" }` sets
  `ANTHROPIC_BASE_URL` on the `claude -p` child only, so a local account-rotating proxy serves the call.
  An inherited `ANTHROPIC_BASE_URL` is always removed from the child env. Without `baseUrl` the CLI uses
  its own endpoint, as before.
- **promptGen: unavailable reason `"offline"`.** claude maps `ECONNREFUSED`, `connection refused`,
  `unable to connect to api`, `overloaded_error` and `draining` to `PromptGenUnavailableError(…, "offline")`
  instead of a terminal error. claude 2.1.347 on a closed port prints
  `API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)`.
- **promptGen: per-call `fallback`.** `generate(request, { fallback })` replaces `config.fallback` for one
  call. `fallback: []` never leaves the head: its unavailable error goes back to the caller.

- **fal: upscale alias `flashvsr-plus`.** Posts to `fal-ai/flashvsr-plus` with the fixed fields
  `model: "base"`, `temporal_compression: 1`, `color_fix: true` and `upscale_factor` from the request;
  `params` (e.g. `enable_safety_checker: false`) still pass through, and no `H264_output` is sent. Priced
  0.025 USD per second of source (row `upscale:flashvsr-plus`): fal bills $0.0005 per megapixel of output
  at `temporal_compression: 1`, which is 0.025/s for 1080×1920 at 24 fps. On 2026-12-07 fal refused a
  violent segment with every Topaz model (422 `content_policy_violation`) and passed it with this one,
  at Starlight-level quality; `color_fix` keeps its colors in line with the Starlight segments around it.
- **upscale: a new task, with the fal Topaz provider.** `task: upscale` takes one video and returns the
  same video upscaled: input `{ model, video, factor (1 to 4), seconds, params? }`, where `video` is a
  `$ref` or a `$file`. The new `upscale` plugin owns the contract (execute, or submit + poll) and the
  one-off facade `app.upscale.generate / estimate / providers`; `estimate` also accepts a `$ref` /
  `$file` video, as the runner estimates before references resolve. New types `Upscale.UpscaleFile`,
  `Upscale.UpscaleRequest`, `Upscale.UpscaleEstimateRequest`, `Upscale.UpscaleResult`,
  `Upscale.UpscaleJobPoll`, `Upscale.UpscaleHandler`. The fal handler `("upscale", "fal")` runs the
  Topaz models `starlight-fast-2`, `starlight-precise-2.6` and `proteus`, priced per second of source
  video (rows `upscale:<alias>`, overridable in `fal.priceOverrides`), and `app.fal.models("upscale")`
  lists them. The runner, journal and store need no change.
- **fal: Gemini Omni 1.2 Flash reference-to-video.** The alias `gemini-omni-1.2-flash-ref` posts to
  `google/gemini-omni-flash/v1.2/reference-to-video` with the 1.1 body: the first frame leads `image_urls`,
  then up to 9 refs, and one `reference_video_urls` clip of at most 3 s (Google's rule for an 11–15 s clip;
  on fal a 4.88 s clip was refused and a 3 s cut passed, 2026-11-20). Prices from fal's page, USD per
  second: 0.0273 at 360p, 0.0819 at 720p, 0.1229 at 1080p, 0.2457 at 4k.
- **cli: `moku call <endpoint> --input <json | @file | -> [--out <file>]`.** Runs one provider endpoint
  as one item of task `call` through the normal run path, so the journal, retries, lanes and the content
  cache apply. A local file in the input is marked `{"$file": "<path>"}`. stdout is exactly one JSON
  line: `{ ok, endpoint, costUsd, reused, runId, result }` (`out` in place of `result` with `--out`), or
  `{ ok: false, …, error: { class, message } }`; everything human goes to stderr. The same command
  again reuses a done call at cost 0 and adopts a submitted job. Exit 0 done, 1 failed, 3 bad argument,
  4 paused. New types `Cli.CallOutput` and `Cli.CallError`.
- **fal: the `("call", "fal")` handler.** One fal queue endpoint as it is: request `{ endpoint, input }`,
  every resolved `$file` in the input is uploaded and replaced by its URL, the result is fal's answer as
  JSON. Price rows `call:<endpoint>` (overridable in `fal.priceOverrides`): `fal-ai/sam-3/3d-body` 0.02
  and `fal-ai/sam-3/image` 0.005 per request, `fal-ai/sam-3/video-rle` 0.005 per 16 frames,
  `microsoft/moge-2` 0.01 per megapixel, rounded up. An endpoint with no row is refused before any upload
  or POST. `gpt-image-2.5` has no row: the `image` task serves it. New types `Fal.CallRequest`,
  `Fal.CallResult`, `Fal.CallUnit`, `Fal.CallJobPoll`, `Fal.CallHandler`.
- **runner: `RunOptions.builds` and `RunResult.error`.** `run({ builds })` plans compiled builds from
  memory and never reads build files; the run's `glob` is `"(inline)"`. `resume()` skips such runs, and
  `resume({ runId })` of one is refused: start it again. A failed run now resolves with `error`, the
  message of what failed it.
- **fal: Gemini 4 Carbon and Argon.** The ids `google/gemini-4-carbon` and `google/gemini-4-argon`
  are priced at 4 in, 20 out USD per 1M tokens and listed by `app.fal.models("prompt-gen")` after the
  six. Measured through fal on 2026-11-11: fal bills 4 / 20, where OpenRouter lists 2 / 10.
- **anthropic: Claude Fable 5.2.** The alias `anthropic/claude-fable-5.2` maps to the native id
  `claude-fable-5-2`, and the bundled price table has its row: 8 in, 40 out, 0.20 cache read, 10 cache
  write 5m, 16 cache write 1h, USD per 1M tokens. Before this a request naming it stopped with
  "has no price". Like Fable 5.1 it answers a forced `toolChoice` with a terminal 400.
- **dialogue: a new task for multi-speaker scenes.** `task: dialogue` (and `app.dialogue.generate` /
  `estimate` / `providers`, config `dialogue.defaultProvider`, default `"elevenlabs"`) speaks a whole
  scene in one request, so the voices answer each other in one take. A line is `{ id?, text, voice }`;
  the request takes a required `model`, and `language`, `settings` (`stability`, `similarity`), `seed`,
  `outputFormat` and `params`. The result is the whole mix plus one audio file per line. The package exports the
  `Dialogue` type namespace and `dialoguePlugin`.
- **elevenlabs: the `("dialogue", "elevenlabs")` handler.** The request must name its `model`
  (required, like `sfx`: no provider default, because the model is part of the cache key; `eleven_v4` is
  recommended), `POST /v1/text-to-dialogue/with-timestamps`. At most 2000 characters over all
  lines (`dialogueMaxChars`) and 10 distinct voices, each a terminal 400 before any request, also in
  `moku estimate`. The scene is cut into one mp3 or wav per line in TypeScript, with no ffmpeg: 0.05 s
  lead and 0.15 s tail, clamped so a cut never carries the next line's speech. New config
  `dialogueTimeoutMs` (180 000 ms) and the `LocalFailureError` class under `ElevenlabsErrors`.
- **runner, journal: named outputs.** A handler result may carry `outputs: { bytes, mimeType, name? }[]`
  for any task. Each output is stored and journaled (`name` only when set); export writes the first as
  `<label>.<ext>` and a named one as `<label folder>/<name>.<ext>`. A journal without names keeps its
  exact column text.
- **buildfile: `cast` and `locales`.** A top-level `locales: [ru, en]` and `cast` (named characters with
  per-locale voices and settings), and an item field `locales: true` that builds the item once per
  language. `${locale}` in ids and strings, localized values (`text: { ru: "…", en: "…" }`) and
  `$cast: <name>` are resolved in `compile()`. Every locale is an ordinary item with its own cache entry.
  A build file that uses none of them compiles as before.
- **voiceover, elevenlabs: voice fields.** `VoiceoverRequest` takes `settings` (`stability`,
  `similarity`, `style`, `speakerBoost`, `speed`), `seed`, `previousText`, `nextText` and `outputFormat`.
  elevenlabs sends them as `voice_settings`, `seed`, `previous_text`, `next_text` and
  `?output_format=`, and `language` as `language_code`. v3 and v4 models keep only `stability` and
  `similarity`; the rest is dropped with one warning (`elevenlabs:voiceover:settings-ignored`).
- **elevenlabs: output formats.** `outputFormat` names an ElevenLabs code (`mp3_*`, `wav_*`, `pcm_*`,
  `opus_*`); an unknown code is refused before any request. `mp3_44100_192` needs the Creator plan or
  above, `wav_44100` and `pcm_44100` need Pro or above.
- **elevenlabs: models and prices.** Price rows for `eleven_v4`, `eleven_v3`, `eleven_v4_turbo` and
  `eleven_v3_conversational`.

- **promptGen, anthropic: a 1-hour prompt cache per request.** `PromptGenRequest.cacheTtl` is
  `"5m"` (the default) or `"1h"`. With `"1h"` the anthropic provider sends
  `cache_control: { type: "ephemeral", ttl: "1h" }` on every cache mark of the request (system and
  `cache: true` parts); without it or with `"5m"` the request is sent exactly as before. Any other
  value is a 400 before any call. `costUsd` already prices 1-hour writes at their own rate
  (`cacheWrite1hPerM`, Opus 5.5: $8 per 1M against $5 for 5 minutes). fal, openai, claude and
  codex ignore the field.

- **fal: image model `nano-banana-2.1`.** Google's Nano Banana 2.1 on `fal-ai/nano-banana-2.1` and
  `fal-ai/nano-banana-2.1/edit`. Up to 14 refs, native `1K` / `2K` / `4K`, Pro's aspects plus
  `4:1 1:4 8:1 1:8`. `thinking_level`, `safety_tolerance`, `seed` and `system_prompt` pass through
  `params`. fal lists no per-image price for it, so the bundled price is Nano Banana Pro's
  (0.15 / 0.15 / 0.30), an upper bound. Set `image:nano-banana-2.1@2K` in `priceOverrides` once
  the real price is known.

### Changed

- **fal: the "isn't available in your region" answer is retryable, never flagged.** fal sends it as a 422
  `content_policy_violation` (Gemini Omni with an uploaded video), so it was read as a refusal. The same
  request passed on a plain resend 8 times of 9. It is now `FalErrors.RegionBlockedError`, a retryable
  503; on a job's status or result it ends the job `failed`, so the next attempt submits it again.
- **elevenlabs: voice prices follow the API pricing page (checked 2026-11-10).** `eleven_multilingual_v2`
  drops from $0.30 to $0.08 per 1K characters, `eleven_flash_v2_5` and `eleven_turbo_v2_5` from
  $0.06 / $0.15 to $0.04 per 1K. `moku estimate` shows the new numbers; a `priceOverrides` entry still wins.
- **elevenlabs: `format: wav` now requests `wav_44100`**, a real WAV with a header, where it asked for
  raw `pcm_44100` before. A script that post-processed the raw samples sets `outputFormat: pcm_44100`.
  `wav_44100` needs the Pro plan or above; `wav_24000` and the lower rates work on any plan.
- **elevenlabs: `format: ogg` now requests `opus_48000_128`** (Opus in an Ogg container), because
  `ogg_44100` is not in the documented format list.
- **elevenlabs: `language` is no longer sent with `eleven_multilingual_v2`**, `eleven_multilingual_v1`
  and `eleven_monolingual_v1`, which ElevenLabs does not accept it for; they detect the language
  from the text. Other models get the primary subtag as `language_code`.

### Fixed

- **claude: the CLI child no longer gets `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`.** `claude -p`
  inherited the parent env, and Bun loads `.env.local` into it, so a project's API key reached the
  child. With a key, the CLI bills the API and not the Claude plan: every call failed with "Credit
  balance is too low." while the provider reported $0, plan-billed. The child now gets the parent env
  without these two vars.
- **journal: `busy_timeout` is set before the WAL switch.** On a brand-new journal the
  `journal_mode = WAL` pragma takes a lock. A second process that started at the same moment could
  throw "database is locked" (1 of 280 parallel first starts). Now it waits.
- **anthropic: Sonnet 5.5 cache read 0.20 → 0.10 USD per 1M.** The price page lists $0.10 per 1M
  tokens. `costUsd` on a cached Sonnet 5.5 call was twice too high.
- **fal: ElevenLabs Music v2.5 0.80 → 0.60 USD per started minute.** fal lists $0.6 per minute.
  `moku estimate` and `costUsd` for this model drop by a quarter.
- **anthropic, openai: a tool loop no longer answers 400 on a union tool.** Anthropic and OpenAI
  refuse `oneOf` / `anyOf` / `allOf` at the top of a tool's input schema; a zod discriminated
  union (the studio's `captions` and `music`) made every director call fail. The schema is now
  flattened into one object (merged properties, shared required keys, the shapes in the
  description); the tool's own schema still checks the input before the tool runs.
- **anthropic: a 4xx names its cause.** The error and the `anthropic:prompt-gen:failed` log carry
  Anthropic's error type and message (cut to 300 characters, no prompt text).
- **fal: a long call is no longer cut by Bun's socket idle timer.** Bun's fetch drops a socket that
  receives no byte for about 5 min (`BUN_CONFIG_HTTP_IDLE_TIMEOUT`). A high-reasoning chat model
  sends nothing while it thinks, so every fal call longer than about 6 min failed at 293-360 s with
  "[ai] fal request failed (network)", whatever `timeoutMs` said. Now `falFetch` passes Bun's
  `timeout: false`, and only `timeoutMs` or the caller's signal end a call. Node ignores the field.
- **fal: a runtime timeout reads as a timeout.** A `TimeoutError` that is not ours is now retryable
  `kind: "timeout"` with its seconds: "[ai] fal request timed out after 362 s: the runtime's socket
  idle timer, not timeoutMs (600 s)." It was `kind: "network"`.

## 0.17.0 - 2026-10-08

### Added

- **ark: `draftRecord(hash)`.** `app.ark.draftRecord(hash)` reads the record of a draft clip by
  the clip's sha256: `{ taskId, model, seed, createdAt, withVideoInput }`. No network call. It
  returns undefined, and never throws, when the API key is not set, the journal is still closed
  before `app.start()`, there is no record, or the record is damaged. It does not check the age or
  the model: compare `createdAt` before a final. The type ships as `Ark.ArkDraftRecord`. A consumer
  no longer needs the account fingerprint to find a draft.

## 0.15.3 - 2026-10-08

### Fixed

- **ark: a final from a draft is priced by the draft's video input.** Ark bills a final at the
  rate of its draft: "with video input" when the draft had a reference video. The final was priced
  by its own request, which sends no video, so the base 1080p price was recorded: $11.7 per 1M
  instead of $7.0 on `dreamina-seedance-2-5-260628` (341,880 tokens: $4.00 recorded, $2.39 billed).
  Now the draft record keeps `withVideoInput`, and the final's cost and estimate use it. A draft
  record written before this version has no such field: its final keeps the base price (the higher
  one) and logs `ark:cost:draft-input-unknown`. Costs already in the journal are not changed.
- **ark: the estimate of a final from a draft checks `seconds`.** A value outside the model's
  limits gave a wrong estimate, a negative one below zero. Now it fails at plan time with the
  seconds error. Absent `seconds` is still 5.

## 0.16.0 - 2026-10-07

### Added

- **ark: `params.omni_reference_task_type` on a video request.** `auto`, `reference`, `edit` or
  `extend`, for Seedance 2.5 omni reference tasks. Sent only when the caller passes it. Another
  value fails before any call. `reference` keeps a clip with a fixed ratio and duration from being
  read as an edit or an extension. A final from a draft refuses it: Ark reuses the draft's type.
- **ark: `seconds: -1` for a video edit.** Sent as `duration: -1`, the clip keeps the source
  length. It passes only with `omni_reference_task_type: edit`; otherwise it fails before any
  call. The estimate prices it at the model's longest clip.

### Changed

- **ark: task-type errors say why.** `InvalidParameter.TaskTypeConstraint` and
  `InvalidParameter.TaskTypeMismatch` get a second line with the reason, at submit (HTTP 400) and
  on a task that failed after it started. Matched on Ark's code. Class, `status` and `code` are
  unchanged.

## 0.15.1 - 2026-10-07

### Fixed

- **ark: the refusal message follows Ark's code.** `OutputAudioSensitiveContentDetected` on a
  request with a local image was reported as "an image with a face". Now an `Output…` code says
  which generated part Ark refused (audio, video, picture) and that a new take may pass, an
  `InputText…` code says the prompt text was refused, and the face text is kept for `Input…Image…`
  codes on a request with a plain local image. The error class and `kind` are unchanged.

## 0.15.0 - 2026-10-06

### Added

- **asset: `AssetRequest.groupName`.** Choose an Ark asset group per registration, also through
  the runner's `asset` item input. Names are 1 to 64 characters; absent uses `ark.groupName`.
- **ark: `listAssetGroups`, `listAssets`, `deleteAsset`, `deleteAssetGroup`.** List AIGC groups and
  assets across all pages, or delete them. `ArkAsset` and `ArkAssetGroup` describe the listed
  records. Deleting a group deletes its assets too.
- **fal: `upload(file, opts?)`.** Upload a local file to fal storage and return `{ url }`, also
  when `fal.upload` is configured as `"data-uri"`. Failed uploads throw without a data-URI fallback.

### Changed

- **ark: asset group lookup.** Without `config.groupId`, `ListAssetGroups` finds the oldest exact
  name match before `CreateAssetGroup`. A process no longer creates a new group on every start.
  A configured `groupId` applies only to `config.groupName`.

## 0.14.2 - 2026-10-04

### Added

- **`moku` bin: project config.** The bin loads `moku.config.ts`, `.mts`, `.js` or `.mjs` from the
  working directory, first hit wins, and passes the default export to `createApp`. `--config <path>`
  (or `--config=<path>`) on any command wins and is removed from argv. A config that does not load
  prints `[ai] Could not load <path>.` and exits `3` before the app is created. No file keeps the
  old behaviour.
- **`defineConfig` and `ProjectConfig`.** Typed authoring of `moku.config.ts`: `plugins` and
  `pluginConfigs` only. An unknown `pluginConfigs` key or a wrong value is a type error, also for
  the custom plugins in `plugins` and for the core plugins (`journal`, `store`, `limits`).
- **runner: `export({ flat })`.** `flat: true` writes `<outDir>/<label>.<ext>`, without the
  `<build>/` folder. The same label in two builds keeps the first file; the second is skipped and
  listed. Default `false`: unchanged.
- **cli: `--flat` on `moku run` and `moku export`.** Passed to `runner.export` as `flat`.
- **fal: `params.background` on `gpt-image-2.5`.** `auto`, `transparent` or `opaque`; other values
  are not sent. `transparent` without a known `output_format` sends `png`. `transparent` with
  `output_format: "jpeg"` is a terminal 400 before the key is read or a ref is uploaded. Without
  `background` the body is unchanged (`jpeg`). Nano Banana Pro and Seedream never send it.
- **promptGen: `runToolLoop` conversation prompt cache.** New option
  `cache?: "system" | "conversation" | "off"`, default `"conversation"`. The loop marks the newest
  stable message of each request, and the one of the request before, as cache breakpoints next to
  the system one. At most 4 breakpoints with the caller's `cache: true` parts; rolling marks are
  dropped first. A tool message whose images `keepImages` can still drop is sent after the mark.
  The marks are a pure function of the history and the options, so a resumed run sends the same
  request for the same step. `"system"` is the 0.12.0 behaviour.
- **promptGen: `PromptGenUsage.cachedReadTokens?` and `cachedWriteTokens?`.** Set only when the
  provider reports the count. `fal` reads `cache_read_input_tokens` / `cache_creation_input_tokens`,
  else `prompt_tokens_details.cached_tokens` / `cache_write_tokens`. The `model` event of
  `runToolLoop` carries them. `openai` sets `cachedReadTokens`; `claude` sets both.
- **ark: Seedream group generation.** `params.images: N` on an `image` item with `provider: ark`
  asks for up to N consistent images from one call (`sequential_image_generation: "auto"`,
  `max_images: N`). N is 1 to 15, and refs plus N is at most 15. A short group logs
  `ark:image:group-short`. Cost is per generated image; the estimate prices N. Without
  `params.images` the body and the artifact key are unchanged.
- **runner: multi-output items.** A handler result with `images` stores every image and journals
  them as the item's ordered `outputs`. `item:done` carries `contentHashes`. A `$ref` to the item is
  the first output. Reuse needs every output in the store.
- **runner: export names for multi-output items.** `<label>.<ext>`, then `<label>-2.<ext>` …
  `<label>-N.<ext>`. The item cost is on the first file.
- **journal:** `items.outputs` column (migrated in place), `DoneOutput` and `DoneResult` types;
  `commitDone`, `findDoneArtifact` and `reuseDone` carry outputs.
- **image:** `ImageOutput` type and `ImageResult.images`.

### Changed

- **`@moku-labs/core` and `@moku-labs/common` are peer dependencies.** `^1.7.1` and `^0.3.4`,
  one copy per project; install them next to the package
  (`bun add @moku-labs/ai @moku-labs/core @moku-labs/common`). Before they were exact
  `dependencies` installed with the package.
- **cli: export skip line.** A skipped item now reads `skipped: unsafe name or duplicate target`.
- **runToolLoop: default request shape.** With the default `cache: "conversation"` up to two
  text parts of each request carry `cache: true`; a marked string content is sent as one text part.
  Pass `cache: "system"` for the 0.12.0 request.
- **fal: `usage.cachedTokens` also reads `cache_read_input_tokens`.** Before it read only
  `prompt_tokens_details.cached_tokens`.
- **fal: cost is unchanged.** `usage.cost` wins. The token fallback has no cache rates and prices
  cached tokens as normal input. The pass-through of `cache_control` by fal's router is not
  confirmed live; the fal README has a one-request check.

### Fixed

- **llms.txt: stale facts.** 19 regular plugins (was 10) and 5 core plugins; 7 CLI commands (was
  6, `export` was missing); `apimodels` added; plugin order matches `createCore`; `ark` image
  handler and models; framework `limits` lanes; `ark.downloadTimeoutMs`; journal API; file tree.
- **runner: `item:flagged` keeps the failure message.** A content-policy rejection now carries
  `message` like `item:failed`: the handler's `publicMessage`, else our own `[ai]` error text,
  first two lines, max 300 chars, absent otherwise. A dedupe follower of a flagged leader
  carries the leader's message. So a provider refusal such as BytePlus Ark
  `InputImageSensitiveContentDetected.PrivacyInformation` reaches the consumer. The journal
  still keeps no message.
