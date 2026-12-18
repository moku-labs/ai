# watch

> Standard tier. Owner of the "watch" task contract: a model watches videos with their sound and answers, plus the facade `app.watch.*`.

## Purpose

The model decides what to look at. It asks for a stretch of a video, frames and sound, gets it, and
asks again until it answers. `watch` runs that conversation and leaves two things to the caller:

- **The media.** `opts.read` gives the frames and the sound of a stretch. The package runs no ffmpeg
  and opens no video file.
- **The journal.** `opts.step` runs each model call. It sees the cost of a call as soon as it is paid,
  so a watch that breaks half way still shows what was spent.

The result counts what the model got, and names what it did not.

## Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `defaultProvider` | `string` | `"openai"` | Provider used when the caller names none. |

## API

```ts
generate(request: WatchRequest, opts: WatchOptions & { provider?: string }): Promise<WatchResult>;
estimate(request: { model: string; maxCostUsd: number }, opts?: { provider?: string }): { usd: number };
providers(): string[];
```

```ts
const result = await app.watch.generate(
  {
    model: "gpt-6.3-astra",
    prompt: "Watch take. Is the lip sync right?",
    videos: [{ id: "take", durationSec: 4.5, width: 720, height: 1280, fps: 24, hasAudio: true }],
    maxCostUsd: 1
  },
  {
    read: async ({ video, fromSec, toSec, frames, audio }, signal) => ({
      ...(frames && { frames: await cutFrames(video, fromSec, toSec, frames, signal) }),
      ...(audio && { audio: await cutWav(video, fromSec, toSec, signal) })
    }),
    step: async (key, work) => {
      const turn = await work();
      bookCost(key, turn.costUsd);
      return turn;
    }
  }
);
// result.text, result.costUsd, result.reads, result.notWatched
```

### Request

| Field | Type | Description |
|-------|------|-------------|
| `model` | `string` | Provider model id. |
| `prompt` | `string` | What to watch for. Name the video ids in it. |
| `videos` | `WatchVideo[]` | At least one: `id`, `durationSec`, `fromSec?`, `width`, `height`, `fps`, `hasAudio`. |
| `pictures` | `{ path, mimeType, label? }[]` | Pictures sent before the videos, each after its label. |
| `maxCostUsd` | `number` | Once the calls cost this much, the model gets no more media and must answer. |
| `maxTurns` | `number` | Most model calls. The last one must answer. Default 30. |
| `params` | `object` | Provider params. |

`maxCostUsd` is not a hard stop. The call that reaches it is already paid, and one more call follows
for the answer. `estimate` returns the limit itself.

### The reader

`read({ video, fromSec, toSec, frames?, audio }, signal)` returns `{ frames?, audio? }`.

- `frames` is there only when the model wants frames. It may hold `fps`, `crop` and `size`. Cut the
  crop before the resize.
- Return the rate the frames were really taken at. Frame `i` is sent as second `fromSec + i / fps`.
- `audio` is a WAV file that starts at `fromSec`. It is never asked of a file with `hasAudio: false`.
- When the reader throws, the model is told that the read failed and goes on. The error text is not
  sent and not logged: log it in the reader. An abort ends the watch.

### The step

`step(key, work)` runs one model call. Keys are `model:1`, `model:2` and so on. Without `step` the call
just runs. A journal returns a saved turn instead of calling `work`: the turn is plain JSON, its cost
counts, and the reads are cut again. Without its own signal to `work`, the call takes the caller's; with both, either cancels it. A refused answer reaches `step` with its cost before the refusal
is thrown.

### Result

| Field | Description |
|-------|-------------|
| `text` | The answer. |
| `finishReason` | `"stop"`, `"length"` for an answer cut by the output limit, or `"other"`. |
| `costUsd`, `usage`, `turns` | Sums over all model calls, replayed ones included. |
| `reads` | What the model got: `video`, `fromSec`, `toSec`, `frames`, `fps`, `cropped`, `audioSec`. |
| `notWatched` | Per video: the stretches of picture and of sound it did not get. `[]` when all was watched. |

A picture counts as watched when it was read whole, not cropped, at 4 frames a second or more. Holes
of 0.25 s and less are let go. When the reader gives less than was asked for, the rest counts as not
watched. `notWatched` is counted from `reads`, never taken from the answer.

## Build files

There is no build item for this task: a build file cannot give a reader. An item with `task: watch`
is refused at $0.

## Lane

One watch holds one place in the lane `watch/<provider>/default` from the first call to the answer.

## Errors

`[ai] No watch provider named "<name>" is registered.` followed by the list. Every other error comes
from the provider, see [openai](../openai/README.md#watch).

## Providers

A provider registers a `WatchHandler`: `estimate`, and `execute`, which returns the result without
`notWatched`.
