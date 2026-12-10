import { assert, assertStringIncludes } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { renderGuideSections } from "#templates/admin/guide/components.tsx";
import { emailSections } from "#templates/admin/guide/email.tsx";
import { LOOP_EXAMPLE } from "#templates/components/email-template-reference.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  expectVariablesShown,
  shown,
} from "#test-utils/email-template-reference.ts";

const renderEmailGuide = (): string =>
  String(renderGuideSections(emailSections()));

const hostWithEmail = {
  builderEnabled: false,
  bunnyDnsSubdomainSuffix: null,
  hostAppleWalletPassTypeId: null,
  hostEmailFromAddress: "host@example.com",
  hostEmailProvider: "Host Mail",
  hostGoogleWalletIssuerId: null,
};

describe("guide > email sections", () => {
  it("the variables entry shows every declared variable with its description", () => {
    expectVariablesShown(renderEmailGuide());
  });

  it("the variables entry shows the worked loop and the availability note", () => {
    const html = renderEmailGuide();
    expectIncludesAll(html, [
      `<pre><code>${shown(LOOP_EXAMPLE)}</code></pre>`,
      t("settings.advanced.email_variables.not_available"),
    ]);
  });

  it("the host email note renders with its links and joins intact", () => {
    const html = String(renderGuideSections(emailSections(hostWithEmail)));
    expectIncludesAll(html, [
      "using <strong>Host Mail</strong> and the address <code>host@example.com</code>. You can use your own company instead",
      'enter it in <a href="/admin/settings?theme=messages#settings-email">Messages and Tickets</a>. Your own settings come first',
    ]);
    const withoutFrom = String(
      renderGuideSections(
        emailSections({ ...hostWithEmail, hostEmailFromAddress: null }),
      ),
    );
    assertStringIncludes(
      withoutFrom,
      "using <strong>Host Mail</strong> and the address <code></code>.",
    );
  });

  it("the setup steps and section anchors render exactly", () => {
    const html = renderEmailGuide();
    expectIncludesAll(html, [
      'Go to <a href="/admin/settings?theme=messages#settings-email">Messages and Tickets</a> and find the <strong>Email</strong> section',
      "Choose your email company from the dropdown",
      '<h3 id="email">',
      '<h3 id="email-templates">',
      '<h3 id="bulk-email">',
    ]);
  });

  it("the filters entry names both filters with their examples", () => {
    const html = renderEmailGuide();
    expectIncludesAll(html, [
      "<code>{{ amount | currency }}</code> — formats a number",
      "<code>{{ count | pluralize: &quot;ticket&quot;, &quot;tickets&quot; }}</code> — returns the singular",
      "<code>{{ listing_names }}</code> — All listing names, joined with &quot;and&quot;",
    ]);
  });

  it("every settings link opens the Messages theme page", () => {
    const html = renderEmailGuide();
    assert(!html.includes("/admin/settings-advanced"));
    assertStringIncludes(
      html,
      'href="/admin/settings?theme=messages#settings-email"',
    );
  });
});
