/**
 * The shared admin image library cache
 * (`src/ui/client/admin/image-options.ts`): fetches `/admin/images/options`
 * on first use, caches across opens, clears on change events, and ignores
 * stale rejections after a newer load starts.
 */

import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { IMAGE_LIBRARY_CHANGED } from "#shared/images/picker.ts";
import {
  createImageLibrary,
  type ImageLibrary,
} from "#src/ui/client/admin/image-options.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { cleanup, installDom } from "#test-utils/markdown-editor-dom.ts";
import { json, twoImageList } from "#test-utils/markdown-image-dialog.ts";

afterEach(cleanup);

/** The names in each library answer, in order. */
const namesOf = (options: { name: string }[]): string[] =>
  options.map((option) => option.name);

/** A library over the two-image list, with an empty list queued behind it. */
const readLibraryOnce = async (): Promise<{
  fetchStub: ReturnType<typeof stubFetch>;
  library: ImageLibrary;
  names: string[];
}> => {
  const fetchStub = stubFetch(twoImageList(), json({ images: [] }));
  const library = createImageLibrary();
  return { fetchStub, library, names: namesOf(await library.load()) };
};

describe("the image library", () => {
  beforeEach(() => {
    installDom("");
  });

  it("reads the library once and keeps the answer", async () => {
    const { fetchStub, library, names } = await readLibraryOnce();
    using _fetch = fetchStub;

    expect(names).toEqual(["Alpha", "Zebra"]);
    expect(namesOf(await library.load())).toEqual(["Alpha", "Zebra"]);
    expect(fetchStub.calls.map((call) => call.args[0])).toEqual([
      "/admin/images/options",
    ]);
  });

  it("reads the library again after the page announces a change", async () => {
    const { fetchStub, library, names } = await readLibraryOnce();
    using _fetch = fetchStub;

    expect(names).toEqual(["Alpha", "Zebra"]);
    document.dispatchEvent(new Event(IMAGE_LIBRARY_CHANGED));
    expect(await library.load()).toEqual([]);
    expect(fetchStub.calls.length).toBe(2);
  });

  it("refuses an answer that reports a failure and retries on the next load", async () => {
    using fetchStub = stubFetch(
      new Response("down", { status: 500 }),
      twoImageList(),
    );
    const library = createImageLibrary();

    await expect(library.load()).rejects.toThrow("image options responded 500");
    expect(namesOf(await library.load())).toEqual(["Alpha", "Zebra"]);
    expect(fetchStub.calls.length).toBe(2);
  });

  it("refuses an answer without an images array", async () => {
    using _fetch = stubFetch(json({ ok: true }));

    await expect(createImageLibrary().load()).rejects.toThrow(v.ValiError);
  });

  it("drops every library cache when the page announces an upload", async () => {
    using fetchStub = stubFetch(() => twoImageList());
    const first = createImageLibrary();
    const second = createImageLibrary();

    expect(namesOf(await first.load())).toEqual(["Alpha", "Zebra"]);
    expect(namesOf(await second.load())).toEqual(["Alpha", "Zebra"]);
    document.dispatchEvent(new Event(IMAGE_LIBRARY_CHANGED));
    expect(namesOf(await first.load())).toEqual(["Alpha", "Zebra"]);
    expect(namesOf(await second.load())).toEqual(["Alpha", "Zebra"]);
    expect(fetchStub.calls.length).toBe(4);
  });

  it("keeps a newer load cached when an invalidated earlier load rejects", async () => {
    const firstReply = Promise.withResolvers<Response>();
    using fetchStub = stubFetch(
      () => firstReply.promise,
      () => twoImageList(),
    );
    const library = createImageLibrary();

    const staleLoad = library.load();
    document.dispatchEvent(new Event(IMAGE_LIBRARY_CHANGED));
    const fresh = await library.load();

    firstReply.reject(new Error("stale timeout"));
    await expect(staleLoad).rejects.toThrow("stale timeout");

    expect(namesOf(fresh)).toEqual(["Alpha", "Zebra"]);
    expect(namesOf(await library.load())).toEqual(["Alpha", "Zebra"]);
    expect(fetchStub.calls.length).toBe(2);
  });
});
