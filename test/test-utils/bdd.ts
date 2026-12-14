/**
 * The repo's `@std/testing/bdd`: the std functions, plus leaf-name pruning
 * when the runner handed the isolate a `--filter` through
 * `TICKETS_TEST_FILTER` (see test-name-filter.ts). The import map points
 * `@std/testing/bdd` here, so every `describe`/`it` in the suite goes through
 * this module and an unfiltered run passes std straight through.
 */
import * as std from "jsr:@std/testing/bdd";
import {
  createTestNameFilter,
  TEST_NAME_FILTER_ENV,
} from "#test-utils/test-name-filter.ts";

const filter = createTestNameFilter(
  Deno.env.get(TEST_NAME_FILTER_ENV),
  std,
  Deno.test,
);

export const { afterAll, afterEach, beforeAll, beforeEach, describe, test } =
  filter;

// Without this overload, TypeScript builds a tuple type for each test name and callback.
type NamedTest = (
  name: string,
  fn: (this: unknown, t: Deno.TestContext) => void | Promise<void>,
) => void;

export const it: NamedTest & typeof filter.it = filter.it;

/** Run `setup` before each test and call the cleanup function it returns after. */
export const useEachCleanup = (
  setup: () => Promise<() => Promise<void>>,
): void => {
  let cleanup: () => Promise<void>;
  beforeEach(async () => {
    cleanup = await setup();
  });
  afterEach(async () => {
    await cleanup();
  });
};
export type {
  DescribeArgs,
  DescribeDefinition,
  ItArgs,
  ItDefinition,
  TestSuite,
} from "jsr:@std/testing/bdd";
