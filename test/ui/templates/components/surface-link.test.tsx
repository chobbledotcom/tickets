import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { SurfaceLink } from "#templates/components/surface-link.tsx";

describe("SurfaceLink", () => {
  it("renders a link with optional class and fragment when allowed", () => {
    const html = String(
      <SurfaceLink
        class="small"
        fragment="settings-square-webhook"
        route="settingsPayment"
        surface={{ adminLevel: "owner", mode: "normal" }}
      >
        Check Square settings
      </SurfaceLink>,
    );
    expect(html).toBe(
      '<a class="small" href="/admin/settings/payment#settings-square-webhook">Check Square settings</a>',
    );
  });

  it("fills route parameters and falls back to plain text or nothing when disallowed", () => {
    expect(
      String(
        <SurfaceLink
          params={{ hmac: "abc" }}
          route="contactHistory"
          surface={{ adminLevel: "owner", mode: "normal" }}
        >
          Edit contact
        </SurfaceLink>,
      ),
    ).toBe('<a href="/admin/history/abc">Edit contact</a>');

    expect(
      String(
        <SurfaceLink
          params={{ hmac: "abc" }}
          route="contactHistory"
          surface={{ adminLevel: "editor", mode: "normal" }}
        >
          Edit &amp; review
        </SurfaceLink>,
      ),
    ).toBe("Edit &amp; review");

    expect(
      String(
        <SurfaceLink
          fallback="hide"
          params={{ hmac: "abc" }}
          route="contactHistory"
          surface={{ adminLevel: "editor", mode: "normal" }}
        >
          Edit contact
        </SurfaceLink>,
      ),
    ).toBe("");
  });

  it("honours an explicit gate override for read-page shells around edit views", () => {
    expect(
      String(
        <SurfaceLink
          gate="statusEdit"
          params={{ id: 5 }}
          route="status"
          surface={{ adminLevel: "owner", mode: "read-only" }}
        >
          VIP
        </SurfaceLink>,
      ),
    ).toBe("VIP");
  });
});
