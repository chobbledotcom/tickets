import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  Q,
  renderGuideSections,
  Section,
} from "#templates/admin/guide/components.tsx";
import { surfaceCtx } from "#test-utils/admin-surface.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

describe("admin guide components", () => {
  it("renders the standalone section and question structure with escaped copy", () => {
    const html = String(
      <Section title="Sample & section">
        <Q q="Question & answer?" />
      </Section>,
    );

    expect(html).toBe(
      '<div class="page-block"><h3>Sample &amp; section</h3><details><summary>Question &amp; answer?</summary></details></div>',
    );
  });

  it("rejects a guide link to an unknown page", () => {
    const entry = custom("setup_email", <p>[[missingPage|Email]]</p>);
    const sections = [{ entries: [entry], titleKey: "email_notifications" }];
    expect(() => renderGuideSections(sections)).toThrow(
      "Unknown guide destination: missingPage",
    );
  });

  it("rejects malformed guide tokens and keeps inline code in labels", () => {
    const malformed = [
      {
        entries: [custom("setup_email", <p>[[broken-token]]</p>)],
        titleKey: "email_notifications",
      },
    ];
    expect(() => renderGuideSections(malformed)).toThrow(
      "Invalid guide link token: [[broken-token]]",
    );
    const builder = [
      { entries: ["how_do_i_create_a_new_tickets"], titleKey: "custom_domain" },
    ];
    expect(
      String(renderGuideSections(builder, surfaceCtx("manager", false))),
    ).toContain("<code>/admin/builder</code>");
    expect(
      String(
        renderGuideSections(builder, surfaceCtx("owner", false, "builder")),
      ),
    ).toContain('<code><a href="/admin/builder">/admin/builder</a></code>');
  });

  it("keeps the Domains instructions when the host lacks Domains", () => {
    const sections = [
      { entries: ["setup_custom_domain"], titleKey: "custom_domain" },
    ];
    const path = 'href="/admin/settings/domains"';
    const off = String(
      renderGuideSections(sections, surfaceCtx("owner", false)),
    );
    expect(off).toContain("Open Domains");
    expect(off).not.toContain(path);
    const on = surfaceCtx("owner", false, "domains");
    expect(String(renderGuideSections(sections, on))).toContain(path);
  });

  it("renders FAQ locale HTML and a custom guide body in schema order", () => {
    const html = String(
      renderGuideSections([
        {
          entries: [
            "what_is_servicing",
            custom(
              "listing_table_columns",
              <p data-entry="custom">Custom & safe</p>,
            ),
          ],
          ...sectionHeading("servicing"),
        },
      ]),
    );

    expectIncludesAll(html, [
      `<h3 id="servicing">${t("guide.sections.servicing")}</h3>`,
      `<summary>${t("guide.q.what_is_servicing")}</summary><p>`,
      "<strong>service event</strong>",
    ]);
    assert(!html.includes("&lt;strong&gt;service event&lt;/strong&gt;"));
    assertStringIncludes(
      html,
      `<summary>${t("guide.q.listing_table_columns")}</summary><p data-entry="custom">Custom &amp; safe</p>`,
    );
    expect(html.indexOf(t("guide.q.what_is_servicing"))).toBeLessThan(
      html.indexOf(t("guide.q.listing_table_columns")),
    );
  });
});
