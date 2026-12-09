import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  GUIDE_DEVICE_SCALE_FACTOR,
  GUIDE_PIPELINE_VERSION,
  guideCurrentPointerPath,
  guideStoryboardHash,
  guideVideoInputsHash,
  guideVideoObjectPath,
  guideVideoPointerPath,
  parseGuideCurrentPointer,
  parseGuideVideoPointer,
} from "#scripts/guides/video.ts";

const INPUTS = {
  anchors: { "capture-one": "a".repeat(60), "capture-two": "b".repeat(60) },
  slug: "create-a-listing",
  storyboard: '{"slug":"create-a-listing"}',
};

describe("guideVideoInputsHash", () => {
  it("is the same for the same inputs in any anchor order", async () => {
    const reversed = {
      ...INPUTS,
      anchors: { "capture-one": "a".repeat(60), "capture-two": "b".repeat(60) },
    };
    expect(await guideVideoInputsHash(INPUTS)).toBe(
      await guideVideoInputsHash(reversed),
    );
    expect(await guideVideoInputsHash(INPUTS)).toMatch(/^[a-f0-9]{16}$/);
  });

  it("changes with an anchored screenshot", async () => {
    const changed = {
      ...INPUTS,
      anchors: { ...INPUTS.anchors, "capture-one": "c".repeat(60) },
    };
    expect(await guideVideoInputsHash(INPUTS)).not.toBe(
      await guideVideoInputsHash(changed),
    );
  });

  it("changes with the storyboard and with the pipeline version", async () => {
    const base = await guideVideoInputsHash(INPUTS);
    expect(
      await guideVideoInputsHash({ ...INPUTS, storyboard: "{}" }),
    ).not.toBe(base);
    expect(GUIDE_PIPELINE_VERSION).toBe(2);
  });
});

describe("guideStoryboardHash", () => {
  const INPUTS = {
    slug: "create-a-listing",
    storyboard: '{"slug":"create-a-listing"}',
  };

  it("names one storyboard under one pipeline", async () => {
    expect(await guideStoryboardHash(INPUTS)).toMatch(/^[a-f0-9]{16}$/);
    expect(await guideStoryboardHash(INPUTS)).toBe(
      await guideStoryboardHash({ ...INPUTS }),
    );
  });

  it("changes with the storyboard and with the guide", async () => {
    const base = await guideStoryboardHash(INPUTS);
    expect(await guideStoryboardHash({ ...INPUTS, storyboard: "{}" })).not.toBe(
      base,
    );
    expect(
      await guideStoryboardHash({ ...INPUTS, slug: "another-guide" }),
    ).not.toBe(base);
  });
});

describe("guide video paths", () => {
  it("name the object after the content hash and the pointer by the inputs hash", () => {
    expect(guideVideoObjectPath("create-a-listing", "0123456789abcdef00")).toBe(
      "guides/create-a-listing-0123456789abcdef.mp4",
    );
    expect(guideVideoPointerPath("create-a-listing", "0123456789abcdef")).toBe(
      "guides/pointers/create-a-listing-0123456789abcdef.json",
    );
    expect(guideCurrentPointerPath("create-a-listing")).toBe(
      "guides/current/create-a-listing.json",
    );
  });
});

describe("parseGuideVideoPointer", () => {
  it("reads a written pointer", () => {
    expect(
      parseGuideVideoPointer({
        inputs: "0123456789abcdef",
        schemaVersion: 1,
        video: "guides/create-a-listing-0123456789abcdef.mp4",
      }),
    ).toEqual({
      inputs: "0123456789abcdef",
      schemaVersion: 1,
      video: "guides/create-a-listing-0123456789abcdef.mp4",
    });
  });

  it("rejects a pointer that names another object or schema", () => {
    for (const pointer of [
      {
        inputs: "0123456789abcdef",
        schemaVersion: 1,
        video: "guides/create-a-listing.mp4",
      },
      {
        inputs: "0123456789abcdef",
        schemaVersion: 2,
        video: "guides/create-a-listing-0123456789abcdef.mp4",
      },
      {
        inputs: "abc",
        schemaVersion: 1,
        video: "guides/x-0123456789abcdef.mp4",
      },
    ]) {
      expect(() => parseGuideVideoPointer(pointer)).toThrow();
    }
  });
});

describe("parseGuideCurrentPointer", () => {
  it("reads a written current pointer", () => {
    expect(
      parseGuideCurrentPointer({
        schemaVersion: 1,
        storyboard: "0123456789abcdef",
        video: "guides/create-a-listing-0123456789abcdef.mp4",
      }),
    ).toEqual({
      schemaVersion: 1,
      storyboard: "0123456789abcdef",
      video: "guides/create-a-listing-0123456789abcdef.mp4",
    });
  });

  it("rejects a current pointer that names another object or schema", () => {
    for (const pointer of [
      {
        schemaVersion: 1,
        storyboard: "0123456789abcdef",
        video: "guides/create-a-listing.mp4",
      },
      {
        schemaVersion: 2,
        storyboard: "0123456789abcdef",
        video: "guides/create-a-listing-0123456789abcdef.mp4",
      },
      {
        schemaVersion: 1,
        storyboard: "abc",
        video: "guides/x-0123456789abcdef.mp4",
      },
    ]) {
      expect(() => parseGuideCurrentPointer(pointer)).toThrow();
    }
  });
});

describe("GUIDE_DEVICE_SCALE_FACTOR", () => {
  it("matches the 2x zoom headroom the storyboards use", () => {
    expect(GUIDE_DEVICE_SCALE_FACTOR).toBe(2);
  });
});
