import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { withAdminSurface } from "#shared/admin-surface/context.ts";
import { SurfaceLink } from "#templates/components/surface-link.tsx";
import { testAdminSurface } from "#test-utils/admin-page-test.ts";

const OWNER_SURFACE = testAdminSurface("owner");
const EDITOR_SURFACE = testAdminSurface("editor");
const OWNER_READ_ONLY = testAdminSurface("owner", { mode: "read-only" });

const renderLink = (
  surface: ReturnType<typeof testAdminSurface>,
  build: () => JSX.Element,
): string => withAdminSurface(surface, () => String(build()));

describe("SurfaceLink", () => {
  it("fails closed outside an active admin surface scope", () => {
    expect(() =>
      SurfaceLink({
        children: "Check Square settings",
        route: "settingsPayment",
      }),
    ).toThrow("Admin surface context is not active");
  });

  it("renders a link with optional class and fragment when allowed", () => {
    const html = renderLink(OWNER_SURFACE, () => (
      <SurfaceLink
        class="small"
        fragment="settings-square-webhook"
        route="settingsPayment"
      >
        Check Square settings
      </SurfaceLink>
    ));
    expect(html).toBe(
      '<a class="small" href="/admin/settings/payment#settings-square-webhook">Check Square settings</a>',
    );
  });

  it("fills route parameters and falls back to plain text or nothing when disallowed", () => {
    expect(
      renderLink(OWNER_SURFACE, () => (
        <SurfaceLink params={{ hmac: "abc" }} route="contactHistory">
          Edit contact
        </SurfaceLink>
      )),
    ).toBe('<a href="/admin/history/abc">Edit contact</a>');

    expect(
      renderLink(EDITOR_SURFACE, () => (
        <SurfaceLink params={{ hmac: "abc" }} route="contactHistory">
          Edit &amp; review
        </SurfaceLink>
      )),
    ).toBe("Edit &amp; review");

    expect(
      renderLink(EDITOR_SURFACE, () => (
        <SurfaceLink
          fallback="hide"
          params={{ hmac: "abc" }}
          route="contactHistory"
        >
          Edit contact
        </SurfaceLink>
      )),
    ).toBe("");
  });

  it("honours an explicit gate override for read-page shells around edit views", () => {
    expect(
      renderLink(OWNER_READ_ONLY, () => (
        <SurfaceLink gate="statusEdit" params={{ id: 5 }} route="status">
          VIP
        </SurfaceLink>
      )),
    ).toBe("VIP");
  });
});
