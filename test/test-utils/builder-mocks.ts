import { assertExists, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { type Stub, stub } from "@std/testing/mock";
import { builderApi } from "#features/builder/build.ts";
import { bunnyCdnApi } from "#shared/bunny/cdn.ts";
import { bunnyDbProvider } from "#shared/bunny/db.ts";
import { denoDeployApi } from "#shared/deno-deploy/api.ts";
import { okResult } from "#shared/result.ts";
import {
  type SupportMessageResult,
  supportMessageApi,
} from "#shared/site/support-message.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { withMocks } from "#test-utils/mocks.ts";

/* jscpd:ignore-start -- derived API return-type aliases */
type CreateResult = Awaited<ReturnType<typeof bunnyCdnApi.createEdgeScript>>;
type BunnyResult = Awaited<ReturnType<typeof bunnyCdnApi.publishEdgeScript>>;
type CreateDbResult = Awaited<
  ReturnType<typeof bunnyDbProvider.createDatabase>
>;
type DenoAppResult = Awaited<ReturnType<typeof denoDeployApi.createApp>>;
type DenoDeployResult = Awaited<ReturnType<typeof denoDeployApi.deployCode>>;
type DenoEnvResult = Awaited<ReturnType<typeof denoDeployApi.setEnvVars>>;
/* jscpd:ignore-end */

/** Standard auto-created-database result used across builder tests. */
export const MOCK_DB_RESULT = {
  ok: true as const,
  value: {
    dbId: "db_auto123",
    dbToken: "auto-token",
    dbUrl: "libsql://auto.lite.bunnydb.net",
  },
};

interface ReleaseOptions {
  assets?: unknown[];
  assetUrl?: string;
  name?: string;
}

/** A GitHub `releases/latest` JSON response carrying one downloadable asset. */
export const releaseResponse = (opts: ReleaseOptions = {}): Response =>
  new Response(
    JSON.stringify({
      assets: opts.assets ?? [
        {
          browser_download_url:
            opts.assetUrl ?? "https://example.com/script.ts",
          name: "bunny-script.ts",
        },
      ],
      name: opts.name ?? "Test",
      published_at: "2026-01-01T00:00:00Z",
      tag_name: "v2026-01-01-000000",
    }),
    { status: 200 },
  );

/**
 * Stub `fetch` for builder tests: `releases/latest` returns the standard release
 * JSON, every other URL is delegated to `onOther` (default: 200 with "code").
 */
export const stubBuilderFetch = (
  onOther: (url: string) => Response = () =>
    new Response("code", { status: 200 }),
  releaseOpts?: ReleaseOptions,
) =>
  stubFetch((url) =>
    url.includes("releases/latest")
      ? releaseResponse(releaseOpts)
      : onOther(url),
  );

interface BuildSiteMockOptions {
  createDbResult?: CreateDbResult;
  createResult?: CreateResult;
  defaultHostname?: string;
  encryptionKey?: string;
  onOther?: (url: string) => Response;
  publishResult?: BunnyResult;
  pullZoneId?: number;
  releaseOpts?: ReleaseOptions;
  scriptId?: number;
  secretResult?: BunnyResult;
  /** The support-message variable seed's write result. */
  supportSeedResult?: SupportMessageResult;
  updatePullZoneResult?: BunnyResult;
}

/** Their providers' mock bundles differ; both spread this shared base so the
 * encryption-key, fetch, and support-message stubs carry one spelling. */
interface SharedBuildOptions {
  encryptionKey?: string;
  onOther?: Parameters<typeof stubBuilderFetch>[0];
  releaseOpts?: ReleaseOptions;
  /** The support-message variable seed's write result. */
  supportSeedResult?: SupportMessageResult;
}

/** Stubs shared by both Bunny and Deno Deploy site-build harnesses. */
const sharedBuildStubs = (opts: SharedBuildOptions) => ({
  encKeyStub: stub(
    builderApi,
    "generateEncryptionKey",
    () => opts.encryptionKey ?? "dGVzdGtleQ==",
  ),
  fetchStub: stubBuilderFetch(opts.onOther, opts.releaseOpts),
  supportSeedStub: stub(
    supportMessageApi,
    "setSupportMessage",
    (_provider: string, _hostingId: string, value: string) =>
      Promise.resolve(opts.supportSeedResult ?? { ok: true as const, value }),
  ),
});

/**
 * Every stub `builderApi.buildSite` exercises: the GitHub release fetch, the
 * edge-script create/publish/secret/pull-zone calls, the encryption-key
 * generator, and the auto database creator. Each step defaults to its happy-path
 * result; pass a `*Result` override to drive a specific error path. The returned
 * stubs expose `.calls` for asserting what `buildSite` did.
 */
const bunnyOk = (result?: BunnyResult) => () =>
  Promise.resolve(result ?? { ok: true as const });

export const stubBuildSiteApis = (opts: BuildSiteMockOptions = {}) => ({
  ...sharedBuildStubs(opts),
  createDbStub: stub(bunnyDbProvider, "createDatabase", () =>
    Promise.resolve(opts.createDbResult ?? MOCK_DB_RESULT),
  ),
  createStub: stub(bunnyCdnApi, "createEdgeScript", () =>
    Promise.resolve(
      opts.createResult ?? {
        defaultHostname: opts.defaultHostname ?? "https://test-42.b-cdn.net",
        ok: true as const,
        pullZoneId: opts.pullZoneId ?? 99,
        scriptId: opts.scriptId ?? 42,
      },
    ),
  ),
  publishStub: stub(
    bunnyCdnApi,
    "publishEdgeScript",
    bunnyOk(opts.publishResult),
  ),
  secretStub: stub(
    bunnyCdnApi,
    "setEdgeScriptSecret",
    bunnyOk(opts.secretResult),
  ),
  updatePzStub: stub(
    bunnyCdnApi,
    "configurePullZoneCache",
    bunnyOk(opts.updatePullZoneResult),
  ),
});

/** Install the full happy-path buildSite mock bundle for the duration of `body`. */
export const withBuildSiteMocks = (
  body: (mocks: ReturnType<typeof stubBuildSiteApis>) => void | Promise<void>,
  opts?: BuildSiteMockOptions,
): Promise<void> => withMocks(() => stubBuildSiteApis(opts), body);

/** Stub the edge-secret push to succeed, recording every pushed RENEWAL_URL
 * into the returned list. */
export const recordingRenewalUrlPush = (): {
  pushedUrls: string[];
  stub: Stub;
} => {
  const pushedUrls: string[] = [];
  return {
    pushedUrls,
    stub: stub(
      bunnyCdnApi,
      "setEdgeScriptSecret",
      (_scriptId: number, name: string, value: string) => {
        if (name === "RENEWAL_URL") pushedUrls.push(value);
        return Promise.resolve({ ok: true as const });
      },
    ),
  };
};

/** The [name, value] secret pairs a `setEdgeScriptSecret` stub recorded. */
export const secretsFrom = (secretStub: {
  calls: ReadonlyArray<{ args: readonly unknown[] }>;
}): [string, string][] =>
  secretStub.calls.map((c) => [c.args[1] as string, c.args[2] as string]);

/** Stub the Bunny secret-list read to return the given names. The API never
 * returns values, so an entry carries its name plus fixed metadata only. */
export const stubEdgeScriptSecrets = (names: string[]): Stub =>
  stub(bunnyCdnApi, "listEdgeScriptSecrets", () =>
    Promise.resolve({
      ok: true as const,
      secrets: names.map((Name) => ({
        Id: 1,
        LastModified: "2026-01-01T00:00:00Z",
        Name,
      })),
    }),
  );

/** Stub the edge-secret write to succeed, recording every [name, value]. */
export const recordingSecretSetter = (): {
  calls: [string, string][];
  stub: Stub;
} => {
  const calls: [string, string][] = [];
  const setStub = stub(
    bunnyCdnApi,
    "setEdgeScriptSecret",
    (_id: number, name: string, value: string) => {
      calls.push([name, value]);
      return Promise.resolve({ ok: true as const });
    },
  );
  return { calls, stub: setStub };
};

/** Assert a secret with `name` was set to exactly `value`. */
export const expectSecret = (
  secrets: [string, string][],
  name: string,
  value: string,
): void => {
  const found = secrets.find(([n]) => n === name);
  expect(found).toBeDefined();
  expect(found![1]).toBe(value);
};

/** Assert a failed `buildSite` result whose error contains `substring`. */
export const expectBuildError = (
  result: Awaited<ReturnType<typeof builderApi.buildSite>>,
  substring: string,
): void => {
  expect(result.ok).toBe(false);
  if (!result.ok) assertStringIncludes(result.error, substring);
};

interface DenoBuilderMockOptions {
  createAppResult?: DenoAppResult;
  deployResult?: DenoDeployResult;
  encryptionKey?: string;
  onOther?: (url: string) => Response;
  releaseOpts?: ReleaseOptions;
  setEnvResult?: DenoEnvResult;
  /** The support-message variable seed's write result. */
  supportSeedResult?: SupportMessageResult;
}

/**
 * Every stub `buildSite` exercises for Deno Deploy hosting: the GitHub release
 * fetch, the createApp / setEnvVars / deployCode calls, and the
 * encryption-key generator. Defaults to the happy path; pass overrides to
 * drive error paths.
 */
export const stubDenoBuilderApis = (opts: DenoBuilderMockOptions = {}) => ({
  createAppStub: stub(denoDeployApi, "createApp", () =>
    Promise.resolve(
      opts.createAppResult ??
        okResult({
          appId: "app_abc123",
          slug: "tickets-test",
        }),
    ),
  ),
  deployStub: stub(denoDeployApi, "deployCode", () =>
    Promise.resolve(opts.deployResult ?? okResult(undefined)),
  ),
  setEnvStub: stub(denoDeployApi, "setEnvVars", () =>
    Promise.resolve(opts.setEnvResult ?? okResult(undefined)),
  ),
  ...sharedBuildStubs(opts),
});

/** Assert `api.createDatabase` returns a 403 error when fetch responds Forbidden. */
export const expectCreateDatabaseErrorOn403 = async (api: {
  createDatabase: (name: string) => Promise<{ ok: boolean; error?: string }>;
}): Promise<void> => {
  using _fetch = stubFetch(new Response("Forbidden", { status: 403 }));
  const result = await api.createDatabase("Bad");
  expect(result.ok).toBe(false);
  if (!result.ok) {
    assertExists(result.error);
    assertStringIncludes(result.error, "Create database failed (403)");
  }
};
