import { expect } from "@std/expect";
import { afterEach, beforeEach } from "@std/testing/bdd";
import { type Stub, stub } from "@std/testing/mock";
import { type EnvScope, withEnv } from "#test-utils/env.ts";

export type FetchResponder = (
  url: string,
  init?: RequestInit,
) => Response | Promise<Response>;

export type FetchReply = Error | FetchResponder | Response;

/**
 * Stub fetch for the current `using` scope. One reply repeats; two or more are
 * used in order. An Error rejects the request, while a responder can inspect it.
 */
export const stubFetch = (
  first: FetchReply,
  ...following: FetchReply[]
): Stub => {
  const replies = [first, ...following];
  const state = { next: 0 };
  return stub(globalThis, "fetch", (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const index = following.length === 0 ? 0 : state.next++;
    const reply = replies[index];
    if (!reply) throw new Error(`No fetch reply queued for call ${index + 1}`);
    if (reply instanceof Error) throw reply;
    if (typeof reply !== "function") return reply;
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return await reply(url, init);
  }) as typeof globalThis.fetch);
};

/** A fetch stub that lives for one test: the calls it took, and a way to swap
 * in a different reply part-way through. */
export type TestFetch = {
  readonly calls: Stub["calls"];
  /** Answer the rest of this test's requests differently. */
  reply: (first: FetchReply, ...following: FetchReply[]) => void;
};

/**
 * Stub fetch around every test in the calling `describe`, answering with an
 * empty response unless told otherwise. Call inside a describe body — it
 * registers the hooks there, never globally.
 */
export const stubFetchEachTest = (
  ...replies: [FetchReply, ...FetchReply[]]
): TestFetch => {
  let current: Stub;
  beforeEach(() => {
    current = stubFetch(...replies);
  });
  afterEach(() => {
    current.restore();
  });
  return {
    get calls(): Stub["calls"] {
      return current.calls;
    },
    reply: (first, ...following) => {
      current.restore();
      current = stubFetch(first, ...following);
    },
  };
};

/** Stub `fetch` for one JSON POST with a CSRF header, asserting its request
 * shape and answering with JSON. */
export const stubJsonPostFetch = (
  expectedUrl: string,
  expectedCsrf: string,
  expectedBody: unknown,
  responseBody: unknown,
): Stub =>
  stubFetch((url, init) => {
    expect(url).toBe(expectedUrl);
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      "content-type": "application/json",
      "x-csrf-token": expectedCsrf,
    });
    expect(JSON.parse(String(init?.body))).toEqual(expectedBody);
    return Response.json(responseBody);
  });

/** Every request a fetch stub took, as "METHOD url", in order. A request with
 * no method is a GET. */
export const requestLines = (fetchStub: Stub): string[] =>
  fetchStub.calls.map((call) => {
    const init: RequestInit | undefined = call.args[1];
    return `${init?.method ?? "GET"} ${String(call.args[0])}`;
  });

/** Stub `globalThis.fetch` to a 200-OK, run `body`, then assert on the
 *  recorded calls (default: zero calls were made). Returns the stub's calls
 *  for custom assertions. Unifies the "stub fetch then assert it wasn't
 *  called" scaffold from the scheduled-tasks and migration-error tests. */
export const expectFetchSilent = async (
  body: () => Promise<void>,
  assert?: (calls: Stub["calls"]) => void,
): Promise<void> => {
  using fetchStub = stubFetch(new Response("ok"));
  await body();
  (
    assert ??
    ((calls) => {
      expect(calls.length).toBe(0);
    })
  )(fetchStub.calls);
};

export const MOCK_RELEASE = {
  assets: [
    {
      browser_download_url:
        "https://github.com/chobbledotcom/tickets/releases/download/v2099-01-01-120000/bunny-script.ts",
      name: "bunny-script.ts",
    },
  ],
  name: "2099-01-01 - Big Update",
  published_at: "2099-01-01T12:00:00Z",
  tag_name: "v2099-01-01-120000",
} as const;

export const stubReleaseFetch = (
  onDownload: () => Response = () =>
    new Response("console.log('updated')", { status: 200 }),
) =>
  stubFetch((url) => {
    if (url.includes("releases/latest")) {
      return new Response(JSON.stringify(MOCK_RELEASE), { status: 200 });
    }
    return onDownload();
  });

export const useFetchStub = () => {
  type FetchStubRef = { current: ReturnType<typeof stubFetch> | null };
  const ref: FetchStubRef = { current: null };

  beforeEach(() => {
    ref.current = stubFetch(() => new Response());
  });

  afterEach(() => {
    ref.current?.restore();
  });

  const restubFetch = (impl: FetchResponder): void => {
    ref.current?.restore();
    ref.current = stubFetch(impl);
  };

  const active = () => {
    if (!ref.current) throw new Error("fetch stub not initialised");
    return ref.current;
  };

  const callCount = (): number => active().calls.length;

  const getFetchArgs = (index = 0): [string, RequestInit] =>
    active().calls[index]!.args as [string, RequestInit];

  const getFetchJsonBody = (index = 0) =>
    JSON.parse(getFetchArgs(index)[1].body as string);

  const getFetchFormBody = (index = 0): FormData =>
    getFetchArgs(index)[1].body as FormData;

  const getFetchHeaders = (index = 0): Record<string, string> =>
    getFetchArgs(index)[1].headers as Record<string, string>;

  const findCallBodyByRecipient = (recipient: string) => {
    const call = active().calls.find((c: { args: unknown[] }) => {
      const body = JSON.parse(
        (c.args as [string, RequestInit])[1].body as string,
      );
      return body.to?.[0] === recipient;
    });
    return JSON.parse((call!.args as [string, RequestInit])[1].body as string);
  };

  const allRecipients = (): string[][] =>
    active().calls.map(
      (c: { args: unknown[] }) =>
        JSON.parse((c.args as [string, RequestInit])[1].body as string).to,
    );

  return {
    allRecipients,
    callCount,
    findCallBodyByRecipient,
    getFetchArgs,
    getFetchFormBody,
    getFetchHeaders,
    getFetchJsonBody,
    restubFetch,
  };
};

const NTFY_TEST_TOPIC = "https://ntfy.sh/test-topic";

export const stubNtfyFetch = (
  env: Record<string, string | undefined> = {},
): { fetchStub: Stub; restore: EnvScope } => {
  const restore = withEnv({ NTFY_URL: NTFY_TEST_TOPIC, ...env });
  const fetchStub = stubFetch(() => new Response());
  return { fetchStub, restore };
};

export const expectNtfyNotification = (
  fetchStub: Stub,
  expectedBody?: string,
): ReturnType<typeof fetchStub.calls.find> => {
  const ntfyCall = fetchStub.calls.find((c) => c.args[0] === NTFY_TEST_TOPIC);
  expect(ntfyCall).toBeDefined();
  if (expectedBody !== undefined) {
    expect((ntfyCall!.args[1] as RequestInit).body).toBe(expectedBody);
  }
  return ntfyCall;
};
