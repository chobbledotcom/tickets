import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { putsThingsBack } from "#test/specs/support/memory.ts";
import {
  answersHosts,
  answersTheEmailProviderWith,
  callsTo,
  ensureOutgoingWatch,
} from "#test/specs/support/outgoing.ts";
import { worldWith } from "#test/specs/support/world.ts";

const withFallbackFetch = async (
  run: (world: ReturnType<typeof worldWith>) => Promise<void>,
): Promise<void> => {
  using _fallback = stub(globalThis, "fetch", () =>
    Promise.resolve(new Response("fallback")),
  );
  const cleanup = putsThingsBack();
  await run(worldWith({ cleanup }));
  await cleanup.runAll();
};

const postJson = (url: string, body: Record<string, unknown>) =>
  fetch(url, { body: JSON.stringify(body), method: "POST" });

describe("outgoing fetch watch", () => {
  it("answers matched hosts and lets unmatched hosts fall through", async () => {
    await withFallbackFetch(async (world) => {
      answersHosts({
        "api.botpoison.com": { body: '{"ok":true}' },
        "api.resend.com": { status: 202 },
      })(world);

      const bot = await postJson("https://api.botpoison.com/verify", {
        solution: "x",
      });
      const mail = await postJson("https://api.resend.com/emails", {
        to: ["a@example.com"],
      });
      const other = await fetch("https://example.test/other");

      expect(bot.status).toBe(200);
      expect(await bot.text()).toBe('{"ok":true}');
      expect(mail.status).toBe(202);
      expect(await other.text()).toBe("fallback");
      expect(callsTo(world, "api.resend.com")).toHaveLength(1);
      expect(callsTo(world, "api.botpoison.com")).toHaveLength(1);
    });
  });

  it("installs a default email watch only once via ensureOutgoingWatch", async () => {
    await withFallbackFetch(async (world) => {
      ensureOutgoingWatch(world, answersTheEmailProviderWith(201));
      ensureOutgoingWatch(world, answersTheEmailProviderWith(500));

      const response = await postJson("https://api.resend.com/emails", {
        to: ["b@example.com"],
      });
      expect(response.status).toBe(201);
    });
  });
});
