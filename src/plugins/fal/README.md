# fal

> Every fal-hosted task over one client, one key, one upload cache and one price table. Complex tier. Registers `("video", "fal")`, `("image", "fal")`, `("prompt-gen", "fal")`, `("music", "fal")`, `("sfx", "fal")`, `("sprite", "fal")`, `("upscale", "fal")` and `("call", "fal")` with the registry in `onInit`. Emits no events.

## Purpose

One plugin per vendor: eight handlers, the seven fal tasks and `call`. They share `client/` (HTTP and error classification, the queue, the
upload), one `FAL_KEY`, one upload cache keyed by content sha256, one merged price table and one opt-in
request log.

- **video**: the async contract, `submit` + `poll`. A job takes 2 to 10 minutes; the runner journals the
  fal request id before it waits, so a crash, Ctrl-C or a timeout continues the same job and never pays twice.
- **image**, **music** and **upscale**: `estimate` + `execute` + `submit` + `poll` over the generic queue. The runner drives
  `submit` + `poll`; the one-off facades (`app.image.generate`, `app.music.generate`, `app.upscale.generate`) call `execute`, which
  submits and waits in process every `pollIntervalMs`, at most `jobTimeoutMs`.
- **prompt-gen**: `estimate` + `execute`, one sync POST to fal's OpenRouter router.
- **sfx** and **sprite**: `estimate` + `execute` over the generic queue. Their contracts have no job form:
  `execute` submits and waits in process, like the image and music `execute`. A sprite with model `none`
  makes no call at all.
- **call**: `estimate` + `submit` + `poll`, one fal queue endpoint of the caller's choice (`moku call`). It is a
  registered handler, not a `FalTask`: `app.fal.models(task)` stays at seven tasks. See [Call](#call).

Every handler validates and prices a request before it reads the key, uploads or POSTs: nothing is billed for a
bad request. A model without a price throws from `estimate`, so `moku estimate` and `--max-cost` never count it
as $0 (D13).

## Configuration

Set via `createApp({ pluginConfigs: { fal: { ... } } })`. Flat keys only (shallow merge).

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `apiKeyEnv` | `string` | `"FAL_KEY"` | Env var with the key, read through `ctx.env` per request. Estimates and `models()` never need it. |
| `queueUrl` | `string` | `"https://queue.fal.run"` | Queue base URL. Submit is `POST <queueUrl>/<endpoint>` (video, image, music, sfx, sprite, upscale). |
| `uploadUrl` | `string` | `"https://rest.alpha.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3"` | Storage upload initiate URL. |
| `upload` | `"storage" \| "data-uri"` | `"storage"` | How local files (frames, refs, prompt-gen images, sprite sources) reach fal. `storage` falls back to a data URI when the upload fails. |
| `timeoutMs` | `number` | `60_000` | Timeout of one HTTP request (submit, status, result, download, chat POST). The upscale video upload and result download run under `jobTimeoutMs` instead. |
| `priceOverrides` | `Record<string, number>` | `{}` | One table for every task; keys in [Prices](#prices). `call:<endpoint>` sets USD per billed unit of one call endpoint; an endpoint with no bundled unit is billed per request. |
| `runUrl` | `string` | `"https://fal.run"` | Sync endpoint base. prompt-gen POSTs `<runUrl>/openrouter/router/openai/v1/chat/completions`. |
| `imageDefaultModel` | `string` | `"gpt-image-2.5"` | Image model when `ImageRequest.model` is omitted. |
| `llmDefaultModel` | `string` | `"anthropic/claude-opus-5.5"` | prompt-gen model when `PromptGenRequest.model` is omitted or `"default"`. |
| `pollIntervalMs` | `number` | `2000` | Status-check cadence of the in-process wait of image, music, sfx, sprite and upscale `execute`. |
| `jobTimeoutMs` | `number` | `900_000` | The in-process wait gives up after this (retryable `timeout`); the job keeps running on fal. |
| `requestLog` | `string` | `""` | JSONL request log path, relative to the working directory. `""` = off. |

`MusicRequest.model` is required, so there is no music default: the runner hashes the input as written.

## Layout

```
index.ts types.ts errors.ts state.ts api.ts log.ts prices.ts   prices.ts = merge + prefix only
client/  http.ts queue.ts upload.ts                  shared: fetch + errors, queue + wait, generic upload
video/   handler.ts job.ts models.ts muse.ts limits.ts prices.ts image-size.ts mp4-duration.ts upload.ts
image/   handler.ts models.ts prices.ts
llm/     handler.ts chat.ts conversation.ts models.ts prices.ts tokens.ts
music/   handler.ts models.ts prices.ts
sfx/     handler.ts models.ts prices.ts
sprite/  handler.ts models.ts prices.ts                 the pixel step is ../sprite/process.ts (D6)
upscale/ handler.ts models.ts prices.ts
call/    handler.ts prices.ts                           ("call", "fal"): any priced fal queue endpoint
```

Each task directory owns its models and prices; a new model touches one directory.

## Video

### Video models

`input.model` must be one of these aliases. Any other value throws `Unknown fal video model`.

| Alias | fal endpoint | Keyframe field | End frame | Image refs | Audio refs | Video refs (`maxVideoRefs`) | Video refs length (`maxVideoRefSec`) | Duration | Audio |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `seedance-2.5` | `bytedance/seedance-2.5/image-to-video` | `image_url` | `end_image_url` | none | none | none | 0 | `"4"`..`"30"` | `generate_audio` |
| `seedance-2.5-ref` | `bytedance/seedance-2.5/reference-to-video` | `image_urls[0]` (`@Image1` in the prompt) | none | rest of `image_urls` (max 29) | `audio_urls` (max 10) | `video_urls` (max 10) | 30.2 s combined, 1.8-30.2 s each | `"4"`..`"30"` | `generate_audio` |
| `minimax-h3` | `minimax/h3/image-to-video` | `image_url` | `end_image_url` | none | none | none | 0 | integer | always on (native stereo) |
| `minimax-h3-max-ref` | `minimax/h3-max/reference-to-video` | `reference_image_urls[0]` (`Image 1` in the prompt) | none | rest of `reference_image_urls` (max 8) | `reference_audio_urls` (max 3) | `reference_video_urls` (max 3) | 15 s combined, 2-15 s each | integer 5-15 | always on (native stereo) |
| `minimax-h3-max-i2v` | `minimax/h3-max/image-to-video` | `image_url` | `end_image_url` | none | none | none | 0 | integer | always on (native stereo) |
| `minimax-h3-ref` | `minimax/h3/reference-to-video` | `reference_image_urls[0]` (`Image 1` in the prompt) | none | rest of `reference_image_urls` (max 8) | `reference_audio_urls` (max 3) | `reference_video_urls` (max 3) | 15 s combined, 2-15 s each | integer 5-15 | always on (native stereo) |
| `minimax-h3-max-extend` | `minimax/h3-max/extend-video` | `video_url` (the source clip, from `input.image`) | none | none | none | none | 0 | integer 5-15, new footage only | always on (native stereo) |
| `kling-3-pro` | `fal-ai/kling-video/v3/pro/image-to-video` | `start_image_url` | `end_image_url` | none | none | none | 0 | `"3"`..`"15"` | `generate_audio` |
| `kling-o3-ref` | `fal-ai/kling-video/o3/pro/reference-to-video` | `start_image_url` | none | `image_urls` (max 4, `@Image1`…) | none | none (one element may carry `video_url`, via `params`) | 0 | `"3"`..`"15"` | `generate_audio` |
| `kling-o3-v2v-ref` | `fal-ai/kling-video/o3/pro/video-to-video/reference` | `image_urls[0]` (`@Image1` in the prompt) | none | rest of `image_urls` (max 3) | none | `video_url` (max 1, `@Video1`) | 3-15 s | `"3"`..`"15"` | none; `keep_audio: false` |
| `seedance-2.0-mini` | `bytedance/seedance-2.0/mini/image-to-video` | `image_url` | `end_image_url` | none | none | none | 0 | string, e.g. `"5"` | `generate_audio` |
| `seedance-2.0-mini-ref` | `bytedance/seedance-2.0/mini/reference-to-video` | `image_urls[0]` | none | rest of `image_urls` (max 8) | `audio_urls` (max 3) | `video_urls` (max 3) | 15 s combined | string, e.g. `"5"` | `generate_audio` |
| `seedance-2.0-ref` | `bytedance/seedance-2.0/reference-to-video` | `image_urls[0]` | none | rest of `image_urls` (max 8) | `audio_urls` (max 3) | `video_urls` (max 3) | 15 s combined | string, e.g. `"5"` | `generate_audio` |
| `wan-3.0-ref` | `alibaba/wan-3.0/reference-to-video` | `reference_image_urls[0]` (`Image 1` in the prompt) | none | rest of `reference_image_urls` (max 9) | `reference_audio_urls` (max 5, 15 s combined) | `reference_video_urls` (max 5, `Video 1`…) | 15 s combined, 1-15 s each, ≥ 16 fps | integer 2-30 | `audio` |
| `veo-3.1-fast` | `fal-ai/veo3.1/fast/image-to-video` | `image_url` | none | none | none | none | 0 | `"4s"` / `"6s"` / `"8s"` | `generate_audio` |
| `vidu-q3` | `fal-ai/vidu/q3/image-to-video` | `image_url` | `end_image_url` | none | none | none | 0 | integer | `audio` |
| `vidu-q3-ref` | `fal-ai/vidu/q3/reference-to-video/mix` | `reference_image_urls[0]` | none | rest of `reference_image_urls` (max 3) | none | none | 0 | integer | `audio` |
| `gemini-omni-1.1-flash` | `google/gemini-omni-flash/v1.1/image-to-video` | `image_url` | `end_image_url` | none | none | none | 0 | integer 3-10 | no flag |
| `gemini-omni-1.1-flash-ref` | `google/gemini-omni-flash/v1.1/reference-to-video` | `image_urls[0]` (`<IMAGE_REF_0>` in the prompt) | none | rest of `image_urls` (max 9) | none | `reference_video_urls` (max 3) | 3 s each (9 s combined) | integer 3-10 | no flag |
| `gemini-omni-1.2-flash-ref` | `google/gemini-omni-flash/v1.2/reference-to-video` | `image_urls[0]` (named in plain words: "the first image") | none | rest of `image_urls` (max 9) | none | `reference_video_urls` (max 1) | 3 s | integer 3-15 | no flag |
| `muse-video-2` | `meta/muse-video-2/video-to-video` with a video ref, else `meta/muse-video-2/reference-to-video` | `reference_image_urls[0]` (`@Image1` in the prompt), optional | none | rest of `reference_image_urls` (max 19; 20 without a first frame) | `reference_audio_urls` (max 5) | `video_urls` (max 5, `@Video1`…) | 30 s combined, from 4 s each | integer 4-30 | always on |
| `muse-video-2-continue` | `meta/muse-video-2/continue-video` | `video_url` (the source clip, from `input.image`) | none | `reference_image_urls` (max 20, `@Image1`…) | `reference_audio_urls` (max 5) | none | 0 | integer 4-30, new footage only | always on |

Video-ref limits are from the fal model pages of 2026-09-25; `minimax-h3-ref` and the Gemini Omni rows
from the fal schemas of 2026-09-26. End frames and the `minimax-h3-max-i2v` row are from the fal schemas
of 2026-09-29. The Seedance 2.0 and 2.0 Mini values follow
Seedance 2.0's reference schema; check them against fal before a release.

**Wan 3.0 and Kling O3 limits.** `wan-3.0-ref`, `kling-o3-ref` and `kling-o3-v2v-ref` were checked on 2026-10-02
against three sources: the fal OpenAPI schema and llms.txt, the vendor docs (Alibaba Model Studio "Wan3.0 Video
Generation API Reference", Kling AI API "Omni Video Generation"), and fal 422 texts (none published). Where two
sources differ, the strictest value is used. The catalog checks only the counts; fal answers 422 for the rest.

| Limit | `wan-3.0-ref` | `kling-o3-ref` | `kling-o3-v2v-ref` |
| --- | --- | --- | --- |
| Image refs (`maxRefs`) | 9 + first frame = 10 | 4 (Kling: 7 without a video) | 3 + first frame = 4 |
| Audio refs | 5, 15 s combined, 1-15 s each | none | none |
| Video refs | 5, 15 s combined, 1-15 s each, ≥ 16 fps, ≤ 100 MB, mp4/mov | none top-level; one element `video_url` 3-10.05 s, 720-2160 px, 24-60 fps | 1, 3-15 s, 720-3840 px, 24-60 fps, ≤ 200 MB, mp4/mov |
| Input + output | input video + output ≤ 30 s | | |
| Duration | integer 2-30 | `"3"`..`"15"` | `"3"`..`"15"` |
| Prompt | 20,000 chars | 2,500 chars (Kling: 3,072 hard) | 2,500 chars (Kling) |
| Negative prompt | none | none | none |
| Resolution | `480p` / `720p` / `1080p` | none | none |
| Aspect | `adaptive`, `16:9`, `4:3`, `1:1`, `3:4`, `9:16` | `16:9`, `9:16`, `1:1` | `auto`, `16:9`, `9:16`, `1:1` |

Request fields map as: `prompt`, `image` (required, except on `muse-video-2`), `endImage` (see below), `refs`, `seconds` (default 5), `aspect` (default `9:16`,
sent where the model takes `aspect_ratio`; `vidu-q3` has none, its clip takes the image's aspect),
`resolution` (default `720p` Seedance, Wan, Veo, Vidu, Gemini Omni and Muse, `768P` MiniMax; fal's own H3 default is 2K), `audio` (default off),
`negative` (only `kling-3-pro` and `veo-3.1-fast` have `negative_prompt`; the other fal schemas have no
negative field, so it is not sent). `request.params` is merged last into the body, so any model field can
be set from the build file.

**Refs.** A ref with an `audio/*` MIME type is an audio ref (a voice timbre anchor). A ref with a `video/*`
MIME type is a video ref, for example the tail of the previous take. Every other ref is an image ref. Too many
image, audio or video refs for the model fail the item with a terminal error before any upload, so a shot is
never silently cut down:

```
[ai] fal model "kling-o3-ref" takes at most 4 reference images, got 6.
  Remove refs from input.refs, or use a model that takes more.
[ai] fal model "kling-o3-ref" takes no video references, got 1.
  Remove refs from input.refs, or use a model that takes more.
```

**Asset refs.** fal cannot use registered assets. An `image`, `endImage` or ref that `$ref`s an `asset` item fails the item with a terminal HTTP 400 error before any upload. Use provider `ark` for those items.

**Draft render.** fal refuses `input.fromDraft` in `estimate` and `submit`, before any upload, with a terminal error: `[ai] fal takes no draft render (input.fromDraft).` Use provider `ark` with a Seedance 2.5 draft.

**End frame.** `input.endImage` is the last frame: the clip ends on this image. Like `image`, it is a `$ref` or
`$file`. It goes out as `end_image_url` on the seven models with `end_image_url` in the End frame column; a body
gets the field only when the request has an end frame, so a request without one sends the same body as before.
Any other model fails the item with a terminal error before any upload:

```
[ai] fal model "veo-3.1-fast" takes no end frame.
  Remove input.endImage, or use a model that takes one: seedance-2.5, minimax-h3, minimax-h3-max-i2v, kling-3-pro, seedance-2.0-mini, vidu-q3, gemini-omni-1.1-flash.
```

```yaml
  - id: s01.clip
    task: video
    provider: fal
    input:
      model: minimax-h3-max-i2v
      prompt: "she opens the door"
      image: { $ref: s01.start }
      endImage: { $ref: s01.end }
```

**Video refs.** `minimax-h3-max-ref`, `minimax-h3-ref`, `wan-3.0-ref`, `gemini-omni-1.1-flash-ref` and `gemini-omni-1.2-flash-ref` send them as `reference_video_urls`; the Seedance reference models send
them as `video_urls`; `kling-o3-v2v-ref` sends its one video ref as `video_url`. A body gets the field only when the request has video refs.
`kling-o3-v2v-ref` needs its video ref: without one fal answers 422 (`video_url` is required). The plugin reads
clip lengths for Muse only. For the others `maxVideoRefSec` is data for the caller, which keeps the clips within it. The plugin does not
check fal's 12-file cap on H3 Max (first frame and every ref) either.

**Kling O3 video-to-video reference.** `kling-o3-v2v-ref` keeps the motion and camera of the reference video.
The first frame goes out as `image_urls[0]` (`@Image1`), the image refs after it, the video ref as `video_url`
(`@Video1`). It sends `keep_audio: false`, so the reference's own sound stays out of the clip; set
`params.keep_audio: true` to keep it. `elements` (`@Element1`…) go through `params`; image refs and elements
are 4 at most together. `kling-o3-ref` builds no `elements`, `end_image_url`, `multi_prompt` or `shot_type`
either: set them with `params`.

**MiniMax H3 dialogue.** H3 and H3 Max voice lines written in the prompt, e.g. `<d>[Japanese] 行こう。</d>`.
`minimax-h3-max-ref` and `minimax-h3-ref` send `prompt_expansion_mode: "balanced"` (H3 Max requires it; override with `params`).
`minimax-h3-max-i2v` sends `prompt_expansion_mode: "disabled"`, so a start + end frame clip follows the prompt as written.
`minimax-h3-ref` uses the H3 Max body builder: the two schemas take the same fields.

**MiniMax H3 Max extend.** `minimax-h3-max-extend` continues a clip. Put the source clip in `input.image`, for
example `{ $ref: s01.kling }`. It goes out as `video_url`: 1.625-60 s, up to 50 MB, aspect 0.4-2.5. The prompt says
what happens next, not what the source shows. The body sends `output: "continuation"`, so only the new footage comes
back, and `enable_prompt_expansion: false`. It sends no `aspect_ratio`: fal's `auto` keeps the source's aspect.
Any of these can be changed with `params`. The plugin does not check the source's length, size or MIME type.

**Muse Video 2.** One alias, `muse-video-2`; the inputs pick the mode:

| Request | Mode | fal endpoint |
| --- | --- | --- |
| no video ref | reference | `meta/muse-video-2/reference-to-video` |
| 1 to 5 video refs | guided | `meta/muse-video-2/video-to-video` |
| `muse-video-2-continue`, the source clip in `input.image` | continue | `meta/muse-video-2/continue-video` |

```yaml
  - id: s01.clip
    task: video
    provider: fal
    input:
      model: muse-video-2
      prompt: "@Video1 is a rough line drawing, a guide only. Shot 1 opens on @Image1: ..."
      image: { $ref: s01.frame }
      refs: [{ $ref: s01.face }, { $file: pencil.mp4 }]
      seconds: 9
```

The body has no seed and no audio flag: the model always makes sound. An empty list is never sent. These limits
are checked before any upload (fal schemas of 2026-12-18); a broken one is a terminal error:

| Limit | Value |
| --- | --- |
| `seconds` | a whole number, 4 to 30 |
| `resolution` | `720p` only |
| Prompt | 10,000 characters |
| Images | 20 with the first frame |
| Guide videos | 5, each from 4 s, 30 s together |
| Audio refs | 5 |
| Source of a continuation | from 4 s; fal sends the model its last 30 s |
| `image` | an image on `muse-video-2`, a video on `muse-video-2-continue` |

Lengths come from the `mvhd` box of an mp4 or mov. A file without a readable length (webm, a fragmented mp4) passes
the check and fal decides. `estimate` prices a request and checks none of these limits. fal's `X-Fal-Store-IO` and
object-lifetime headers cannot be set: the plugin has no custom headers.

### Video prices (USD per second)

| Key | USD/s |
| --- | --- |
| `seedance-2.5@480p`, `seedance-2.5-ref@480p` | 0.2205 |
| `seedance-2.5@720p`, `seedance-2.5-ref@720p` | 0.4730 |
| `minimax-h3@480P` / `@768P` / `@2K` / `@4K` | 0.05 / 0.06 / 0.13 / 0.16 |
| `minimax-h3-max-ref@480P` / `@768P` / `@1080P` | 0.05 / 0.08 / 0.16 |
| `minimax-h3-max-i2v@480P` / `@768P` / `@1080P` | 0.05 / 0.08 / 0.16 |
| `minimax-h3-ref@480P` / `@768P` / `@2K` / `@4K` | 0.05 / 0.06 / 0.13 / 0.16 |
| `minimax-h3-max-extend@480P` / `@768P` / `@1080P` / `@2K` | 0.05 / 0.08 / 0.16 / 0.32 |
| `kling-3-pro` / `kling-3-pro+audio` | 0.112 / 0.168 |
| `kling-o3-ref` / `kling-o3-ref+audio` | 0.112 / 0.14 |
| `kling-o3-v2v-ref` | 0.168 |
| `seedance-2.0-mini@480p` / `@720p`, `seedance-2.0-mini-ref@480p` / `@720p` | 0.0721 / 0.1547 |
| `seedance-2.0-ref@720p` / `@1080p` | 0.3034 / 0.682 |
| `wan-3.0-ref@480p` / `@720p` / `@1080p` | 0.05 / 0.10 / 0.20 |
| `veo-3.1-fast` / `veo-3.1-fast+audio` / `veo-3.1-fast@4k` | 0.10 / 0.15 / 0.35 |
| `vidu-q3@360p` / `@540p` / `@720p` / `@1080p` | 0.07 / 0.07 / 0.154 / 0.154 |
| `vidu-q3-ref@360p` / `@540p` / `@720p` / `@1080p` | 0.07 / 0.07 / 0.154 / 0.154 |
| `gemini-omni-1.1-flash@360p` / `@720p` / `@1080p` / `@4k`, same for `gemini-omni-1.1-flash-ref` | 0.03 / 0.10 / 0.15 / 0.30 |
| `gemini-omni-1.2-flash-ref@360p` / `@720p` / `@1080p` / `@4k` | 0.0273 / 0.0819 / 0.1229 / 0.2457 |
| `muse-video-2` (also `muse-video-2-continue`), per output second and per input video second | 0.08; 0.04 until 2027-01-01 00:00 Pacific |

Lookup order: `<alias>@<resolution>`, then `<alias>+audio` when audio is on, then `<alias>`.
`veo-3.1-fast` has a resolution row only for `4k`. At `720p` it takes `veo-3.1-fast+audio` with audio on,
`veo-3.1-fast` with audio off.
Cost = seconds × USD/s + input-video, reference-token or reference-image surcharge. `estimate` and the recorded cost use the same function.
fal also bills `wan-3.0-ref` for the seconds of its reference videos. The plugin does not read their lengths, so
the estimate counts the output seconds only.

**Muse Video 2 (`muse-video-2`, `muse-video-2-continue`).** Cost = (output seconds + input video seconds) × rate.
Both aliases read these keys:

| Key | Value |
| --- | --- |
| `muse-video-2` | 0.08 |
| `muse-video-2#videoRefUsdPerSec` | 0.08 |
| `muse-video-2#promoUsd` | 0.04 |
| `muse-video-2#promoVideoRefUsdPerSec` | 0.04 |
| `muse-video-2#promoEndsMs` | 2027-01-01 08:00 UTC, epoch milliseconds |

- The clock is read at each call, so a running process changes the rate by itself. The recorded cost uses the rate
  at the moment the clip is downloaded.
- fal says "until midnight Pacific on January 1, 2027". The table takes the start of that day, so a clip made on
  January 1 is never priced too low.
- An unresolved `$ref`, a video `$file` or an unreadable guide counts as 30 s. An image or audio `$file` counts as 0.
  A source clip counts 30 s at most. Not verified against a fal bill.
- An override of a list price also drops its discount: `{ "muse-video-2": 0.08 }` is 0.08 on every date. Override
  `#videoRefUsdPerSec` too for the input side.

Example: 9 s with an 8.46 s guide is 0.6984 with the discount, 1.3968 after it.

**Reference tokens (`minimax-h3-max-ref`, `minimax-h3-max-extend`).** Keys `<alias>#refTokensIncluded` (4096) and
`<alias>#refTokenUsdPer1k` (0.02). Surcharge = max(0, tokens − 4096) × 0.02 / 1000. Tokens:

| Input | Tokens |
| --- | --- |
| Image (first frame and each image ref), by aspect ratio from its PNG/JPEG/WebP header | 1:1 1024, 4:3 1376, 16:9 1824, 5:2 2560 (a ratio in between takes the next row up) |
| Image not resolved yet, or unreadable | 2560 |
| Any audio refs | 1200 in total (fal's 15 s maximum at ~80 tokens/s) |
| Each video ref | 2560, like an unreadable image. A known limit: the estimate does not read the clip, so it can be off for video refs |

Example: 5 s at 768P with four square images is 0.40; with five it is 0.42048. The estimate can only be
higher than fal's bill, never lower, as long as there are no video refs.
For `minimax-h3-max-extend` the source clip is counted like an unreadable image: 2560 tokens, inside the 4096
included. Not verified against a fal bill.

**Reference images (`minimax-h3-ref`).** Keys `minimax-h3-ref#refImagesIncluded` (5) and
`minimax-h3-ref#refImageUsd` (0.08). Surcharge = max(0, images − 5) × 0.08. Images are the first frame and
each image ref; audio and video refs do not count, an unresolved ref counts as an image. Example: 5 s at 768P
with the first frame and five image refs is 0.38.

**H3 Max image-to-video (`minimax-h3-max-i2v`).** Per second only: fal names no reference-token charge for it.
The rate is fal's list rate after the promo ends on 2026-09-30, so the estimate stays an upper bound. The end
frame does not change the price. Example: 5 s at 768P is 0.40.

Seedance 2.5 and 2.0 Mini 1080p have no bundled price. Add `seedance-2.5@1080p` (or
`seedance-2.0-mini@1080p`) to `priceOverrides` to use it.

### Video job protocol

1. **Upload.** `storage`: `POST uploadUrl { file_name, content_type }` → `{ upload_url, file_url }`, then
   `PUT upload_url` with the bytes. The first frame goes first (without one, the first ref), then every ref (image, audio, video) and the
   end frame, last, in parallel, 4 at a time. On any failure, a `data:<mime>;base64,...` URI for this and later files, logged
   once as `fal:upload:fallback`.
   **Upload cache.** Each storage URL is kept for the process in `state.uploads`, keyed
   `storage:<mime>:<sha256 of the bytes>`. The same face or tail clip is uploaded once, across items,
   attempts and runs, under any path. A data-URI fallback is never cached. The cache lives as long as the
   process; `app.stop()` keeps it.
2. **Submit.** `POST <queueUrl>/<endpoint>` with `Authorization: Key <FAL_KEY>`. The job id is JSON
   `{ endpoint, requestId, statusUrl, responseUrl }`; status and result URLs are used as fal returned them.
3. **Poll.** `GET statusUrl`: `IN_QUEUE` / `IN_PROGRESS` → pending. `COMPLETED` with `error` →
   `{ state: "failed", error }`. `COMPLETED` → `GET responseUrl`, download `video.url` →
   `{ state: "done", video, mimeType, costUsd, meta: { endpoint, requestId, seconds } }`.

## Image

`ImageRequest.model` is one of these aliases (default `imageDefaultModel`). Any other value throws
`Unknown fal image model`. A request with refs goes to the edit endpoint, else to the text endpoint.

| Alias | Text endpoint | Edit endpoint | Max refs | `params.resolution` | Aspects |
| --- | --- | --- | --- | --- | --- |
| `nano-banana-pro` | `fal-ai/nano-banana-pro` | `fal-ai/nano-banana-pro/edit` | 14 | native `1K` / `2K` / `4K`, default `1K`; `1080` → `1K` | `21:9 16:9 3:2 4:3 5:4 1:1 4:5 3:4 2:3 9:16` |
| `nano-banana-2.1` | `fal-ai/nano-banana-2.1` | `fal-ai/nano-banana-2.1/edit` | 14 | native `1K` / `2K` / `4K`, default `1K`; `1080` → `1K` | Pro's, plus `4:1 1:4 8:1 1:8` |
| `seedream-4.5-edit` | `fal-ai/bytedance/seedream/v4.5/text-to-image` | `fal-ai/bytedance/seedream/v4.5/edit` | 10 | `2K` → `image_size: "auto_2K"`; `1080` → preset name; `1K` / `4K` ignored | `9:16 16:9 1:1 3:4 4:3` |
| `gpt-image-2.5` (default) | `openai/gpt-image-2.5/sunburst/text-to-image` | `openai/gpt-image-2.5/sunburst/edit` | 16 | `2K` → 2K size; `1080` or none → preset name; `1K` / `4K` ignored | `9:16 16:9 1:1 3:4 4:3` |
| `gpt-image-2.6` | `openai/gpt-image-2.6/sunburst/text-to-image` | `openai/gpt-image-2.6/sunburst/edit` | 16 | `2K` → 2K size; `1080` or none → 1080 size; `1K` / `4K` ignored | `9:16 16:9 1:1 3:4 4:3` |
| `nano-banana-3` | `google/nano-banana-3` | `google/nano-banana-3/edit` | 14 | native `1K` / `2K` / `4K` / `8K`, default `1K`; `1080` → `1K` | `nano-banana-2.1`'s |

GPT Image 2.6 (Sunburst) has the 2.5 body. fal's
`reasoning_effort` (`low` / `medium` / `high`, fal default `high`) passes through `params` as it is.

Nano Banana 2.1 takes fal's other inputs as pass-through `params`: `thinking_level` (`minimal` / `medium` /
`high`), `safety_tolerance` (`"1"`–`"6"`), `seed`, `system_prompt`. Unset, fal uses its own defaults.

Nano Banana 3 is the fallback for GPT Image 2.6. It has Nano's body, with two differences: `8K` is a native
resolution (only on this model; any other model refuses it), and `output_format` is the caller's `png`, `jpeg` or
`webp`, else `png`. `thinking_level` (fal default `medium`), `safety_tolerance` (fal default `"4"`), `seed` and
`system_prompt` pass through `params` as above; ai sets none of them. `enable_web_search` and `sync_mode` stay false.
Its cost is the real one: fal answers `usage.cost`, and `costUsd` is that number (the table price when the result
has none). `meta.usage` carries `inputTokens`, `outputImageTokens` and `outputTextTokens`, each one only when fal
reports it as a number. No other model reads `usage`.

`params.resolution` must be `1K`, `2K`, `4K` or `1080` (`nano-banana-3` also takes `8K`); any other value is a terminal error. `aspect` defaults to
`9:16` and is checked against the size table of the resolution, when there is one.

| Aspect | Seedream default size | Seedream / GPT 2.5 `1080` preset | GPT 2.6 `1080` size | GPT `2K` size |
| --- | --- | --- | --- | --- |
| 9:16 | 1440×2560 | `portrait_16_9` | 1088×1920 | 1152×2048 |
| 16:9 | 2560×1440 | `landscape_16_9` | 1920×1088 | 2048×1152 |
| 1:1 | 1920×1920 | `square_hd` | 1088×1088 | 2048×2048 |
| 3:4 | 1920×2560 | `portrait_4_3` | 1440×1920 | 1536×2048 |
| 4:3 | 2560×1920 | `landscape_4_3` | 1920×1440 | 2048×1536 |

Bodies: nano `{ prompt, aspect_ratio, resolution, num_images: 1, output_format: "png", enable_web_search: false, sync_mode: false, image_urls? }`;
seedream `{ prompt, image_size, num_images: 1, max_images: 1, sync_mode: false, image_urls? }`;
gpt `{ prompt, image_size, quality, num_images: 1, output_format, background?, image_urls? }`. `params.quality` (gpt only) is
`auto`, `low`, `medium`, `high`, `xhigh` or `max`, else `high`. `params.output_format` (gpt only) is `jpeg`, `png`
or `webp`, else `png` with a transparent background, else `jpeg`. Nano always sends `png`.
`params.background` (gpt only) is `auto`, `transparent` or `opaque`; any other value is not sent. Nano and Seedream
never send it. `transparent` with `output_format: "jpeg"` is a terminal 400, thrown before the key is read or a ref
is uploaded: `[ai] fal image model "gpt-image-2.5" cannot write a transparent jpeg.` Without `params.background`
the body is unchanged. The prompt sent is `<prompt>\n\nAvoid: <negative>` when `negative` is set.
Every other param passes through, but the mapped fields win: a param never raises `num_images` or changes the size.

### Markup and mask edits

`ImageRequest.markup` and `ImageRequest.mask` are files that guide the edit of `refs[0]`. The image edited is always
the first ref, so both need at least one ref. fal reads them from the edit endpoint:

| Alias | `mask` | `markup` |
| --- | --- | --- |
| `gpt-image-2.6` | yes (`mask_url`) | yes (`markup_image_url`) |
| `gpt-image-2.5` | yes | no |
| `nano-banana-3` | yes | no |
| `nano-banana-pro`, `nano-banana-2.1`, `seedream-4.5-edit` | no | no |

A markup is a transparent PNG with the annotations only, the same size as `refs[0]`. A mask is the same size too:
white marks what to edit, black what to keep. The caller makes the sizes match: ai checks no pixels, and fal answers
422 before it bills when a markup does not fit the first image. fal takes one of the two, never both.

Refused with a terminal 400 in `estimate` and in `submit`, before the key is read or anything is uploaded, in this order:

1. `markup` and `mask` both set: `[ai] fal image takes input.markup or input.mask, not both.`
2. `markup` or `mask` set and no refs: `[ai] fal image input.<kind> edits input.refs[0], but there are no refs.`
3. the model does not take the kind: `[ai] fal image model "<alias>" does not take input.<kind>.` with
   `Use one of: <the aliases that do>.`

The file is uploaded in the same call as the refs and sent as `markup_image_url` or `mask_url`; `image_urls` holds the
refs only. A `params.markup_image_url` or `params.mask_url` never goes out next to an edit file: the file replaces
both. An unresolved `$ref` / `$file` is refused at `submit` only (`estimate` accepts it, as the runner plans the
unresolved form).

```yaml
items:
  - id: F04
    task: image
    provider: fal
    input:
      prompt: "The bartender looks down at the glass he is polishing."
      model: gpt-image-2.6
      refs: [{ $ref: s01.keyframe }, { $ref: s01.bartender-face }]
      markup: { $file: "fix/F04.markup.png" }
```

Refs must be resolved `{ path, mimeType, hash }` files at `submit`; `estimate` only counts them.
The result is `images[0]`: the MIME type is fal's `content_type`, else the download's `content-type`, else the URL
extension (`png jpg jpeg webp`), else `image/png`. `meta` is `{ model, endpoint, requestId, width?, height? }`.

## prompt-gen

`PromptGenRequest.model` is an OpenRouter id; `undefined` or `"default"` means `llmDefaultModel`. Any other id is
sent as is and needs a price. `app.fal.models("prompt-gen")` lists:

| OpenRouter id | In USD / M tokens | Out USD / M tokens |
| --- | --- | --- |
| `anthropic/claude-opus-5.5` (default) | 4 | 20 |
| `anthropic/claude-opus-5.6` | 4 | 20 |
| `anthropic/claude-sonnet-5` | 2 | 10 |
| `openai/gpt-6-sol` | 2 | 10 |
| `openai/gpt-6-astra` | 10 | 50 |
| `google/gemini-3.8-flash` | 0.75 | 3.75 |
| `x-ai/grok-4.7` | 2 | 6 |
| `google/gemini-4-carbon` | 4 | 20 |
| `google/gemini-4-argon` | 4 | 20 |

The two Gemini 4 rows were measured through fal on 2026-11-11: fal bills 4 / 20, where OpenRouter lists 2 / 10.

Also priced, not listed: `anthropic/claude-haiku-4.5` (1 / 5) and `google/gemini-2.5-flash` (0.3 / 2.5).

| Param | Values | Default |
| --- | --- | --- |
| `params.reasoning` | `off` / `low` / `medium` / `high`; `off` sends no `reasoning` | `medium` |
| `params.responseSchema` | a plain JSON schema object → `response_format: { type: "json_schema", json_schema: { name: "answer", schema, strict } }` | none |
| `params.strictSchema` | `true` makes the schema strict | `false` |
| `params.images` | one or many `{ path, mimeType, hash }`, uploaded, sent as `image_url` parts after the text | none |
| `params.max_tokens` | a positive integer | `32000` |
| `temperature` | clamped to 0..2 | not sent |

No other param is copied. The body is
`{ model, messages, max_tokens, temperature?, reasoning?, response_format?, tools?, tool_choice? }`, with a system
message only when `system` is set. A request without `messages`, `tools`, `toolChoice` and `cacheSystem` posts the
same bytes as 0.11.0.

`estimate` needs no key and no network: `tokens(system) + tokens(prompt)` in, `max_tokens` out, at the model's
price (a token is 4 ASCII characters or 1 other character). With `messages` the input is the tokens of all the
text sent (system, text parts, assistant texts, tool-call argument JSON) plus 1 000 per image part. The actual
cost is fal's `usage.cost`, else `usage.prompt_tokens` / `completion_tokens` at the table price, else the character
rule on the text sent; `meta.costSource` says which. An answer cut by `max_tokens` is `meta.partial: true` (logged
`fal:llm:partial`); a null content cut by length is `""`. The result carries `toolCalls`, `finishReason` and `usage`;
`meta` is `{ modelId, reasoning, provider, finishReason, promptTokens, completionTokens, costSource, partial }`, as before.

### Tool calling and cache

With `messages` the request is a multi-turn chat and `prompt` is ignored (it may be `""`).

| Request | Body |
| --- | --- |
| `cacheSystem: true` | the system content becomes `[{ type: "text", text, cache_control: { type: "ephemeral" } }]` |
| user message | `{ role: "user", content }`, a string or parts |
| assistant message | `{ role: "assistant", content, tool_calls? }`, each call `{ id, type: "function", function: { name, arguments: JSON.stringify(input) } }` |
| tool message | `{ role: "tool", tool_call_id, content }`, a string or parts |
| text part | `{ type: "text", text }`, plus `cache_control: { type: "ephemeral" }` with `cache: true` |
| image part | uploaded like `params.images`, in message order, sent as `{ type: "image_url", image_url: { url } }` |
| `tools` | `[{ type: "function", function: { name, description, parameters: inputSchema } }]`; an empty list sends none |
| `toolChoice` | `tool_choice`: `"auto"` / `"none"` / `"required"` as is, `{ name }` as `{ type: "function", function: { name } }`; not sent when unset |

`cache_control` is for Anthropic models; other model families ignore it. Whether it passes through fal is not
confirmed, see "Does fal pass `cache_control` through" below. `cacheTtl` is ignored on fal: every mark is sent
without `ttl` (5 minutes), because the pass-through of `cache_control` itself is not confirmed. `messages: []` and `params.images` together with
`messages` are a terminal 400 before any upload.

The answer's `choices[0].message.tool_calls` become `toolCalls`: `arguments` is parsed, `""` or missing is `{}`, text
that is not JSON throws `ToolArgumentsError` with the raw text (never retried). A null content is `""` when the
answer has tool calls or ended by `tool_calls` or `length`. `finishReason` is `stop`, `tool_calls` or `length` as
sent, else `other`.

| `usage` | From fal's `usage` | When fal does not report it |
| --- | --- | --- |
| `promptTokens` | `prompt_tokens` | `0` |
| `completionTokens` | `completion_tokens` | `0` |
| `cachedTokens` | `cache_read_input_tokens`, else `prompt_tokens_details.cached_tokens` | `0` |
| `cacheWriteTokens` | `cache_creation_input_tokens`, else `prompt_tokens_details.cache_write_tokens` | `0` |
| `cachedReadTokens` | the same count as `cachedTokens` | the key is absent |
| `cachedWriteTokens` | the same count as `cacheWriteTokens` | the key is absent |

`cachedReadTokens` and `cachedWriteTokens` tell a reported `0` from "not reported". A reported `0` is kept as `0`.
`cachedTokens` reads `cache_read_input_tokens` first. Before this change it read only
`prompt_tokens_details.cached_tokens`.

**Cost.** `costUsd` is fal's `usage.cost` when fal reports it. Else it is the token counts × the table price.
The table has no cache rates. So in the token fallback cached tokens are priced as normal input tokens. The
fallback never shows a cache saving. Only `usage.cost` can show one.

#### Does fal pass `cache_control` through

Status: NOT confirmed live. No saving is claimed until the check below shows `cached_tokens > 0`.

What the plugin sends:

- `cache_control: { type: "ephemeral" }` on the system text with `cacheSystem: true`.
- `cache_control: { type: "ephemeral" }` on every text part with `cache: true`, in user and tool messages.

What is documented:

- OpenRouter documents `cache_control` on text parts for Anthropic models.
- fal's router endpoint schema accepts open bodies (`additionalProperties: true`). It says the body follows the
  OpenAI chat completions format.
- The response `usage` is fal's shape: `prompt_tokens`, `completion_tokens`, `total_tokens`, `cost`,
  `prompt_tokens_details`.

What is not documented:

- fal does not state that `cache_control` reaches Anthropic.
- The mark on tool-role parts is not in OpenRouter's examples.

#### Live check (paid, about 0.03 USD per request, run by hand)

The script makes exactly one request per run. Save it outside the repo as `check-cache.ts`. It needs `FAL_KEY`
in the environment.

```bash
bun check-cache.ts          # run 1: writes the cache
bun check-cache.ts          # run 2: within 5 minutes of run 1, reads the cache
bun check-cache.ts string   # run 3: within 5 minutes of run 2, tool result as a plain string
```

```ts
// check-cache.ts: one paid request to fal per run. Prints the answer's usage.
const CHAT_URL = "https://fal.run/openrouter/router/openai/v1/chat/completions";
const MARK = { type: "ephemeral" };

const key = process.env.FAL_KEY;
if (!key) throw new Error("FAL_KEY is not set.");

// About 30 000 characters, the same on every run: no time, no random.
// The prefix must be above the 4096-token cache minimum of the model.
const NOTES = Array.from(
  { length: 530 },
  (_, index) =>
    `Note ${String(index + 1).padStart(3, "0")}: scene ${index + 1} opens on a wide shot of the harbour.`
).join("\n");

// Run 3 ("string"): the tool result is a plain string and the mark moves to a next user message.
const asString = process.argv[2] === "string";
const toolResult = asString
  ? { role: "tool", tool_call_id: "toolu_01", content: NOTES }
  : {
      role: "tool",
      tool_call_id: "toolu_01",
      content: [{ type: "text", text: NOTES, cache_control: MARK }]
    };
const followUp = asString
  ? [
      {
        role: "user",
        content: [{ type: "text", text: "Answer in one word.", cache_control: MARK }]
      }
    ]
  : [];

const body = {
  model: "anthropic/claude-opus-5.5",
  max_tokens: 16,
  tools: [
    {
      type: "function",
      function: {
        name: "read_notes",
        description: "Return the production notes.",
        parameters: { type: "object", properties: {} }
      }
    }
  ],
  messages: [
    { role: "system", content: "You answer in one word." },
    { role: "user", content: "Read the notes." },
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "toolu_01", type: "function", function: { name: "read_notes", arguments: "{}" } }
      ]
    },
    toolResult,
    ...followUp
  ]
};

// The same auth header as the plugin's client: "Authorization: Key <FAL_KEY>".
const response = await fetch(CHAT_URL, {
  method: "POST",
  headers: { Authorization: `Key ${key}`, "content-type": "application/json" },
  body: JSON.stringify(body)
});
const answer = await response.json();

console.log(`HTTP ${response.status}, ${asString ? "string" : "part"} form`);
console.log(JSON.stringify(answer.usage ?? answer, null, 2));
```

What the output means:

| Run | Output | Meaning |
| --- | --- | --- |
| 1 | `cache_write_tokens` (or `cache_creation_input_tokens`) > 0 | marks on tool parts pass through |
| 2 | `cached_tokens` > 0 | reads work |
| 3 | `cached_tokens` > 0 | the string form and the part form share the cache |
| any | all zero, or the fields are missing | fal drops the mark or hides the counts. Compare `usage.cost` of run 1 and run 2: a read costs about 0.1× input |

When the script prints no `usage`, it prints the whole answer. That is the error body.

## Music

`MusicRequest.model` is required and names one of these aliases; there is no fallback between them.

| Alias | Endpoint | Length | Billing | Body |
| --- | --- | --- | --- | --- |
| `elevenlabs-music-v2.5` | `fal-ai/elevenlabs/music/v2.5` | 3 000–600 000 ms | per started minute | with chunks: `{ composition_plan: { chunks: [{ text, duration_ms, positive_styles, negative_styles? }] }, seed?, output_format: "mp3_48000_192" }`; without: `{ prompt, music_length_ms, force_instrumental: true, output_format: "mp3_48000_192" }` |
| `stable-audio-2.5` | `fal-ai/stable-audio-25/text-to-audio` | 1 000–190 000 ms | per generation | `{ prompt, seconds_total: ceil(lengthMs / 1000), seed? }` |

The request is validated with zod first (the message names the bad field), then: the alias, the model's length
range, and the chunks (each 3 000–120 000 ms, at most 30, adding up to `lengthMs`). Chunks are validated for Stable
Audio too, though its body ignores them. `params` never reach the body. Every failure is a terminal 400, e.g.

```
[ai] Invalid music request: chunks add up to 50000 ms, not 60000.
  Fix the build item that produced it.
```

The result is `audio`: the MIME type is fal's `content_type`, else the download's `content-type`, else the URL
extension (`mp3 wav ogg opus`), else `audio/mpeg`. `meta` is `{ model, endpoint, requestId, lengthMs }`.

## Upscale

`UpscaleRequest.model` is required and names one of these aliases; there is no fallback between them. The input is
one video by `$ref` or `$file`, a `factor` from 1 to 4 and the source length in `seconds`.

| Alias | Endpoint | Fixed body fields | Billing |
| --- | --- | --- | --- |
| `starlight-fast-2` | `topaz/upscale/video/generative` | `model: "Starlight Fast 2"`, `H264_output: true` | per second of source video |
| `starlight-precise-2.6` | `topaz/upscale/video/generative` | `model: "Starlight Precise 2.6"`, `H264_output: true` | per second of source video |
| `proteus` | `fal-ai/topaz/upscale/video` | `H264_output: true` | per second of source video |
| `flashvsr-plus` | `fal-ai/flashvsr-plus` | `model: "base"`, `temporal_compression: 1`, `color_fix: true` | per megapixel of output; the table rate assumes 1080×1920 at 24 fps |

`flashvsr-plus` is not Topaz: it gets no `H264_output` (it writes an X264 `.mp4` by default). `base` at
`temporal_compression: 1` is the quality that matched Starlight Fast 2 on a test segment. `color_fix: true`
keeps the colors of the source, so a FlashVSR+ segment matches the Starlight segments around it; without it
the output runs warmer. fal passed this model on a segment every Topaz model refused for content policy.

The body is `{ ...params, ...fixed, upscale_factor: factor, video_url }`. The fixed fields and `upscale_factor` win
over `params`, so a build item cannot flip `H264_output` or the model; any other param (`target_fps`,
`enable_safety_checker`, ...) passes through. `video_url` is the uploaded source.

The request is validated with zod first (the message names the bad field): `model` a non-empty string, `factor`
1–4, `seconds` above 0, `params` an object. `estimate` does not read `video`: the runner estimates before the `$ref`
resolves. `submit` also needs a resolved `{ path, mimeType, hash }` whose `mimeType` starts with `video/`. Every
failure is a terminal 400 before the key is read, e.g.

```
[ai] Invalid upscale request: factor Too small: expected number to be >=1.
  Fix the build item that produced it.
```

The video goes to fal storage through the shared upload (cached in `state.uploads` by content, so one process uploads
the same video once). It never goes as a data URI, whatever `upload` says, and a failed upload fails the submit. The upload and
the result download run under `jobTimeoutMs`, not `timeoutMs`: a minute of 1080×1920 video does not fit the 60 s
limit of one request. The queue submit, status and result calls keep `timeoutMs`. `poll` is stateless across
processes: the runner adopts the journaled job id after a crash.

The result is `video`: the MIME type is fal's `content_type`, else the download's `content-type`, else the URL
extension (`mp4 mov webm`), else `video/mp4`. A result without `video.url` throws
`[ai] fal returned an incomplete upscale result.` `meta` is `{ model, endpoint, requestId, seconds, factor }`.

The price is the rate times `seconds`: 62.4 s of `starlight-fast-2` is $3.744. fal bills more for output above
1080p / 30 fps; the bundled rates are the ≤1080p / 30 fps rates, so override `upscale:<alias>` when you go above.

## Sfx

`SfxRequest.model` is required and names this alias. The output is always mp3 (`audio/mpeg`): the game engine
reads mp3 only (D1).

| Alias | Endpoint | Duration | Billing | Body |
| --- | --- | --- | --- | --- |
| `elevenlabs-sfx-v2` | `fal-ai/elevenlabs/sound-effects/v2` | 500–22 000 ms, optional | per started second | `{ text, duration_seconds?, prompt_influence?, loop?, output_format: "mp3_44100_128" }` |

The request is validated with zod first (the message names the bad field): `prompt` 1–450 characters,
`promptInfluence` 0–1, `loop` a boolean. Then the alias and the duration range. `durationMs` goes out as
`duration_seconds` (600 ms is 0.6). `params` are not read, so nothing can change the output format. Every failure
is a terminal 400 before the key is read.

Without `durationMs` the model picks the length, and `estimate` and the recorded cost bill the 22 s cap
(`$0.044`), an upper bound for the budget gate.

The result is `audio`. Its MIME type is fal's `content_type`, else the download's `content-type`, else the URL
extension, else `audio/mpeg`. Anything but `audio/mpeg` (or its alias `audio/mp3`) is a terminal 415, never
returned:

```
[ai] fal returned "audio/wav" for sfx model "elevenlabs-sfx-v2", not mp3 (audio/mpeg).
  sfx output is mp3 only: run the item with provider elevenlabs.
```

`meta` is `{ model, endpoint, requestId, durationMs? }`.

## Sprite

A sprite item takes an existing image by `$ref` or `$file` and returns a transparent RGBA PNG (D2). The handler
removes the background on fal, then calls `processSprite` from the sprite plugin (trim, resize, padding, PNG).

| Alias | Endpoint | Billing | Body |
| --- | --- | --- | --- |
| `birefnet` | `fal-ai/birefnet/v2` | per image | `{ image_url, model: "General Use (Light)", operating_resolution: "1024x1024", output_format: "png", refine_foreground: true }` |
| `none` | no call | 0 | none: the source is already transparent, so it goes to the pixel step as it is |

| Param (`birefnet` only) | Values | Default |
| --- | --- | --- |
| `params.model` | `General Use (Light)`, `General Use (Light 2K)`, `General Use (Heavy)`, `Matting`, `Portrait`, `General Use (Dynamic)` | `General Use (Light)` |
| `params.operating_resolution` | `1024x1024`, `2048x2048`, `2304x2304` | `1024x1024` |

No other param is read. `none` reads no params.

`estimate` reads `model` only: the runner estimates before it resolves the `source` `$ref`. `execute` checks the
whole request before the key is read or anything is uploaded: the alias, a resolved `{ path, mimeType, hash }`
source, the pixel options (`padding` a whole number ≥ 0, `size` whole numbers ≥ 1, `fit`, `alphaThreshold`
0–255) and the params. Every failure is a terminal 400, e.g.

```
[ai] fal sprite got an unresolved source.
  Run the item through app.runner, or pass a { path, mimeType, hash } file.
```

`birefnet` flow: upload the source (the shared upload and its cache), queue the job, wait, download `image.url`,
then `processSprite`. `none` reads the source file and calls `processSprite`; it needs no key. `meta` is
`{ model, endpoint?, requestId?, width, height, trimBox }`.

## Call

`("call", "fal")` runs one fal queue endpoint of the caller's choice through the normal run path: cost, retries,
lanes, the journal and the content cache are the runner's. `moku call <endpoint> --input <json>` builds one item of
this task; a build file can carry many (`task: call`, `provider: fal`). There is no `execute` and no `app.fal.*`
method: the runner drives `submit` + `poll`, so the fal job id is journaled before any wait.

```yaml
items:
  - id: mask
    task: call
    provider: fal
    input:
      endpoint: fal-ai/sam-3/image
      input:
        prompt: wall
        image_url:
          $file: plates/s03.png
```

| Field | Type | Meaning |
| --- | --- | --- |
| `endpoint` | `string` | fal endpoint id, the path after the queue host. Must have a price row (the table is the allow-list). |
| `input` | `object` | The endpoint's own body. Strings, numbers and booleans are posted as they are. |
| `params` | `object` | The runner always sends it. Not posted. |

**`$file`.** A local file in `input` is marked `{ "$file": "<path>" }` at any depth, in arrays too. The runner hashes
its bytes into the artifact key and hands the handler a resolved file `{ path, mimeType, hash }`. `submit` uploads
each resolved file once (the shared upload and its cache) and posts its URL where the file was. An object counts as a
resolved file only with exactly the string fields `path`, `mimeType` and `hash`; any other value is posted as it is,
so an `https://` string stays a string.

**Answer.** fal's result body as JSON text, mime `application/json`. The store, and so the cache, holds exactly what
fal said. `meta` is `{ endpoint, requestId, unit, units }`. fal gives no cost with an answer (the queue status has
only `metrics.inference_time`), so the cost is the bundled row times the units of the call.

### Units and prices

fal page lines read 2026-11-11.

| Endpoint | Unit | USD | fal page line | Units of one call |
| --- | --- | --- | --- | --- |
| `fal-ai/sam-3/3d-body` | request | 0.02 | "Your request will cost $0.02 per unit." https://fal.ai/models/fal-ai/sam-3/3d-body/llms.txt . The unit is not named: not confirmed. | 1 |
| `fal-ai/sam-3/image` | request | 0.005 | "Your request will cost $0.005 per request." https://fal.ai/models/fal-ai/sam-3/image/llms.txt | 1 |
| `fal-ai/sam-3/video-rle` | 16-frames | 0.005 | "Your request will cost $0.005 per 16 frames of video." https://fal.ai/models/fal-ai/sam-3/video-rle/llms.txt | `ceil(result.rle.length / 16)`: the answer has one `rle` entry per frame |
| `microsoft/moge-2` | megapixel | 0.01 | "Billing is calculated per megapixel of the input image, rounded up to the next whole megapixel", "Each megapixel costs $0.01." https://fal.ai/models/microsoft/moge-2/llms.txt | `ceil(width * height / 1_000_000)` of `input.image_url`. 1080x1920 is 3 units. |
| `openai/gpt-image-2.5/sunburst/edit` | no row | | per 1M text and image tokens, by quality: https://fal.ai/models/openai/gpt-image-2.5/sunburst/edit/llms.txt | run it as the `image` task, which has the price by size and quality |

`estimate` is one unit of the row: no network, no key, no file read (the `$file` is not resolved yet). For `megapixel`
and `16-frames` the units are known only with the file or the answer, so a `--max-cost` check can be off by the
difference; the journal's `actual_cost_usd` is exact.

### Errors

Both are `TerminalProviderError` (400), thrown before the key is read, any upload or the POST:

```
[ai] No price for fal endpoint "<endpoint>".
  Add "call:<endpoint>" to fal.priceOverrides (USD per request).
```

```
[ai] Cannot price fal endpoint "<endpoint>".
  It is billed per megapixel of input.image_url: pass that image as a local PNG, JPEG or WebP file.
```

The first is thrown by `estimate` and `submit` for an endpoint with no `call:<endpoint>` row. The second is thrown by
`submit` when the unit is `megapixel` and `input.image_url` is not a resolved file that is still there and whose size
the header reader (PNG, JPEG, WebP) understands. A request that is not an `endpoint` string plus an `input` object is
`[ai] Invalid fal call request.` (400).

**Units unknown.** After a paid call the units may still be unknown: no `rle` array in the answer, or the image file
is gone when a later process adopts the job. The cost is then one unit and the handler warns once,
`fal:call:units-unknown { endpoint, requestId }`. The item is never failed for it: the answer is paid for.

With `requestLog` set, each submit writes one line with `task: "call"`, `model` and `endpoint` the endpoint id,
`prompt` the `input.prompt` string (else `""`), and the body cut like every task's.

## Shared client

**Upload.** Every task uploads the same way: `POST uploadUrl { file_name, content_type }` → `{ upload_url, file_url }`,
then `PUT upload_url`. Files of one call go 4 at a time, in order. A failed upload switches the rest of the session
to data URIs, logged once as `fal:upload:fallback`. Storage URLs are cached in `state.uploads` by
`storage:<mime>:<sha256>`, shared by every task and kept for the life of the process.

**Queue (image, music, sfx, sprite, upscale, call).** `submit` POSTs `<queueUrl>/<endpoint>` without the caller's signal (a billed job always
returns its id; an abort is checked after the uploads). The job id is JSON `{ endpoint, requestId, statusUrl, responseUrl }`,
the same codec as video. `poll` reads the status once: `IN_QUEUE` / `IN_PROGRESS` pending, `COMPLETED` with `error`
failed, `COMPLETED` collected (result, then the CDN download without the key), an unknown status pending with a
`fal:poll:unknown-status` warn. `execute` waits in process: a retryable status error counts as pending
(`fal:poll:retry`), an abort ends the wait with the signal's reason.

**Request log.** Off by default. With `requestLog` set, every billable request writes one JSONL line: each queue
submit of video, image, music, sfx, sprite, upscale and call, and each prompt-gen POST attempt.

```json
{"at":"2026-09-29T10:00:00.000Z","task":"image","model":"gpt-image-2.5","endpoint":"openai/gpt-image-2.5/sunburst/edit","requestId":"019a…","prompt":"hero shot","body":{"image_size":"portrait_16_9","quality":"high","num_images":1,"output_format":"jpeg","image_urls":["face.png"]}}
```

`requestId` is fal's request id (prompt-gen: the answer's `id`); a failed request has `error: { errorType, status?, kind? }`
instead, never the error text. prompt-gen's `prompt` is `request.prompt`, or with `messages` the text of the last
user or tool message. `body` is the posted body without its prompt field (`prompt`, sfx `text`, or the chat `messages`),
every string cut: http(s) URLs to `<host>/…/<last segment>`, data URIs to `data:<mime>;<length>`. Ref URLs
(`image_urls`, the chat `image_url` parts) become the file names when there is one per uploaded file, else
`{ count }`. The markup or mask URL (`markup_image_url`, `mask_url`) is logged as its file name. Video matches `image_urls` to the first frame and the image refs, or to the image refs alone on
`kling-o3-ref`; its other URL fields (`image_url`, `end_image_url`, `reference_image_urls`, …) are cut like any
string. Never the key or a header. A failed write warns `fal:request-log:failed` once and never fails the request.

## Prices

One merged table: each task's bundled rows, then `priceOverrides` (overrides win). Video keys stay unprefixed; the
other tasks' keys carry the task:

| Key | USD | Unit |
| --- | --- | --- |
| `image:nano-banana-pro@1K` / `@2K` / `@4K` | 0.15 / 0.15 / 0.30 | per image |
| `image:nano-banana-2.1@1K` / `@2K` / `@4K` | 0.15 / 0.15 / 0.30 | per image, Pro's prices as an upper bound: fal lists none |
| `image:seedream-4.5-edit` | 0.04 | per image |
| `image:gpt-image-2.5` | 0.05 | per image |
| `image:gpt-image-2.5@2K` | 0.06 | per image, estimated from fal's high-quality size table |
| `image:gpt-image-2.6` / `@2K` | 0.05 / 0.06 | per image, 2.5's prices as an upper bound: fal bills 2.6 in tokens, 1920×1072 high ≈ 0.039 of image output |
| `image:nano-banana-3@1K` / `@2K` / `@4K` / `@8K` | 0.15 / 0.15 / 0.30 / 0.60 | per image, a budget upper bound: 2K measured 0.098 from `usage.cost`; 4K and 8K are a guess from fal's note that the cost grows with the resolution. The journal gets `usage.cost` |
| `music:elevenlabs-music-v2.5` | 0.60 | per started minute |
| `music:stable-audio-2.5` | 0.20 | per generation |
| `llm:<id>#in` / `llm:<id>#out` | the prompt-gen table | per M tokens |
| `sfx:elevenlabs-sfx-v2` | 0.002 | per started second |
| `sprite:birefnet` | 0.002 | per image, an estimate: fal bills $0.0008 per compute second and publishes no per-image figure |
| `upscale:starlight-fast-2` / `upscale:starlight-precise-2.6` / `upscale:proteus` | 0.06 / 0.12 / 0.02 | per second of source video, the ≤1080p / 30 fps rate: fal bills more above it |
| `upscale:flashvsr-plus` | 0.025 | per second of source video. fal bills $0.0005 per megapixel of output (width × height × frames) at `temporal_compression: 1`; 0.025 is exact for 1080×1920 at 24 fps only |
| `call:fal-ai/sam-3/3d-body` / `call:fal-ai/sam-3/image` | 0.02 / 0.005 | per request |
| `call:fal-ai/sam-3/video-rle` | 0.005 | per 16 frames of video |
| `call:microsoft/moge-2` | 0.01 | per megapixel of the input image, rounded up |

GPT Image prices are the `high` quality price. `params.quality` `xhigh` multiplies the row by 1.78, `max` by 4,
the same ratio at every size in fal's table. Lower qualities keep the `high` price as an upper bound.

Image lookup: `image:<alias>@<resolution>` when a resolution is planned, then `image:<alias>`. A missing price is
a terminal error before any upload or charge:

```
[ai] No price for fal image model "gpt-image-2.5".
  Add it to fal.priceOverrides.
```

A `call:<endpoint>` override sets the rate of that endpoint (USD per billed unit) and adds an endpoint with no bundled
row, which is then billed per request. An endpoint with no row is refused before any upload or POST (see [Call](#call)).
There is no `call:` row for GPT Image: fal bills it per token, so it runs as the `image` task.

Video keys, lookup and surcharges are in [Video prices](#video-prices-usd-per-second).

## Errors

| Condition | Result |
| --- | --- |
| Caller abort | Rethrown unchanged (clean pause). It stops uploads; a queue POST already sent runs to the end, so a billed job always returns its id |
| Request timeout / network failure | Retryable, `kind: "timeout"` / `"network"` (a poll keeps polling) |
| The runtime's socket idle timer fires (a `TimeoutError` that is not `timeoutMs`) | Retryable, `kind: "timeout"`, the message names the seconds. Bun's timer is off for every fal call (`timeout: false`), so only `timeoutMs` ends a silent long call |
| 429 | Retryable, `status: 429`, `Retry-After` honored |
| 5xx | Retryable, `status` |
| Any answer whose text says the request "isn't available in your region" (Gemini Omni with an uploaded video; fal types it `content_policy_violation`) | `RegionBlockedError`, a retryable 503, never flagged. On a job's status or result it ends the job `failed`, so the next attempt submits again |
| 422 `content_policy_violation`, `error_type` with `content_policy`, or fal's text matching `sensitive` / `likeness` / `nsfw` / `moderation` (any case) | Flagged, never re-queued |
| Other 4xx | Terminal, `status` |
| Result or download of a `COMPLETED` job answers 400 or 422 | `failed`, terminal: fal's verdict on the job, never polled again |
| Result or download of a `COMPLETED` job fails with another 4xx | Retryable 503 (`fal:result:unreadable`): the clip exists and is paid for, so polling goes on and the job stays adoptable |
| Job `COMPLETED` + `generation_timeout` / `downstream_service_unavailable` / `internal_server_error` | `failed` with a retryable 503: the next attempt submits again |
| Job `COMPLETED` + other error | `failed`, terminal 400 |
| `FAL_KEY` not set, unknown model, missing image, too many refs, end frame on a model without one | Plain error: terminal after one attempt, nothing billed |
| Poll with `FAL_KEY` not set, or the status call answers 401 / 403 | Plain error with no `status` and no `kind` (`[ai] fal cannot poll without a valid API key.`): the runner marks the job `expired`, not `failed`, so the next run adopts the same job instead of paying again |
| Call: an endpoint with no price row, a megapixel endpoint whose `input.image_url` is not a readable local PNG, JPEG or WebP, or a request that is not an `endpoint` plus an `input` object | `TerminalProviderError` (400) before the key is read, anything is uploaded or anything is billed |
| Call: a paid answer whose units cannot be counted (no `rle` array, the image file gone) | Billed as one unit, warns `fal:call:units-unknown`, never failed |
| Image, prompt-gen, music, sfx, sprite or upscale: unknown model, too many refs, bad resolution, aspect or params, invalid music, sfx, sprite or upscale request, a source that is not a video, unresolved sprite source, missing price | `TerminalProviderError` (400) before the key is read, anything is uploaded or anything is billed |
| sfx: the result is not mp3 | `TerminalProviderError` (415), never returned |
| sprite: the cut-out is fully transparent | Plain error from `processSprite`: `[ai] Sprite is empty after background removal.` |
| Image, music or upscale: result or download of a `COMPLETED` job answers 400 / 422, or is flagged | `failed`: fal's verdict, logged `fal:image:failed` / `fal:music:failed` / `fal:upscale:failed` |
| Image, music or upscale: result or download fails with another 4xx | Retryable 503 (`fal:result:unreadable`), same rule as video |
| Image, music or upscale `execute`: the in-process wait passes `jobTimeoutMs` | Retryable, `kind: "timeout"`; the job keeps running on fal and stays adoptable through `poll` |
| prompt-gen: 401 / 403 | `PromptGenUnavailableError`, reason `auth`, never retried: `promptGen` moves to its next fallback provider |
| prompt-gen: 402 / 429 | `PromptGenUnavailableError`, reason `limit`, never retried |
| prompt-gen: 5xx or request timeout | Retried in the handler, 3 attempts at most, backoff 1 s then 2 s (logged `fal:llm:retry`) |
| prompt-gen: a 2xx answer with `error.message` | Flagged when it names `content_policy`, else terminal 400 `[ai] fal LLM returned an error: <text>` |
| prompt-gen: tool-call `arguments` that are not JSON | `ToolArgumentsError` (`toolName`, `raw`), never retried |
| upscale: the video upload fails | The provider error of the upload, nothing is queued, no data-URI fallback |
| Incomplete result body (no `images[0].url`, `audio.url`, `image.url`, `video.url`, `choices[0].message.content`) | Plain two-line error |
| `upload`: a new storage upload returns a file URL without `https://` | Plain error: `[ai] fal returned an unreadable upload target.\n  Expected an https file URL.` |

Messages start with `[ai]` and never contain the key or the prompt. Logs carry ids, statuses, counts and error
classes, never prompts.

## API

```ts
app.fal.info(); // => { provider: "fal", configured: true, models: ["seedance-2.5", ...] }
app.fal.models("prompt-gen")[0]; // => { id: "anthropic/claude-opus-5.5", price: { inputPerM: 4, outputPerM: 20 } }
app.fal.models("music"); // => [{ id: "elevenlabs-music-v2.5", price: { usd: 0.6, per: "minute" } }, { id: "stable-audio-2.5", price: { usd: 0.2, per: "generation" } }]
app.fal.models("image")[0]; // => { id: "nano-banana-pro", price: { usd: 0.15, per: "image" } }
app.fal.models("video")[0]; // => { id: "seedance-2.5", price: { usd: 0.473, per: "second" } }
app.fal.models("sfx"); // => [{ id: "elevenlabs-sfx-v2", price: { usd: 0.002, per: "second" } }]
app.fal.models("sprite"); // => [{ id: "birefnet", price: { usd: 0.002, per: "image" } }, { id: "none", price: { usd: 0, per: "image" } }]
app.fal.models("upscale"); // => [{ id: "starlight-fast-2", price: { usd: 0.06, per: "second" } }, { id: "starlight-precise-2.6", price: { usd: 0.12, per: "second" } }, { id: "proteus", price: { usd: 0.02, per: "second" } }, { id: "flashvsr-plus", price: { usd: 0.025, per: "second" } }]
```

`info()` is unchanged: `configured` is true when `FAL_KEY` (or the configured variable) is set; `models` are the
video aliases. `models(task)` lists one task's models in catalog order with their effective price (video and image
at the model's default resolution, video with audio off and no refs; sfx and upscale per second); no network, no key. The price shape narrows
on `"inputPerM" in info.price`. Any other task string throws `[ai] Unknown fal task "x".`

### `app.fal.upload(file, opts?)`

```ts
upload(
  file: { path: string; mimeType: string },
  opts?: { signal?: AbortSignal }
): Promise<{ url: string }>;
```

Uploads through fal storage (initiate + PUT), even when `config.upload` is `"data-uri"`.
It reads `FAL_KEY` (or the configured variable) at call time. `opts.signal` cancels the upload.
A failed initiate or PUT throws the existing provider error; it never falls back to a data URI.

The same bytes and MIME type uploaded before in this process return the shared cached URL,
even from another path. Data-URI fallbacks are not cached. Cached URLs are returned as stored.
A new upload's file URL must start with `https://`, or the call throws the error above.

With a resolved `image` file (`{ path, mimeType, hash }`), pass the URL to asset registration:

```ts
const { url } = await app.fal.upload(image);
const record = await app.asset.register({ image, url }, { provider: "ark" });
```

## Usage

```yaml
items:
  - id: s01.key
    task: image
    provider: fal
    input: { prompt: "patisserie counter at night", model: "nano-banana-pro", aspect: "9:16", params: { resolution: "2K" } }
  - id: s01.kling
    task: video
    provider: fal
    input:
      model: kling-3-pro
      prompt: "slow push-in, she smiles"
      image: { $ref: s01.key }
      seconds: 5
      audio: true
  - id: s01.score
    task: music
    provider: fal
    input: { prompt: "tense synth pulse", model: "elevenlabs-music-v2.5", lengthMs: 60000 }
  - id: coin-pickup
    task: sfx
    provider: fal
    input: { prompt: "coin pickup, bright chime", model: elevenlabs-sfx-v2, durationMs: 600 }
  - id: btn-raw
    task: image
    provider: fal
    input: { prompt: "wooden game UI button, flat colour background", model: "nano-banana-pro", aspect: "1:1" }
  - id: "btn{nine=12,12,12,12}"
    task: sprite
    provider: fal
    input: { source: { $ref: btn-raw }, model: birefnet, size: { width: 128, height: 64 }, padding: 2 }
  - id: up
    task: upscale
    provider: fal
    input: { model: starlight-fast-2, video: { $ref: clean }, factor: 1.5, seconds: 62.4 }
```

```ts
app.video.estimate({ model: "minimax-h3", prompt: "push-in", seconds: 5 }, { provider: "fal" }); // { usd: 0.3 }
app.music.estimate({ prompt: "x", model: "stable-audio-2.5", lengthMs: 30_000 }, { provider: "fal" }); // { usd: 0.2 }
app.sfx.estimate({ prompt: "x", model: "elevenlabs-sfx-v2" }, { provider: "fal" }); // { usd: 0.044 }, the 22 s cap
app.upscale.estimate({ video: { $ref: "clean" }, model: "starlight-fast-2", factor: 1.5, seconds: 62.4 }, { provider: "fal" }); // { usd: 3.744 }
await app.promptGen.generate({ prompt: "Caption a sunset in five words." }, { provider: "fal" });
```
