import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getFlashFormId } from "#shared/flash/context.ts";
import {
  appendIframeParam,
  detectIframeMode,
  getIframeMode,
  getLocale,
  getPageImageUrls,
  getRequestBaseUrl,
  getRequestClientIp,
  getRequestId,
  getRequestTrace,
  type RequestSlot,
  requestSlot,
  updateRequestSlot,
  withRequestSlot,
  writeRequestField,
} from "#shared/request/context.ts";
import { withCountedRandomWords } from "#test-utils/random.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describe("request-context", () => {
  it("carries the locale the pipeline parsed", async () => {
    expect(await withRequestContext(() => getLocale(), { locale: "de" })).toBe(
      "de",
    );
  });

  it("defaults the locale to en outside a request", () => {
    expect(getLocale()).toBe("en");
  });

  it("keeps an empty-string locale rather than defaulting to en", async () => {
    // getLocale coalesces only a *missing* store (undefined) to "en" using
    // `??`; an explicitly-set empty string is a real (if odd) value and must
    // survive. This pins `??` so it can't weaken to `||`, which would also
    // swallow "".
    expect(await withRequestContext(() => getLocale(), { locale: "" })).toBe(
      "",
    );
  });

  it("carries the client IP the boundary resolved", async () => {
    expect(
      await withRequestContext(() => getRequestClientIp(), {
        clientIp: "198.51.100.9",
      }),
    ).toBe("198.51.100.9");
  });

  it("falls back to direct outside any request scope", () => {
    expect(getRequestClientIp()).toBe("direct");
  });

  it("carries the request origin including a custom port", async () => {
    expect(
      await withRequestContext(() => getRequestBaseUrl(), {
        baseUrl: "https://tickets.example:8443",
      }),
    ).toBe("https://tickets.example:8443");
  });

  it("reads an empty origin outside any request scope", () => {
    expect(getRequestBaseUrl()).toBe("");
  });

  it("mints a 4-character hex request id inside the context", async () => {
    expect(await withRequestContext(() => getRequestId())).toMatch(
      /^[0-9a-f]{4}$/,
    );
  });

  it("mints different ids for concurrent requests", async () => {
    await withCountedRandomWords(async () => {
      const [a, b] = await Promise.all([
        withRequestContext(async () => {
          await new Promise((r) => setTimeout(r, 5));
          return getRequestId();
        }),
        withRequestContext(async () => {
          await new Promise((r) => setTimeout(r, 5));
          return getRequestId();
        }),
      ]);
      expect(a).toBe("0001");
      expect(b).toBe("0002");
    });
  });

  it("reads an empty id outside a request", () => {
    expect(getRequestId()).toBe("");
  });

  it("carries the redacted trace of the request", async () => {
    const trace = await withRequestContext(() => getRequestTrace());
    expect(trace).toEqual({
      host: "example.com",
      method: "GET",
      route: "/test",
    });
  });

  it("reads no trace outside a request", () => {
    expect(getRequestTrace()).toBe(null);
  });

  describe("iframe mode", () => {
    it("detects iframe=true", async () => {
      expect(
        await withRequestContext(() => {
          detectIframeMode(new URL("https://example.com/t?iframe=true"));
          return getIframeMode();
        }),
      ).toBe(true);
    });

    it("detects an absent or non-true param as non-iframe", async () => {
      expect(
        await withRequestContext(() => {
          detectIframeMode(new URL("https://example.com/t?iframe=false"));
          return getIframeMode();
        }),
      ).toBe(false);
    });

    it("presets iframe mode from the request url", async () => {
      expect(
        await withRequestContext(() => getIframeMode(), { iframe: true }),
      ).toBe(true);
    });

    it("reads non-iframe mode outside a request", () => {
      expect(getIframeMode()).toBe(false);
    });

    it("a detect call outside a request cannot set the ambient mode", () => {
      detectIframeMode(new URL("https://example.com/?iframe=true"));
      expect(getIframeMode()).toBe(false);
    });

    it("appends the param when in iframe mode", async () => {
      expect(
        await withRequestContext(
          () => appendIframeParam("/ticket/test?tokens=abc#form"),
          { iframe: true },
        ),
      ).toBe("/ticket/test?tokens=abc&iframe=true#form");
    });

    it("leaves the url unchanged when not in iframe mode", () => {
      expect(appendIframeParam("/ticket/test?tokens=abc")).toBe(
        "/ticket/test?tokens=abc",
      );
    });

    it("keeps whole external urls unchanged in iframe mode", async () => {
      expect(
        await withRequestContext(
          () => appendIframeParam("https://example.com/thanks?a=1"),
          { iframe: true },
        ),
      ).toBe("https://example.com/thanks?a=1");
    });

    it("rejects an invalid or control-character redirect url before appending", async () => {
      for (const bad of [
        "http://[::1",
        "//evil.com/path",
        "https://example.com/\r\nX-Test: 1",
      ]) {
        await expect(
          withRequestContext(() => appendIframeParam(bad), {
            iframe: true,
          }),
        ).rejects.toThrow(TypeError);
      }
    });

    it("concurrent requests do not leak iframe mode", async () => {
      const [embedded, normal] = await Promise.all([
        withRequestContext(
          async () => {
            detectIframeMode(new URL("https://example.com/?iframe=true"));
            await new Promise((r) => setTimeout(r, 20));
            return getIframeMode();
          },
          { iframe: true },
        ),
        withRequestContext(async () => {
          detectIframeMode(new URL("https://example.com/"));
          await new Promise((r) => setTimeout(r, 20));
          return getIframeMode();
        }),
      ]);
      expect(embedded).toBe(true);
      expect(normal).toBe(false);
    });
  });

  describe("flash formId", () => {
    it("seeds a valid form query parameter", async () => {
      expect(
        await withRequestContext(() => getFlashFormId(), {
          formId: "valid-id_1",
        }),
      ).toBe("valid-id_1");
    });

    it("ignores invalid or oversized form query parameters", async () => {
      const results = await Promise.all(
        ["bad;id", "bad id", "a/b", "x".repeat(65)].map((formId) =>
          withRequestContext(() => getFlashFormId(), { formId }),
        ),
      );
      expect(results).toEqual([undefined, undefined, undefined, undefined]);
    });
  });

  describe("request slots", () => {
    // The slot keeps its value in the test closure, so the counting fresh()
    // proves the generic helper allocates once and never re-initialises a
    // slot that already holds a value.
    it("a slot holds one allocation across reads", async () => {
      await withRequestContext(() => {
        let draws = 0;
        let stored: { marker: string } | undefined;
        const slot: RequestSlot<{ marker: string }> = {
          fresh: () => {
            draws += 1;
            return { marker: `draw-${draws}` };
          },
          read: () => stored,
          write: (_store, value) => {
            stored = value;
          },
        };
        const first = requestSlot(slot);
        expect(first?.marker).toBe("draw-1");
        expect(requestSlot(slot)).toBe(first);
        expect(draws).toBe(1);
      });
    });

    it("withRequestSlot applies the allocated state", async () => {
      await withRequestContext(() => {
        let stored: { marker: string } | undefined;
        const slot: RequestSlot<{ marker: string }> = {
          fresh: () => ({ marker: "draw-1" }),
          read: () => stored,
          write: (_store, value) => {
            stored = value;
          },
        };
        let seen: { marker: string } | undefined;
        withRequestSlot(slot, (state) => {
          seen = state;
        });
        expect(seen?.marker).toBe("draw-1");
      });
    });

    it("withRequestSlot skips a slot outside a request", () => {
      let ran = false;
      const slot: RequestSlot<{ marker: string }> = {
        fresh: () => ({ marker: "" }),
        read: () => undefined,
        write: () => {},
      };
      withRequestSlot(slot, () => {
        ran = true;
      });
      expect(ran).toBe(false);
    });

    it("updateRequestSlot updates inside a request and returns false outside", async () => {
      let stored: number | undefined;
      const slot: RequestSlot<number> = {
        fresh: () => 1,
        read: () => stored,
        write: (_store, value) => {
          stored = value;
        },
      };
      expect(updateRequestSlot(slot, (n) => n + 1)).toBe(false);
      await withRequestContext(() => {
        expect(updateRequestSlot(slot, (n) => n + 2)).toBe(true);
        expect(stored).toBe(3);
        expect(updateRequestSlot(slot, (n) => n + 4)).toBe(true);
        expect(stored).toBe(7);
        const images = new Map([[1, "/img/1"]]);
        writeRequestField("pageImageUrls", images);
        expect(getPageImageUrls()).toBe(images);
      });
      expect(getPageImageUrls().size).toBe(0);
    });
  });
});
