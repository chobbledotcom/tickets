import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { PhoneLinks } from "#templates/components/phone-links.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withSetting } from "#test-utils/settings.ts";

describe("PhoneLinks", () => {
  it("renders the number with tel: and WhatsApp links when callable", () => {
    const html = String(PhoneLinks({ phone: "07700 900000" }));
    expectIncludesAll(html, [
      "07700 900000",
      'href="tel:+447700900000"',
      'href="https://wa.me/447700900000"',
      'title="Contact on Whatsapp">wa</a>',
    ]);
  });

  it("shows the number as plain text when it has no callable digits", () => {
    const html = String(PhoneLinks({ phone: "ask reception" }));
    assertStringIncludes(html, "ask reception");
    assert(!html.includes("tel:"));
    assert(!html.includes("wa.me"));
  });

  it("renders nothing when the phone is blank", () => {
    expect(PhoneLinks({ phone: "" })).toBeNull();
  });

  it("uses the configured phone prefix", async () => {
    const html = await withSetting({ phone_prefix: "+1" }, () =>
      String(PhoneLinks({ phone: "0234 567 8900" })),
    );
    expectIncludesAll(html, [
      'href="tel:+12345678900"',
      'href="https://wa.me/12345678900"',
    ]);
  });
});
