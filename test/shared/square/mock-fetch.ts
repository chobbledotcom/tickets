import { spy } from "@std/testing/mock";

/** A recorded fetch call: the URL and the request init (method, headers, body). */
export type FetchCall = {
  args: [
    string,
    { method?: string; headers?: Record<string, string>; body?: string },
  ];
};

/** Build a mock Response with the body already available as text(). */
export const jsonResponse = (data: unknown) => ({
  ok: true,
  text: () => Promise.resolve(JSON.stringify(data)),
});

/** Create a mock fetch with the given implementation and assign to globalThis.
 * Returns the recorded calls list so the test can inspect them. */
export const installMockFetch = (
  impl: (...args: unknown[]) => unknown,
): { calls: FetchCall[] } => {
  const mockFetch = spy(impl);
  Reflect.set(globalThis, "fetch", mockFetch);
  return {
    get calls(): FetchCall[] {
      return mockFetch.calls.map((call) => ({
        args: [
          String(call.args[0]),
          (call.args[1] ?? {}) as FetchCall["args"][1],
        ],
      }));
    },
  };
};
