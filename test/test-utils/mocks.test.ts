import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import {
  installRecordingFetch,
  withBunnyStorageStub,
} from "#test-utils/mocks.ts";

describe("fetch mock fallthrough", () => {
  it("passes non-Bunny URLs through to the prior fetch", async () => {
    using _upstream = stubFetch(new Response("upstream"));
    await withBunnyStorageStub(
      () => new Response("bunny"),
      async () => {
        const res = await fetch("https://other.example/resource");
        expect(await res.text()).toBe("upstream");
      },
    );
  });

  it("installRecordingFetch records non-string bodies as null and falls through on null", async () => {
    using _upstream = stubFetch(new Response("fallback"));
    const recorded = installRecordingFetch((url) =>
      url.includes("intercept.example") ? new Response("caught") : null,
    );
    try {
      const passthrough = await fetch("https://other.example/path", {
        body: new Uint8Array([1, 2, 3]),
        method: "POST",
      });
      expect(await passthrough.text()).toBe("fallback");
      expect(recorded.calls).toEqual([
        { body: null, url: "https://other.example/path" },
      ]);
    } finally {
      recorded.restore();
    }
  });
});
