import { afterEach } from "@std/testing/bdd";
import { bracket } from "#fp";
import { bunnyCdnApi } from "#shared/bunny-cdn.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { runWithStorageConfig } from "#shared/storage.ts";
import { withEnv } from "#test-utils/env.ts";
import { urlFromFetchInput } from "#test-utils/fetch-stub.ts";
import { withTempDir } from "#test-utils/files.ts";
import { TEST_STORAGE_ZONE } from "#test-utils/internal.ts";
import { mockFormRequest } from "#test-utils/request.ts";

export const restoreStubsAfterEach = (stubs: { restore(): void }[]): void => {
  afterEach(() => {
    for (const active of stubs.splice(0)) active.restore();
  });
};

export const mockPublicFormRequest = async (
  path: string,
  data: Record<string, string> = {},
  csrfToken?: string,
): Promise<Request> => {
  const token = csrfToken ?? (await signCsrfToken());
  return mockFormRequest(path, { ...data, csrfToken: token });
};

export const mockAdminLoginRequest = (
  data: Record<string, string>,
  csrfToken?: string,
): Promise<Request> => mockPublicFormRequest("/admin/login", data, csrfToken);

export const withExpectedError = bracket(
  // Overlay-scoped so the flag stays inside this worker: written to the real
  // process env it would make every parallel test worker swallow its errors.
  () => withEnv({ TEST_EXPECT_ERROR: "1" }),
  (scope) => scope.dispose(),
);

export const withFetchMock = bracket(
  () => globalThis.fetch,
  (original) => {
    globalThis.fetch = original;
  },
);

interface Restorable {
  restore?: (() => void) | undefined;
}

export const withMocks = async <
  T extends Restorable | Record<string, Restorable>,
>(
  setup: () => T,
  body: (mocks: T) => void | Promise<void>,
): Promise<void> => {
  const mocks = setup();
  try {
    await body(mocks);
  } finally {
    if (typeof (mocks as Restorable).restore === "function") {
      (mocks as Restorable).restore?.();
    } else {
      for (const mock of Object.values(mocks as Record<string, Restorable>)) {
        mock.restore?.();
      }
    }
  }
};

export const withMockBunnyCdnApi = async (
  overrides: Partial<typeof bunnyCdnApi>,
  fn: () => Promise<void>,
): Promise<void> => {
  const originals = { ...bunnyCdnApi };
  Object.assign(bunnyCdnApi, overrides);
  try {
    await fn();
  } finally {
    Object.assign(bunnyCdnApi, originals);
  }
};

export const installUrlHandler = (
  fallback: typeof globalThis.fetch,
  handler: (url: string, init?: RequestInit) => Promise<Response> | null,
): void => {
  globalThis.fetch = (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = urlFromFetchInput(input);
    return handler(url, init) ?? fallback(input, init);
  };
};

/** One recorded `fetch` call: the request URL and the parsed JSON body
 *  (or `null` when the request had no string body). */
export type RecordedFetchCall = {
  url: string;
  body: Record<string, unknown> | null;
};

/** Install a `fetch` stub that records every call's URL and parsed JSON body
 *  and lets `respond` produce the Response. When `respond` returns `null` the
 *  call falls through to the original `fetch`, so unrelated URLs keep working.
 *  Returns the recorded calls plus an `emailCall` helper that finds the Resend
 *  send-email request (the one assertion every email-sending test makes) and a
 *  `restore` to put the original `fetch` back. */
export const installRecordingFetch = (
  respond: (
    url: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | null,
): {
  calls: RecordedFetchCall[];
  emailCall: () => RecordedFetchCall | undefined;
  restore: () => void;
} => {
  const original = globalThis.fetch;
  const calls: RecordedFetchCall[] = [];
  installUrlHandler(original, (url, init) => {
    const raw = init?.body;
    calls.push({ body: typeof raw === "string" ? JSON.parse(raw) : null, url });
    const result = respond(url, init);
    return result === null ? null : Promise.resolve(result);
  });
  return {
    calls,
    emailCall: () => calls.find((c) => c.url.includes("api.resend.com")),
    restore: () => {
      globalThis.fetch = original;
    },
  };
};

/** Core of the storage-mock helpers: run `body` with a fetch mock whose URL
 *  `handler` intercepts requests (non-matching URLs fall through to the real
 *  fetch). When `withConfig` is true (default) the body also runs under the
 *  standard Bunny test zone, so `isStorageEnabled()` is true and uploads target
 *  the CDN; pass `false` to exercise the fetch mock with storage unconfigured. */
const withStorageFetchMock = (
  handler: (url: string, init?: RequestInit) => Promise<Response> | null,
  body: () => Promise<void>,
  withConfig = true,
): Promise<void> => {
  const run = (): Promise<void> =>
    withFetchMock(async (originalFetch) => {
      installUrlHandler(originalFetch, handler);
      await body();
    });
  return withConfig ? runWithStorageConfig(TEST_STORAGE_ZONE, run) : run();
};

const matchHosts =
  (
    hosts: readonly string[],
    handle: (url: string, init?: RequestInit) => Promise<Response> | null,
  ) =>
  (url: string, init?: RequestInit): Promise<Response> | null =>
    hosts.some((host) => url.includes(host)) ? handle(url, init) : null;

const BUNNY_STORAGE_HOSTS = ["storage.bunnycdn.com"] as const;
const BUNNY_ALL_HOSTS = ["storage.bunnycdn.com", "b-cdn.net"] as const;

/** Run `body` under the standard test zone config with a fetch mock that
 * answers every Bunny storage URL via `respond` (other URLs fall through). */
export const withBunnyStorageStub = (
  respond: ResponseHandler<[url: string, init?: RequestInit]>,
  body: () => Promise<void>,
): Promise<void> =>
  withStorageFetchMock(
    matchHosts(BUNNY_STORAGE_HOSTS, (url, init) =>
      Promise.resolve(respond(url, init)),
    ),
    body,
  );

/** Run `body` with a fetch mock that records and 200s every Bunny
 * storage-delete call, exposing the captured URLs. Wraps the standard test
 * zone config unless `withConfig: false`; `extraHandler` can intercept a URL
 * (e.g. to simulate a CDN failure) before the capture. */
export const withBunnyDeleteCapture = (
  body: (deletedUrls: string[]) => Promise<void>,
  opts: {
    withConfig?: boolean;
    extraHandler?: (url: string) => Promise<Response> | null;
  } = {},
): Promise<void> => {
  const deletedUrls: string[] = [];
  const captureDelete = matchHosts(BUNNY_STORAGE_HOSTS, (url) => {
    deletedUrls.push(url);
    return Promise.resolve(
      new Response(JSON.stringify({ HttpCode: 200 }), { status: 200 }),
    );
  });
  return withStorageFetchMock(
    (url) => opts.extraHandler?.(url) ?? captureDelete(url),
    () => body(deletedUrls),
    opts.withConfig !== false,
  );
};

export const cdnOkResponse = (): Response =>
  new Response(null, { status: 201 });

export const withStorageMock = (
  fn: (fetchCalls: string[]) => Promise<void>,
): Promise<void> => {
  const fetchCalls: string[] = [];
  const answerStorage = matchHosts(BUNNY_ALL_HOSTS, () =>
    Promise.resolve(cdnOkResponse()),
  );
  return withStorageFetchMock(
    (url) => {
      fetchCalls.push(url);
      return answerStorage(url);
    },
    () => fn(fetchCalls),
  );
};

const withCdnFetch = (
  handle: (url: string) => Promise<Response> | null,
  fn: () => Promise<void>,
): Promise<void> =>
  withStorageFetchMock(matchHosts(BUNNY_STORAGE_HOSTS, handle), fn);

export const withCdnProxy = (
  respond: () => Response,
  fn: () => Promise<void>,
): Promise<void> => withCdnFetch(() => Promise.resolve(respond()), fn);

export const withCdnRejecting = (
  error: Error,
  fn: () => Promise<void>,
): Promise<void> => withCdnFetch(() => Promise.reject(error), fn);

export const withStorageDisabled = <T>(fn: () => T): T =>
  runWithStorageConfig({ localPath: "", zoneKey: "", zoneName: "" }, fn);

export const withStorageEnabled = <T>(fn: () => T): T =>
  runWithStorageConfig(TEST_STORAGE_ZONE, fn);

export const withLocalStorageEnabled = async <T>(
  fn: (dir: string) => Promise<T>,
): Promise<T> =>
  await withTempDir((dir) =>
    runWithStorageConfig({ localPath: dir, zoneKey: "", zoneName: "" }, () =>
      fn(dir),
    ),
  );

export const mockProviderType = (
  type: import("#shared/payments.ts").PaymentProviderType,
): import("#shared/payments.ts").PaymentProviderType | null => type;

export const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
