import { assertStringIncludes } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { renderGuideSections } from "#features/guide/components.tsx";
import { listingsSections } from "#features/guide/listings.tsx";
import { formatBytes } from "#shared/format-units.ts";
import { MAX_ATTACHMENT_SIZE } from "#shared/limits.ts";

describe("listings guide schema", () => {
  it("states the attachment size limit the site actually uses", () => {
    const html = String(renderGuideSections(listingsSections()));
    assertStringIncludes(
      html,
      `The largest size is ${formatBytes(MAX_ATTACHMENT_SIZE)}.`,
    );
  });

  it("explains how to copy a group", () => {
    const html = String(renderGuideSections(listingsSections()));
    assertStringIncludes(html, "How do I copy a group?");
    assertStringIncludes(html, "Duplicate Group");
  });
});
