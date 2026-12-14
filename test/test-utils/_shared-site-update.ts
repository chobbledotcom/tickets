import { expect } from "@std/expect";
import { afterEach, beforeEach } from "@std/testing/bdd";
import { type Stub, stub } from "@std/testing/mock";
import { bunnyCdnApi } from "#shared/bunny-cdn.ts";
import type { UpdateGuardIo } from "#shared/update-guard.ts";
import {
  updateBuildTagMeta,
  updatePageMeta,
} from "#shared/update-page-markers.ts";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { expectRedirect } from "#test-utils/assertions.ts";
import { type EnvScope, withEnv } from "#test-utils/env.ts";
import {
  MOCK_RELEASE,
  stubFetch,
  stubReleaseFetch,
} from "#test-utils/fetch-stub.ts";
import { type TempPath, tempDir } from "#test-utils/files.ts";
import { withMocks } from "#test-utils/mocks.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { withVirtualBackoff } from "#test-utils/virtual-time.ts";

/** The stubbed update page: active, and naming the build the stubs deploy
 * (MOCK_RELEASE's tag_name, which the deploy stubs return, so guarded waits
 * pass against it). */
export const ACTIVE_UPDATE_PAGE = `${updatePageMeta("active")}${updateBuildTagMeta(MOCK_RELEASE.tag_name)}`;

/** Register hooks that point LOCAL_STORAGE_PATH at a fresh temp dir for each
 *  test, then restore the env and delete the dir afterward. Call inside a
 *  describe body so the hooks stay scoped to that suite — the storage is where
 *  the pre-update backup gate looks. */
export const useLocalStoragePath = (): void => {
  let storageTmp: TempPath;
  let storageEnv: EnvScope;

  beforeEach(() => {
    storageTmp = tempDir();
    storageEnv = withEnv({ LOCAL_STORAGE_PATH: storageTmp.path });
  });

  afterEach(() => {
    storageEnv.dispose();
    storageTmp.dispose();
  });
};

/** The fetches a guarded site update makes: the site's read-only page
 * (answering the update marker, so both waits pass at once), the GitHub
 * release lookup, and the release download. */
export const stubUpdateFetch = (
  opts: { download?: () => Response; release?: Response } = {},
): Stub =>
  stubFetch((url) => {
    if (url.includes("/read-only")) {
      return new Response(ACTIVE_UPDATE_PAGE);
    }
    if (url.includes("releases/latest")) {
      return (
        opts.release ??
        new Response(JSON.stringify(MOCK_RELEASE), { status: 200 })
      );
    }
    return (
      opts.download ??
      (() => new Response("console.log('updated')", { status: 200 }))
    )();
  });

/** Bunny's edge script secret store, accepting the update flag write. */
export const stubBunnyUpdateFlag = (): Stub =>
  stub(bunnyCdnApi, "setEdgeScriptSecret", () =>
    Promise.resolve({ ok: true as const }),
  );

/** A wait clock the update-wait tests step forward on every sleep, so a
 * timed-out wait needs no real delay. */
export const fakeClock = (): {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
} => {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
  };
};

/** The body of a /read-only page serving `state`, naming `buildTag` when
 * the caller pins one. */
export const page = (
  state: "unsupported" | "supported" | "active",
  buildTag?: string,
): string => {
  if (state === "unsupported") return "<html><head></head></html>";
  const tag = buildTag === undefined ? "" : updateBuildTagMeta(buildTag);
  return `<html><head>${updatePageMeta(state)}${tag}</head></html>`;
};

/** An update guard io that records every call in `calls`, in order. The page
 * fetch serves `pages` one by one. After the list runs out, it answers with
 * the active update page, so both waits pass at once. `overrides` stands in
 * io options such as a fake clock for tests that run a wait to its
 * deadline. */
export const recordingUpdateGuard = (
  pages: string[] = [],
  overrides: Partial<UpdateGuardIo> = {},
): { calls: string[]; io: UpdateGuardIo } => {
  const calls: string[] = [];
  const clock = fakeClock();
  return {
    calls,
    io: {
      now: clock.now,
      sleep: clock.sleep,
      ...overrides,
      clearFlag: async () => {
        calls.push("clear");
      },
      fetchPage: () => {
        calls.push("fetch");
        return Promise.resolve(
          pages[calls.filter((c) => c === "fetch").length - 1] ??
            ACTIVE_UPDATE_PAGE,
        );
      },
      setFlag: async (value) => {
        calls.push(`set:${value}`);
      },
    },
  };
};

/** POST the guarded deploy as the owner and expect the failure redirect: a
 * 302 back to the update page carrying the "Update failed" error flash. */
export const expectDeployFailure = async (): Promise<void> => {
  const { response } = await withVirtualBackoff(() =>
    adminFormPost("/admin/update"),
  );
  expectRedirect(response, "/admin/update");
  expectFlash(response, expect.stringContaining("Update failed"), false);
};

/** POST /admin/update/check against stubbed releases and expect the "latest version" flash. */
export const expectUpdateCheckUpToDate = async (): Promise<void> => {
  await withMocks(stubReleaseFetch, async () => {
    const { response } = await adminFormPost("/admin/update/check");
    expectFlash(response, expect.stringContaining("latest version"));
  });
};

/** POST /admin/update/check against a 404 GitHub answer and expect the error flash. */
export const expectUpdateCheckGitHubFailure = async (): Promise<void> => {
  using _fetch = stubFetch(new Response("Not Found", { status: 404 }));
  const { response } = await adminFormPost("/admin/update/check");
  expectRedirect(response, "/admin/update");
  expectFlash(response, expect.stringContaining("Failed to check"), false);
};

/** POST /admin/update behind `createStubs` and expect the success redirect and one deploy call. */
export const expectSuccessfulDeploy = async <
  T extends Record<string, { restore(): void }> & { deployStub: Stub },
>(
  createStubs: () => T,
): Promise<void> => {
  await withMocks(createStubs, async ({ deployStub }) => {
    const { response } = await withVirtualBackoff(() =>
      adminFormPost("/admin/update"),
    );
    expectRedirect(response, "/admin/update");
    expectFlash(response, expect.stringContaining("Updated to"));
    expect(deployStub.calls.length).toBe(1);
  });
};
