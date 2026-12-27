import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  AdminPostForm,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import { withEnv } from "#test-utils/env.ts";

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
      using _upd = withEnv({
        READ_ONLY_FROM: undefined,
        UPDATE_IN_PROGRESS: "1",
      });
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

  it("renders a normal POST form while the site is writable", () => {
    using _writable = withEnv({
      READ_ONLY_FROM: undefined,
      UPDATE_IN_PROGRESS: undefined,
    });
    const html = String(
      <AdminSaveForm
        action="/admin/settings/email"
        legend="Email settings"
        submitLabel="Save"
      >
        <input name="from" type="email" value="a@b.test" />
      </AdminSaveForm>,
    );
    assertStringIncludes(html, '<form action="/admin/settings/email"');
    assertStringIncludes(html, "Save");
  });
});
