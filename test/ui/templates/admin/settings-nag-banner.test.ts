import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getSettingsNagItems } from "#shared/settings/nags.ts";
import { SettingsNagBanner } from "#templates/admin/settings-nag-banner.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withSetting } from "#test-utils/settings.ts";

describeWithEnv(
  "SettingsNagBanner",
  { env: { BUNNY_API_KEY: "k", BUNNY_DNS_ZONE_ID: "z", BUNNY_SCRIPT_ID: "s" } },
  () => {
    it("SettingsNagBanner() with no args renders base sync nags", async () => {
      await withSetting(
        {
          bunny_subdomain: "",
          business_email: "",
          custom_domain: "",
          payment_provider_setting: null,
        },
        () => {
          const html = String(SettingsNagBanner());
          expectIncludesAll(html, [
            "Finish setting up your site",
            'href="/admin/settings/payment#settings-payment-provider"',
            'href="/admin/settings/business-email#settings-business-email"',
            'href="/admin/settings/domains#settings-custom-domain"',
          ]);
          assert(!html.includes("superuser"));
        },
      );
    });

    it("SettingsNagBanner({ items: undefined }) also falls back to base nags", async () => {
      await withSetting(
        {
          bunny_subdomain: "",
          business_email: "",
          custom_domain: "",
          payment_provider_setting: null,
        },
        () => {
          const html = String(SettingsNagBanner({}));
          expectIncludesAll(html, [
            "Finish setting up your site",
            'href="/admin/settings/payment#settings-payment-provider"',
          ]);
        },
      );
    });

    const superuserItem = {
      href: "/admin/settings/account#settings-superuser",
      id: "superuser" as const,
      label: "Choose whether to enable a superuser recovery account.",
    };

    it("renders superuser nag link when items contain the superuser item", () => {
      const items = [superuserItem];
      const html = String(SettingsNagBanner({ items }));
      expectIncludesAll(html, [
        'href="/admin/settings/account#settings-superuser"',
        "Choose whether to enable a superuser recovery account.",
      ]);
    });

    it("renders multiple nags when items contain both base and superuser nags", async () => {
      await withSetting(
        {
          bunny_subdomain: "",
          business_email: "",
          custom_domain: "",
          payment_provider_setting: null,
        },
        () => {
          const baseNags = getSettingsNagItems();
          const items = [...baseNags, superuserItem];
          const html = String(SettingsNagBanner({ items }));
          expectIncludesAll(html, [
            'href="/admin/settings/payment#settings-payment-provider"',
            'href="/admin/settings/business-email#settings-business-email"',
            'href="/admin/settings/domains#settings-custom-domain"',
            'href="/admin/settings/account#settings-superuser"',
          ]);
        },
      );
    });

    it("renders nothing (null) when items array is empty", () => {
      const result = SettingsNagBanner({ items: [] });
      expect(result).toBeNull();
    });

    it("superuser nag label text matches exactly", () => {
      const items = [superuserItem];
      const html = String(SettingsNagBanner({ items }));
      assertStringIncludes(
        html,
        "Choose whether to enable a superuser recovery account.",
      );
    });
  },
);
