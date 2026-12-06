import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import {
  SUPPORT_MESSAGE_KEY,
  saveSiteSupportMessage,
  supportMessageApi,
  supportMessageTooLong,
} from "#shared/site-support-message.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { withMocks } from "#test-utils/mocks.ts";
import {
  bunnySite,
  expectErrorResult,
  expectReadWith,
  scriptWithVariables,
} from "./site-support-message/fixtures.ts";

describeWithEnv(
  "site support message",
  { env: { BUNNY_API_KEY: "test-bunny-key" } },
  () => {
    it("pins the stored limit's encoded-byte edge", () => {
      expect(supportMessageTooLong("a".repeat(2048))).toBe(false);
      expect(supportMessageTooLong("a".repeat(2049))).toBe(true);
    });

    it("too-long counts the encoded bytes, not the characters", () => {
      // 1025 two-byte characters hold 2050 bytes while looking half the limit.
      expect(supportMessageTooLong("é".repeat(1025))).toBe(true);
    });

    it("reads the set variable value", async () => {
      await expectReadWith(
        new Response(
          scriptWithVariables([
            { DefaultValue: "# Hi", Name: SUPPORT_MESSAGE_KEY },
          ]),
        ),
        { ok: true, value: "# Hi" },
      );
    });

    it("reads null when the script reports no variables at all", async () => {
      await expectReadWith(new Response('{"EdgeScriptVariables":null}'), {
        ok: true,
        value: null,
      });
    });

    it("reads null when no variable is set", async () => {
      await expectReadWith(new Response(scriptWithVariables([])), {
        ok: true,
        value: null,
      });
    });

    it("reads an empty string value as a value, not an unset message", async () => {
      await expectReadWith(
        new Response(
          scriptWithVariables([
            { DefaultValue: "", Name: SUPPORT_MESSAGE_KEY },
          ]),
        ),
        { ok: true, value: "" },
      );
    });

    it("reads the message when an unrelated entry carries no DefaultValue", async () => {
      await expectReadWith(
        new Response(
          scriptWithVariables([
            { Name: "OTHER_VAR" },
            { DefaultValue: "# Still readable", Name: SUPPORT_MESSAGE_KEY },
          ]),
        ),
        { ok: true, value: "# Still readable" },
      );
    });

    it("reads null when the support entry itself carries no DefaultValue", async () => {
      await expectReadWith(
        new Response(scriptWithVariables([{ Name: SUPPORT_MESSAGE_KEY }])),
        { ok: true, value: null },
      );
    });

    it("reports a failed Bunny read as an error result", async () => {
      await withMocks(
        () => stubFetch(new Response("nope", { status: 500 })),
        async () => {
          expectErrorResult(
            await supportMessageApi.readSupportMessage("bunny", "501"),
            "Read support message",
          );
        },
      );
    });

    it("labels a thrown read failure with the read step's name", async () => {
      await withMocks(
        () => stubFetch(new Error("network down")),
        async () => {
          expectErrorResult(
            await supportMessageApi.readSupportMessage("bunny", "501"),
            "Read support message: network down",
          );
        },
      );
    });

    it("puts the value to the script's variables endpoint", async () => {
      const seen: { body: string; method: string; url: string }[] = [];
      await withMocks(
        () =>
          stubFetch((url: string, init?: RequestInit) => {
            seen.push({
              body: String(init?.body),
              method: String(init?.method),
              url,
            });
            return new Response("{}", { status: 200 });
          }),
        async () => {
          expect(
            await supportMessageApi.setSupportMessage("bunny", "501", "# New"),
          ).toEqual({ ok: true, value: "# New" });
        },
      );
      expect(seen).toEqual([
        {
          body: JSON.stringify({
            DefaultValue: "# New",
            // The literal name, not the constant: the variable a site's
            // provider carries is the documented SUPPORT_PAGE_MARKDOWN.
            Name: "SUPPORT_PAGE_MARKDOWN",
          }),
          method: "PUT",
          url: "https://api.bunny.net/compute/script/501/variables",
        },
      ]);
    });

    it("reports a failed Bunny write as an error result", async () => {
      await withMocks(
        () => stubFetch(new Response("bad", { status: 400 })),
        async () => {
          expectErrorResult(
            await supportMessageApi.setSupportMessage("bunny", "501", "# New"),
            "Set support message",
          );
        },
      );
    });

    it("labels a thrown write failure with the write step's name", async () => {
      await withMocks(
        () => stubFetch(new Error("network down")),
        async () => {
          expectErrorResult(
            await supportMessageApi.setSupportMessage("bunny", "501", "# New"),
            "Set support message: network down",
          );
        },
      );
    });

    it("reports a malformed Bunny success without the variable list", async () => {
      await withMocks(
        () => stubFetch(new Response('{"DefaultHostname":"x.b-cdn.net"}')),
        async () => {
          expectErrorResult(
            await supportMessageApi.readSupportMessage("bunny", "501"),
            "Read support message",
          );
        },
      );
    });

    it("saves a reachable site's message through its provider", async () => {
      const seen: { hostingId: string; provider: string; value: string }[] = [];
      using _set = stub(
        supportMessageApi,
        "setSupportMessage",
        (provider: string, hostingId: string, value: string) => {
          seen.push({ hostingId, provider, value });
          return Promise.resolve({ ok: true as const, value });
        },
      );
      expect(await saveSiteSupportMessage(bunnySite(), "# Hello")).toEqual({
        ok: true,
        value: "# Hello",
      });
      expect(seen).toEqual([
        { hostingId: "501", provider: "bunny", value: "# Hello" },
      ]);
    });
  },
);

describe("site support message save gate", () => {
  it("refuses to save without the site's provider key", async () => {
    expectErrorResult(
      await saveSiteSupportMessage(bunnySite({ hostingId: "" }), "# No way"),
      "This site has no hosting ID, so its support message can't be set.",
    );
  });
});

describeWithEnv(
  "site support message without the provider keys",
  {
    env: {
      BUNNY_API_KEY: undefined,
      DENO_DEPLOY_TOKEN: undefined,
    },
  },
  () => {
    it("refuses to set a Bunny site's message without its key", async () => {
      expectErrorResult(
        await supportMessageApi.setSupportMessage("bunny", "501", "# New"),
        "Set support message",
      );
    });
  },
);
