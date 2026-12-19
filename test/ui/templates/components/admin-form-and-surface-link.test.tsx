import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { adminSurfaceContext } from "#shared/site-features.ts";
import {
  AdminPostForm,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import { SurfaceLink } from "#templates/components/surface-link.tsx";
import { withEnv } from "#test-utils/env.ts";

describe("SurfaceLink", () => {
  it("renders a link with optional class and fragment when allowed", () => {
    const surface = adminSurfaceContext("owner");
    const html = String(
      <SurfaceLink
        class="small"
        fragment="settings-square-webhook"
        route="settingsPayment"
        surface={surface}
      >
        Check Square settings
      </SurfaceLink>,
    );
    expect(html).toBe(
      '<a class="small" href="/admin/settings/payment#settings-square-webhook">Check Square settings</a>',
    );
  });

  it("fills route parameters and falls back to plain text or nothing when disallowed", () => {
    const owner = adminSurfaceContext("owner");
    const editor = adminSurfaceContext("editor");
    expect(
      String(
        <SurfaceLink
          params={{ hmac: "abc" }}
          route="contactHistory"
          surface={owner}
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
          surface={editor}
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
          surface={editor}
        >
          Edit contact
        </SurfaceLink>,
      ),
    ).toBe("");
  });

  it("honours an explicit gate override for read-page shells around edit views", () => {
    using _ro = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const surface = adminSurfaceContext("owner");
    expect(
      String(
        <SurfaceLink
          gate="statusEdit"
          params={{ id: 5 }}
          route="status"
          surface={surface}
        >
          VIP
        </SurfaceLink>,
      ),
    ).toBe("VIP");
  });
});

describe("AdminPostForm and AdminSaveForm read-only gating", () => {
  it("renders blocked forms without a form tag or submit button, omitting action-only forms", () => {
    using _ro = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    expect(
      String(
        <AdminSaveForm
          action="/admin/settings/email/test"
          layout="inline"
          submitLabel="Send Test Email"
        />,
      ),
    ).toBe("");

    const withLegend = String(
      <AdminSaveForm
        action="/admin/settings/email"
        id="settings-email"
        legend="Email settings"
        submitLabel="Save"
      >
        <input name="from" type="email" value="a@b.test" />
      </AdminSaveForm>,
    );
    assert(!withLegend.includes("<form"));
    assert(!withLegend.includes("Save"));
    assertStringIncludes(withLegend, 'id="settings-email"');
    assertStringIncludes(
      withLegend,
      '<fieldset class="admin-form-section" disabled><legend>Email settings</legend>',
    );
    assertStringIncludes(withLegend, 'value="a@b.test"');

    const inlineWithFields = String(
      <AdminPostForm
        action="/admin/settings/email"
        class="custom"
        layout="inline"
      >
        <input name="x" type="text" value="kept" />
      </AdminPostForm>,
    );
    assert(!inlineWithFields.includes("<form"));
    assertStringIncludes(
      inlineWithFields,
      '<div class="custom inline"><fieldset disabled>',
    );
  });

  it("keeps read-only-safe POST forms open in read-only mode and closes them in update mode", () => {
    {
      using _ro = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
      const html = String(
        <AdminSaveForm
          action="/admin/backup/create"
          layout="inline"
          submitLabel="Create backup"
        />,
      );
      assertStringIncludes(html, '<form action="/admin/backup/create"');
    }
    {
      using _upd = withEnv({ UPDATE_IN_PROGRESS: "1" });
      const html = String(
        <AdminSaveForm
          action="/admin/backup/create"
          layout="inline"
          submitLabel="Create backup"
        />,
      );
      expect(html).toBe("");
    }
  });
});
