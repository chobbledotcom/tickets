import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { flashConsumed } from "#shared/flash-context.ts";
import { Flash } from "#shared/forms/flash.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describe("Flash", () => {
  it("renders a success message inside a success alert", () => {
    const html = String(Flash({ success: "Saved" }));
    expectIncludesAll(html, ['class="success"', "Saved"]);
  });

  it("consumes the request flash for any single flash kind", () => {
    // Rendering one message must consume the flash, whatever kind it is, so
    // the Layout backstop does not show it a second time on the same request.
    for (const field of ["error", "success", "info", "warning"] as const) {
      withRequestContext(() => {
        const html = String(Flash({ [field]: "Message" }));
        assertStringIncludes(html, "Message");
        expect(flashConsumed()).toBe(true);
      });
    }
  });

  it("leaves the request flash alone when there is no message", () => {
    withRequestContext(() => {
      String(Flash({}));
      expect(flashConsumed()).toBe(false);
    });
  });

  it("renders an info message inside an info alert", () => {
    const html = String(Flash({ info: "Heads up" }));
    expectIncludesAll(html, ['class="info"', "Heads up"]);
  });

  it("renders a warning message inside a warning alert", () => {
    const html = String(Flash({ warning: "Short by 1" }));
    expectIncludesAll(html, ['class="warning"', "Short by 1"]);
  });

  it("renders an error message inside the error alert", () => {
    const html = String(Flash({ error: "Bad" }));
    assertStringIncludes(html, "Bad");
  });

  it("renders nothing when no field carries a message", () => {
    const html = String(Flash({}));
    assert(!html.includes('class="success"'));
    assert(!html.includes('class="warning"'));
    assert(!html.includes('class="info"'));
    assert(!html.includes("alert"));
  });
});
