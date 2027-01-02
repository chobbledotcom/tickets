import { assert } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { adminDebugPage } from "#features/debug/templates.tsx";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { makeDebugState } from "./helpers.ts";

describe("admin debug template", () => {
  it("does not render retired request-based pruning state", () => {
    const html = withOwnerRole(() => adminDebugPage(makeDebugState()));

    assert(!html.includes("Database pruning"));
    assert(!html.includes("PRUNE_INTERVAL_HOURS"));
    assert(!html.includes("Last pruned (UTC)"));
  });
});
