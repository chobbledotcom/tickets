import { handleRequest } from "#routes";
import { getSessionCookieName } from "#shared/cookies.ts";
import type { TestRequestOptions } from "#test-utils/internal.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";

/** Send a test request for `path` to the app and return the Response. */
export const awaitTestRequest = (
  path: string,
  tokenOrOptions?: string | TestRequestOptions | null,
): Promise<Response> => {
  const { cookie, method, data } =
    typeof tokenOrOptions === "object" && tokenOrOptions !== null
      ? tokenOrOptions
      : {};
  const session =
    typeof tokenOrOptions === "string" && tokenOrOptions
      ? `${getSessionCookieName()}=${tokenOrOptions}`
      : cookie;
  const request = data
    ? mockFormRequest(path, data, session, method)
    : mockRequest(path, {
        ...(session ? { headers: { cookie: session } } : {}),
        method: method ?? "GET",
      });
  return handleRequest(request);
};

/** GET `path` from the app and return its rendered HTML. */
export const testPageHtml = async (path: string): Promise<string> =>
  (await awaitTestRequest(path)).text();
