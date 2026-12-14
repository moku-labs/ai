import { describe, expect, it } from "vitest";
import type { ImageFile, ImageRequest } from "../../../image/contract";
import { TerminalProviderError } from "../../errors";
import { buildImageRequest } from "../../image/request";

const face: ImageFile = { path: "/work/face.png", mimeType: "image/png", hash: "sha256:01" };
const plate: ImageFile = { path: "/work/plate.png", mimeType: "image/png", hash: "sha256:02" };
const markup: ImageFile = { path: "/work/fix.png", mimeType: "image/png", hash: "sha256:03" };

/**
 * Runs `action`, expects a 400 `TerminalProviderError` and returns it.
 *
 * @param action - The call that must refuse.
 * @returns The refusal.
 */
function refusalOf(action: () => unknown): TerminalProviderError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(TerminalProviderError);
    expect((error as TerminalProviderError).status).toBe(400);
    return error as TerminalProviderError;
  }
  throw new Error("expected a refusal, nothing was thrown");
}

/**
 * Builds the plan's fields of a prompt with `params`.
 *
 * @param params - Pass-through params of the request.
 * @returns The fields the SDK body is made of.
 */
function fieldsOf(params: Record<string, unknown>) {
  return buildImageRequest({ prompt: "p", params }).fields;
}

describe("openai unit: image request mapping", () => {
  describe("model", () => {
    it.each([
      [undefined],
      ["gpt-image-2.6"],
      ["gpt-image-2.6-sunburst"]
    ])("sends gpt-image-2.6-sunburst for the model %s", model => {
      const request: ImageRequest = { prompt: "p", ...(model === undefined ? {} : { model }) };

      expect(buildImageRequest(request).fields.model).toBe("gpt-image-2.6-sunburst");
    });

    it("refuses a model it does not support, naming the supported one", () => {
      const refusal = refusalOf(() => buildImageRequest({ prompt: "p", model: "nano-banana-pro" }));

      expect(refusal.message).toBe(
        '[ai] openai image model "nano-banana-pro" is not supported.\n  Use one of: gpt-image-2.6.'
      );
    });
  });

  describe("aspect and resolution", () => {
    it("defaults to 9:16 when the aspect is absent", () => {
      expect(buildImageRequest({ prompt: "p" }).fields.size).toBe("1088x1920");
    });

    it("refuses an aspect outside the table", () => {
      const refusal = refusalOf(() => buildImageRequest({ prompt: "p", aspect: "21:9" }));

      expect(refusal.message).toBe(
        '[ai] openai image does not support aspect "21:9".\n  Use one of: 9:16, 16:9, 1:1, 3:4, 4:3.'
      );
    });

    it.each([["1080"], [1080], [undefined]])("accepts resolution %s", resolution => {
      const params = resolution === undefined ? {} : { resolution };

      expect(fieldsOf(params).size).toBe("1088x1920");
    });

    it.each([
      ["9:16", "1152x2048"],
      ["16:9", "2048x1152"],
      ["1:1", "2048x2048"],
      ["3:4", "1536x2048"],
      ["4:3", "2048x1536"]
    ])("sends the 2K size of %s as fal's gpt-image-2.6 row does", (aspect, size) => {
      const request: ImageRequest = { prompt: "p", aspect, params: { resolution: "2K" } };

      expect(buildImageRequest(request).fields.size).toBe(size);
    });

    it.each([
      ["1K"],
      ["4K"]
    ])("sends the 1080 size for %s, as fal ignores it for GPT Image", resolution => {
      expect(fieldsOf({ resolution }).size).toBe("1088x1920");
    });

    it("refuses a resolution outside fal's gpt-image-2.6 set", () => {
      const refusal = refusalOf(() => fieldsOf({ resolution: "8K" }));

      expect(refusal.message).toBe(
        '[ai] openai image does not support resolution "8K".\n  Use one of: 1080, 2K, 1K, 4K, or leave it out.'
      );
    });

    it("refuses an aspect outside the 2K table", () => {
      const refusal = refusalOf(() =>
        buildImageRequest({ prompt: "p", aspect: "21:9", params: { resolution: "2K" } })
      );

      expect(refusal.message).toBe(
        '[ai] openai image does not support aspect "21:9".\n  Use one of: 9:16, 16:9, 1:1, 3:4, 4:3.'
      );
    });
  });

  describe("params", () => {
    it("sends quality medium when absent, and the given quality otherwise", () => {
      expect(fieldsOf({}).quality).toBe("medium");
      expect(fieldsOf({ quality: "high" }).quality).toBe("high");
    });

    it.each([["xhigh"], ["max"]])("sends quality %s, as fal's GPT_QUALITIES has it", quality => {
      expect(fieldsOf({ quality }).quality).toBe(quality);
    });

    it("refuses an unknown quality", () => {
      expect(refusalOf(() => fieldsOf({ quality: "ultra" })).message).toBe(
        '[ai] openai image does not support quality "ultra".\n  Use one of: low, medium, high, xhigh, max, auto.'
      );
    });

    it("sends output_format when set and leaves the key out when absent", () => {
      expect(fieldsOf({ output_format: "jpeg" }).output_format).toBe("jpeg");
      expect(Object.hasOwn(fieldsOf({}), "output_format")).toBe(false);
    });

    it("refuses an output_format outside png, jpeg and webp", () => {
      expect(refusalOf(() => fieldsOf({ output_format: "gif" })).message).toBe(
        '[ai] openai image does not support output_format "gif".\n  Use one of: png, jpeg, webp.'
      );
    });

    it("sends complexity when set and refuses an unknown value", () => {
      expect(fieldsOf({ complexity: "high" }).complexity).toBe("high");
      expect(refusalOf(() => fieldsOf({ complexity: "max" })).message).toBe(
        '[ai] openai image does not support complexity "max".\n  Use one of: low, medium, high.'
      );
    });

    it("sends background, moderation and input_fidelity when set, each refusing a bad value", () => {
      const sent = buildImageRequest({
        prompt: "p",
        refs: [face],
        params: { background: "opaque", moderation: "low", input_fidelity: "high" }
      }).fields;

      expect(sent).toMatchObject({
        background: "opaque",
        moderation: "low",
        input_fidelity: "high"
      });
      expect(refusalOf(() => fieldsOf({ background: "clear" })).message).toBe(
        '[ai] openai image does not support background "clear".\n  Use one of: transparent, opaque, auto.'
      );
      expect(refusalOf(() => fieldsOf({ moderation: "off" })).message).toBe(
        '[ai] openai image does not support moderation "off".\n  Use one of: low, auto.'
      );
      expect(refusalOf(() => fieldsOf({ input_fidelity: "max" })).message).toBe(
        '[ai] openai image does not support input_fidelity "max".\n  Use one of: high, low.'
      );
    });

    it("does not send input_fidelity without refs, a generation has no image to match", () => {
      expect(Object.hasOwn(fieldsOf({ input_fidelity: "high" }), "input_fidelity")).toBe(false);
    });

    it("never sends params it does not map, and always asks for one image", () => {
      const fields = fieldsOf({ seed: 7, num_images: 4 });

      expect(fields.n).toBe(1);
      expect(fields).not.toHaveProperty("seed");
      expect(fields).not.toHaveProperty("num_images");
    });

    it("appends the negative prompt as an Avoid line", () => {
      const fields = buildImageRequest({ prompt: "a bar", negative: "blur" }).fields;

      expect(fields.prompt).toBe("a bar\n\nAvoid: blur");
    });
  });

  describe("refs and endpoint", () => {
    it("plans an edit with the refs in order when there are refs", () => {
      const plan = buildImageRequest({ prompt: "p", refs: [face, plate] });

      expect(plan.endpoint).toBe("edits");
      expect(plan.refs).toEqual([face, plate]);
    });

    it("plans a generation with no refs when there are none", () => {
      const plan = buildImageRequest({ prompt: "p" });

      expect(plan.endpoint).toBe("generations");
      expect(plan.refs).toEqual([]);
    });

    it("carries the markup on an edit", () => {
      expect(buildImageRequest({ prompt: "p", refs: [face], markup }).markup).toBe(markup);
    });

    it("takes 16 refs and refuses 17 before any file is read", () => {
      expect(
        buildImageRequest({ prompt: "p", refs: Array.from({ length: 16 }, () => face) })
      ).toBeDefined();

      const refusal = refusalOf(() =>
        buildImageRequest({ prompt: "p", refs: Array.from({ length: 17 }, () => face) })
      );
      expect(refusal.message).toBe(
        "[ai] openai image takes at most 16 refs, got 17.\n  Remove refs until 16 are left."
      );
    });
  });

  describe("markup and mask refusals", () => {
    it("refuses markup and mask together (refusal 1)", () => {
      const refusal = refusalOf(() =>
        buildImageRequest({ prompt: "p", refs: [face], markup, mask: markup })
      );

      expect(refusal.message).toBe(
        "[ai] openai image takes input.markup or input.mask, not both.\n  Remove one of them."
      );
    });

    it.each([["markup"], ["mask"]] as const)("refuses %s without refs (refusal 2)", kind => {
      const refusal = refusalOf(() => buildImageRequest({ prompt: "p", [kind]: markup }));

      expect(refusal.message).toBe(
        `[ai] openai image input.${kind} edits input.refs[0], but there are no refs.\n  Add the image to edit as the first ref.`
      );
    });

    it("refuses a mask with refs, OpenAI reads masks by transparency (refusal 3)", () => {
      const refusal = refusalOf(() =>
        buildImageRequest({ prompt: "p", refs: [face], mask: markup })
      );

      expect(refusal.message).toBe(
        '[ai] openai image does not take input.mask.\n  Use input.markup, or provider "fal" with model "gpt-image-2.6" for a mask.'
      );
    });
  });
});
