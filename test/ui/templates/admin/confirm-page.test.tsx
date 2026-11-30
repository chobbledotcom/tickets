import { assert } from "@std/assert";
import { describe, it as test } from "@std/testing/bdd";
import { ConfirmPage } from "#templates/admin/confirm-page.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import type { AdminSession } from "#types";

const OWNER: AdminSession = {
  adminLevel: "owner",
};

const renderConfirmation = (disabled = false): string =>
  ConfirmPage({
    action: "/admin/people/1/refund",
    active: "/admin/people",
    buttonText: "Send refund",
    children: <p>Payment details</p>,
    disabled,
    error: disabled ? "A refund is already moving" : undefined,
    heading: "Check payment",
    label: "Person name",
    name: "Alice Example",
    returnUrl: "/admin/people/1/actions",
    session: OWNER,
    title: "Refund Alice Example",
    warning: <p>Money will be returned.</p>,
  });

describe("ConfirmPage", () => {
  test("renders the real confirmation form while the action is available", () => {
    const html = renderConfirmation();

    expectIncludesAll(html, [
      'action="/admin/people/1/refund"',
      'name="confirmIdentifier"',
      'placeholder="Alice Example"',
      "Send refund",
      "Money will be returned.",
      "<h1>Check payment</h1>",
      "Payment details",
    ]);
  });

  test("renders the blocked explanation without any usable form", () => {
    const html = renderConfirmation(true);

    expectIncludesAll(html, ["A refund is already moving", "Payment details"]);
    assert(!html.includes("<form"));
    assert(!html.includes('name="confirmIdentifier"'));
    assert(!html.includes("Send refund"));
    assert(!html.includes("Money will be returned."));
  });
});
