import { expect } from "@std/expect";
import { inProcess } from "#test/blackbox/driver.ts";
import { assertPublicHtml } from "#test-utils/assertions/html.ts";
import { expectIncludesAll, getHeader } from "#test-utils/assertions.ts";
import {
  measureWarmRequest,
  recordQueries,
} from "#test-utils/record-queries.ts";
import { mockRequest } from "#test-utils/request.ts";

export const visitPage = (path: string, headers: HeadersInit = {}) =>
  inProcess(mockRequest(path, { headers }));

export const expectNotModified = async (response: Response, tag: string) => {
  expect(response.status).toBe(304);
  expect(await response.text()).toBe("");
  expect(getHeader(response, "etag")).toBe(tag);
};

/** Keep the same database client for the miss, the hit and the tag check. */
export const countVisits = () => {
  const reads: string[] = [];
  const restore = recordQueries(reads);
  const measured = async (
    path: string,
    calls: number,
    headers?: HeadersInit,
  ) => {
    const start = reads.length;
    const response = await visitPage(path, headers);
    expect(reads.length - start).toBe(calls);
    expect(reads[start]).toContain("pragma_schema_version");
    expect(reads.at(-1)).toContain("pragma_schema_version");
    return response;
  };
  const get = async (path: string, calls: number) => {
    const response = await measured(path, calls);
    expect(response.status).toBe(200);
    return response;
  };
  const match = async (path: string, tag: string) => {
    const response = await measured(path, 1, { "if-none-match": tag });
    await expectNotModified(response, tag);
  };
  return {
    [Symbol.dispose]: restore,
    async check(path: string, first: number, warm: number, expected: string[]) {
      const cold = await get(path, first);
      expectIncludesAll(await cold.text(), expected);
      const repeat = await get(path, warm);
      expectIncludesAll(await repeat.text(), expected);
      const tag = getHeader(repeat, "etag");
      expect(tag).toBe(getHeader(cold, "etag"));
      await match(path, tag);
    },
    get,
    match,
  };
};

/** A batch can still fetch and decrypt the same full listing twice. */
export const expectOneListingRead = (seen: readonly string[]) =>
  expect(
    seen.join(" ").match(/listing\.booked_quantity AS attendeeCount/g),
  ).toHaveLength(1);

/** Include transactions on live routes. A batch counts as one call. */
export const expectWarmPage = async (
  path: string,
  limit: number,
  ...expected: string[]
) => {
  const visit = () => assertPublicHtml(path, ...expected);
  const { calls, result } = await measureWarmRequest(visit, visit);
  expect(calls).toBeLessThanOrEqual(limit);
  return result;
};
