import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { resolveGuideVideos } from "#scripts/guides/resolve-videos.ts";
import { parseGuideStoryboard } from "#scripts/guides/storyboard.ts";
import {
  GUIDE_SLUGS,
  guideStoryboard,
} from "#scripts/guides/storyboards/index.ts";
import {
  guideCurrentPointerPath,
  guideStoryboardHash,
} from "#scripts/guides/video.ts";
import { CONFIG } from "#test/scripts/static-cdn-fixtures.ts";

const SLUG = "create-a-listing";
const LOCATION = { cdnUrl: CONFIG.cdnUrl };
const VIDEO = "guides/create-a-listing-0123456789abcdef.mp4";
const MP4 = "video/mp4";

const storyboardHashFor = async (slug = SLUG): Promise<string> =>
  guideStoryboardHash({
    slug,
    storyboard: JSON.stringify(parseGuideStoryboard(guideStoryboard(slug))),
  });

interface StoredObject {
  body: string;
  contentType?: string;
}

const pointerFor = async (overrides: Partial<StoredObject> = {}) => {
  const video = "guides/create-a-listing-0123456789abcdef.mp4";
  return {
    body: JSON.stringify({
      schemaVersion: 1,
      storyboard: await storyboardHashFor(),
      video,
    }),
    contentType: "application/json; charset=utf-8",
    ...overrides,
  };
};

/** A fake Bunny zone: the pull zone serves the map's objects and answers a
 * HEAD from the same content. */
const fakeCdn =
  (objects: Readonly<Record<string, StoredObject>>): typeof fetch =>
  (input, init) => {
    const url = new URL(String(input));
    const object = objects[url.pathname.replace("/static/", "")];
    if (object === undefined) {
      return Promise.resolve(new Response("missing", { status: 404 }));
    }
    if (init?.method === "HEAD") {
      return Promise.resolve(
        new Response(null, {
          ...(object.contentType === undefined
            ? {}
            : { headers: { "content-type": object.contentType } }),
          status: 200,
        }),
      );
    }
    return Promise.resolve(
      new Response(object.body, {
        ...(object.contentType === undefined
          ? {}
          : { headers: { "content-type": object.contentType } }),
        status: 200,
      }),
    );
  };

const resolveWith = (
  objects: Readonly<Record<string, StoredObject>>,
  slug: string | undefined = SLUG,
) =>
  resolveGuideVideos({
    fetcher: fakeCdn(objects),
    location: LOCATION,
    slug,
  });

/** Resolve every guide, which is how a deploy reads the whole map. */
const resolveAll = (objects: Readonly<Record<string, StoredObject>>) =>
  resolveGuideVideos({ fetcher: fakeCdn(objects), location: LOCATION });

describe("resolveGuideVideos", () => {
  it("uses the current video when its storyboard still matches", async () => {
    const resolved = await resolveWith({
      [guideCurrentPointerPath(SLUG)]: await pointerFor(),
      [VIDEO]: { body: "", contentType: MP4 },
    });

    expect(resolved).toEqual({
      missing: [],
      videos: { [SLUG]: { video: `${CONFIG.cdnUrl}/${VIDEO}` } },
    });
  });

  it("resolves only the named guide", async () => {
    const resolved = await resolveWith(
      {
        [guideCurrentPointerPath(SLUG)]: await pointerFor(),
        [VIDEO]: { body: "", contentType: MP4 },
      },
      SLUG,
    );

    expect(resolved.missing).toEqual([]);
    expect(Object.keys(resolved.videos)).toEqual([SLUG]);
  });

  it("reports a guide with no current pointer", async () => {
    const resolved = await resolveAll({});

    expect(resolved).toEqual({ missing: GUIDE_SLUGS, videos: {} });
  });

  it("reports a guide whose storyboard changed", async () => {
    const resolved = await resolveWith({
      [guideCurrentPointerPath(SLUG)]: await pointerFor({
        body: JSON.stringify({
          schemaVersion: 1,
          storyboard: "0".repeat(16),
          video: VIDEO,
        }),
      }),
      [VIDEO]: { body: "", contentType: MP4 },
    });

    expect(resolved.missing).toEqual([SLUG]);
    expect(resolved.videos).toEqual({});
  });

  it("reports a guide whose video is gone", async () => {
    const resolved = await resolveWith({
      [guideCurrentPointerPath(SLUG)]: await pointerFor(),
    });

    expect(resolved.missing).toEqual([SLUG]);
  });

  it("reports a guide whose video has another content type", async () => {
    const resolved = await resolveWith({
      [guideCurrentPointerPath(SLUG)]: await pointerFor(),
      [VIDEO]: { body: "<html>", contentType: "text/html" },
    });

    expect(resolved.missing).toEqual([SLUG]);
  });

  it("reports a guide whose video has no content type", async () => {
    const resolved = await resolveWith({
      [guideCurrentPointerPath(SLUG)]: await pointerFor(),
      [VIDEO]: { body: "" },
    });

    expect(resolved.missing).toEqual([SLUG]);
  });

  it("reports a guide whose current pointer is unreadable", async () => {
    const resolved = await resolveWith({
      [guideCurrentPointerPath(SLUG)]: {
        body: "not a pointer",
        contentType: "application/json",
      },
      [VIDEO]: { body: "", contentType: MP4 },
    });

    expect(resolved.missing).toEqual([SLUG]);
  });
});
