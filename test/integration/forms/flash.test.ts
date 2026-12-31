import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, beforeAll, describe, it } from "@std/testing/bdd";
import { getCurrentCsrfToken } from "#shared/csrf.ts";
import * as flashContext from "#shared/flash/context.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { Flash, requestFlash } from "#shared/forms/flash.tsx";
import { detectIframeMode } from "#shared/request/context.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { hasInputWithValue } from "#test-utils/csrf.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

/** Render a CsrfForm inside a flash context targeting `formId`, so the form's
 *  inline-flash branch (id === target form) can be exercised. */
const csrfFormInFlash = (
  props: { action: string; id?: string },
  flash: flashContext.Flash,
  formId: string | null,
): Promise<string> =>
  withRequestContext(
    () => {
      flashContext.setFlashContext(flash);
      return String(CsrfForm(props));
    },
    formId ? { formId } : {},
  );

describe("a flash message as HTML", () => {
  it("renders error with role alert", () => {
    const html = String(Flash({ error: "Something went wrong" }));
    expectIncludesAll(html, [
      "Something went wrong",
      'class="error"',
      'role="alert"',
    ]);
  });

  it("renders success message with role alert", () => {
    const html = String(Flash({ success: "Changes saved" }));
    expectIncludesAll(html, [
      "Changes saved",
      'class="success"',
      'role="alert"',
    ]);
  });

  for (const level of ["error", "success"] as const) {
    it(`escapes HTML in the ${level} message`, () => {
      const html = String(Flash({ [level]: "<script>alert(1)</script>" }));
      assertStringIncludes(html, "&lt;script&gt;");
      assert(!html.includes("<script>"));
    });
  }
});

describe("Flash", () => {
  it("renders nothing when no error or success", () => {
    const html = String(Flash({}));
    assert(!html.includes('class="error"'));
    assert(!html.includes('class="success"'));
  });

  it("renders error with role alert", () => {
    const html = String(Flash({ error: "Bad input" }));
    expectIncludesAll(html, ["Bad input", 'class="error"', 'role="alert"']);
    assert(!html.includes('class="success"'));
  });

  it("renders success with role alert", () => {
    const html = String(Flash({ success: "Saved" }));
    expectIncludesAll(html, ["Saved", 'class="success"', 'role="alert"']);
    assert(!html.includes('class="error"'));
  });

  it("renders both error and success", () => {
    const html = String(Flash({ error: "Oops", success: "Done" }));
    expectIncludesAll(html, [
      "Oops",
      "Done",
      'class="error"',
      'class="success"',
    ]);
  });

  it("escapes HTML in messages", () => {
    const html = String(Flash({ error: "<script>xss</script>" }));
    assertStringIncludes(html, "&lt;script&gt;");
    assert(!html.includes("<script>xss"));
  });
});

it("requestFlash renders every message from the request context", async () => {
  const html = await withRequestContext(() => {
    flashContext.setFlashContext({
      error: "Bad",
      info: "Notice",
      success: "Saved",
    });
    return String(requestFlash());
  });
  expectIncludesAll(html, ["Bad", "Notice", "Saved"]);
});

describe("CsrfForm", () => {
  beforeAll(setupAdminPageTest);

  afterEach(() => {
    detectIframeMode(new URL("https://example.com/"));
  });

  it("renders POST form with action and CSRF token", () => {
    const html = String(CsrfForm({ action: "/submit" }));
    expectIncludesAll(html, ['action="/submit"', 'method="POST"']);
    expect(hasInputWithValue(html, "csrfToken", getCurrentCsrfToken())).toBe(
      true,
    );
  });

  it("passes through class attribute", () => {
    assertStringIncludes(
      String(CsrfForm({ action: "/submit", class: "inline" })),
      'class="inline"',
    );
  });

  it("passes through enctype for multipart forms", () => {
    assertStringIncludes(
      String(CsrfForm({ action: "/upload", enctype: "multipart/form-data" })),
      'enctype="multipart/form-data"',
    );
  });

  it("passes through id attribute", () => {
    assertStringIncludes(
      String(CsrfForm({ action: "/submit", id: "settings-tz" })),
      'id="settings-tz"',
    );
  });

  it("does not render id attribute when not provided", () => {
    assert(!String(CsrfForm({ action: "/submit" })).includes("id="));
  });

  it("renders children inside the form", () => {
    const html = String(
      CsrfForm({ action: "/submit", children: "Submit here" }),
    );
    assertStringIncludes(html, "Submit here");
  });

  it("shows success flash when id matches the targeted form", async () => {
    const html = await csrfFormInFlash(
      { action: "/submit", id: "my-form" },
      { success: "Saved" },
      "my-form",
    );
    expectIncludesAll(html, ["Saved", 'class="success"']);
  });

  it("does not show success when id does not match", async () => {
    assert(
      !(
        await csrfFormInFlash(
          { action: "/submit", id: "my-form" },
          { success: "Saved" },
          "other-form",
        )
      ).includes('class="success"'),
    );
  });

  it("does not show success when no id on form", async () => {
    assert(
      !(
        await csrfFormInFlash(
          { action: "/submit" },
          { success: "Saved" },
          "my-form",
        )
      ).includes('class="success"'),
    );
  });

  it("shows error flash when id matches the targeted form", async () => {
    const html = await csrfFormInFlash(
      { action: "/submit", id: "my-form" },
      { error: "Something went wrong" },
      "my-form",
    );
    expectIncludesAll(html, ["Something went wrong", 'class="error"']);
  });

  it("shows info and warning flashes when id matches the targeted form", async () => {
    const html = await csrfFormInFlash(
      { action: "/submit", id: "my-form" },
      { info: "Heads up", warning: "Check this" },
      "my-form",
    );
    expectIncludesAll(html, [
      "Heads up",
      'class="info"',
      "Check this",
      'class="warning"',
    ]);
  });

  it("does not show error when id does not match", async () => {
    assert(
      !(
        await csrfFormInFlash(
          { action: "/submit", id: "my-form" },
          { error: "err" },
          "other-form",
        )
      ).includes('class="error"'),
    );
  });

  it("appends ?iframe=true to action when in iframe mode", async () => {
    await withRequestContext(() => {
      detectIframeMode(new URL("https://example.com/?iframe=true"));
      assertStringIncludes(
        String(CsrfForm({ action: "/ticket/test" })),
        'action="/ticket/test?iframe=true"',
      );
    });
  });

  it("does not append iframe param outside iframe mode", async () => {
    await withRequestContext(() => {
      detectIframeMode(new URL("https://example.com/"));
      const html = String(CsrfForm({ action: "/ticket/test" }));
      assertStringIncludes(html, 'action="/ticket/test"');
      assert(!html.includes("iframe"));
    });
  });
});
