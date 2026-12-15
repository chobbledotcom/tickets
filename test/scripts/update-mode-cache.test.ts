import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { runUpdateMode } from "#scripts/update-mode-lib.ts";
import {
  updateBuildTagMeta,
  updatePageMeta,
} from "#shared/update-page-markers.ts";
import { answer, type FakeBunny, fakeBunny } from "./preview/fake-bunny.ts";

const SITE = "https://site-1.b-cdn.net";
const TAG = "v2099-01-01-120000";
const ZONE = "/pullzone/1001";
const RULE = `${ZONE}/edgerules/addOrUpdate`;
const SECRETS = "/compute/script/1/secrets";
const end = (bunny: FakeBunny) =>
  runUpdateMode(["end", "1", SITE, TAG], {
    accessKey: "key",
    fetchText: (url, init) =>
      url === `${SITE}/read-only`
        ? Promise.resolve(
            answer(200, updatePageMeta("active") + updateBuildTagMeta(TAG)),
          )
        : bunny.fetchText(url, init),
    log: () => {},
  });

describe("Bunny cache policy during a site upgrade", () => {
  it("does not write if Bunny cannot identify the script", async () => {
    const bunny = fakeBunny();
    await expect(end(bunny)).rejects.toThrow(/linked Bunny pull zone/);
    expect(bunny.writes()).toEqual([]);
  });

  for (const id of ["", "1.0", "9007199254740992"]) {
    it(`rejects the ambiguous script ID '${id}' before any request`, async () => {
      const bunny = fakeBunny();
      const code = await runUpdateMode(["begin", id, SITE], {
        accessKey: "key",
        fetchText: bunny.fetchText,
        log: () => {},
      });
      expect(code).toBe(1);
      expect(bunny.calls).toEqual([]);
    });
  }

  it("rejects a forced HTML lifetime before it puts the site into update mode", async () => {
    const bunny = fakeBunny({
      cache: { CacheControlMaxAgeOverride: 600, EnableSmartCache: false },
    });
    bunny.addScript("live");
    await expect(
      runUpdateMode(["begin", "1", SITE], {
        accessKey: "key",
        fetchText: bunny.fetchText,
        log: () => {},
      }),
    ).rejects.toThrow(/cache policy/);
    expect(bunny.writes()).toEqual([]);
  });

  it("leaves the flag in place on failure and retries only unfinished writes", async () => {
    const fails: Record<string, number> = { [`POST ${ZONE}`]: 403 };
    const bunny = fakeBunny({ fails });
    bunny.addScript("live");
    await expect(end(bunny)).rejects.toThrow(/cache policy/);
    expect(bunny.writes().map(({ path }) => path)).toEqual([
      RULE,
      RULE,
      RULE,
      RULE,
      RULE,
      RULE,
      ZONE,
    ]);
    expect(bunny.calls.at(-1)?.path).toBe(ZONE);

    // single-assignment-ignore: Bunny accepts the retry after the operator restores access.
    delete fails[`POST ${ZONE}`];
    const retry = bunny.calls.length;
    expect(await end(bunny)).toBe(0);
    expect(bunny.calls.slice(retry).map(({ path }) => path)).toEqual([
      "/compute/script/1",
      ZONE,
      ZONE,
      SECRETS,
    ]);
    expect(bunny.calls[retry + 2]?.method).toBe("POST");

    const replay = bunny.writes();
    expect(await end(bunny)).toBe(0);
    expect(bunny.writes()).toEqual(replay);
  });
});
