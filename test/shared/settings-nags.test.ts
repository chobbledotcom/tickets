import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import type { WrappedKey } from "#crypto/sealed.ts";
import { settings } from "#db/settings.ts";
import { getSettingsNagItems } from "#shared/settings/nags.ts";
import { getSettingsNagItemsForOwner } from "#shared/settings-nags.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { withSetting } from "#test-utils/settings.ts";

const PAYMENT_PROVIDER_HREF =
  "/admin/settings/payment#settings-payment-provider";
const BUSINESS_EMAIL_HREF =
  "/admin/settings/business-email#settings-business-email";
const DOMAIN_HREF = "/admin/settings/domains#settings-custom-domain";
const SUPERUSER_HREF = "/admin/settings/account#settings-superuser";

// ---------------------------------------------------------------------------
// Backward-compatible sync base nags
// ---------------------------------------------------------------------------

describeWithEnv(
  "getSettingsNagItems",
  { env: { BUNNY_API_KEY: "k", BUNNY_DNS_ZONE_ID: "z", BUNNY_SCRIPT_ID: "s" } },
  () => {
    it("getSettingsNagItems() returns only base nags synchronously (no superuser)", async () => {
      await withSetting(
        {
          bunny_subdomain: "",
          business_email: "",
          custom_domain: "",
          payment_provider_setting: null,
        },
        () => {
          const items = getSettingsNagItems();
          expect(items.some((i) => i.href === PAYMENT_PROVIDER_HREF)).toBe(
            true,
          );
          expect(items.some((i) => i.href === BUSINESS_EMAIL_HREF)).toBe(true);
          expect(items.some((i) => i.href === DOMAIN_HREF)).toBe(true);
          expect(items.some((i) => i.href === SUPERUSER_HREF)).toBe(false);
        },
      );
    });

    it("returns empty when all settings are configured", async () => {
      await withSetting(
        {
          bunny_subdomain: "",
          business_email: "a@b.com",
          custom_domain: "example.com",
          payment_provider_setting: "stripe",
        },
        () => {
          expect(getSettingsNagItems()).toEqual([]);
        },
      );
    });

    it("returns payment-provider nag when payment_provider_setting is null", async () => {
      await withSetting(
        {
          bunny_subdomain: "",
          business_email: "a@b.com",
          custom_domain: "example.com",
          payment_provider_setting: null,
        },
        () => {
          const items = getSettingsNagItems();
          expect(items).toHaveLength(1);
          expect(items[0]!.href).toBe(PAYMENT_PROVIDER_HREF);
        },
      );
    });

    it("returns business-email nag when business_email is empty", async () => {
      await withSetting(
        {
          bunny_subdomain: "",
          business_email: "",
          custom_domain: "example.com",
          payment_provider_setting: "stripe",
        },
        () => {
          const items = getSettingsNagItems();
          expect(items).toHaveLength(1);
          expect(items[0]!.href).toBe(BUSINESS_EMAIL_HREF);
        },
      );
    });

    it("returns domain nag when domain is unset and bunny is enabled", async () => {
      await withSetting(
        {
          bunny_subdomain: "",
          business_email: "a@b.com",
          custom_domain: "",
          payment_provider_setting: "stripe",
        },
        () => {
          const items = getSettingsNagItems();
          expect(items).toHaveLength(1);
          expect(items[0]!.href).toBe(DOMAIN_HREF);
        },
      );
    });

    it("returns all three nags when all are unset and bunny is enabled", async () => {
      await withSetting(
        {
          bunny_subdomain: "",
          business_email: "",
          custom_domain: "",
          payment_provider_setting: null,
        },
        () => {
          const items = getSettingsNagItems();
          expect(items).toHaveLength(3);
          expect(items[0]!.href).toBe(PAYMENT_PROVIDER_HREF);
          expect(items[1]!.href).toBe(BUSINESS_EMAIL_HREF);
          expect(items[2]!.href).toBe(DOMAIN_HREF);
        },
      );
    });
  },
);

// ---------------------------------------------------------------------------
// getSettingsNagItemsForOwner() — async owner nags
// ---------------------------------------------------------------------------

describeWithEnv("getSettingsNagItemsForOwner", { db: true }, () => {
  it("returns base nags plus superuser nag when env is set, choice empty, user nonexistent", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "admin@example.com" });
    settings.setForTest({ superuser_choice: "" });
    const items = await getSettingsNagItemsForOwner();
    expect(items.some((i) => i.href === SUPERUSER_HREF)).toBe(true);
    const superuserItem = items.find((i) => i.href === SUPERUSER_HREF);
    expect(superuserItem).toEqual({
      href: SUPERUSER_HREF,
      label: "Choose whether to enable a superuser recovery account.",
    });
    expect(items[items.length - 1]!.href).toBe(SUPERUSER_HREF);
    // Base nags may or may not appear depending on DB setup state
    expect(items.some((i) => i.href === PAYMENT_PROVIDER_HREF)).toBe(true);
  });

  it("does NOT show superuser nag when ADMIN_EMAIL_ADDRESS is unset", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: undefined });
    const items = await getSettingsNagItemsForOwner();
    expect(items.some((i) => i.href === SUPERUSER_HREF)).toBe(false);
  });

  it("does NOT show superuser nag when ADMIN_EMAIL_ADDRESS is invalid email", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "not-an-email" });
    const items = await getSettingsNagItemsForOwner();
    expect(items.some((i) => i.href === SUPERUSER_HREF)).toBe(false);
  });

  it("does NOT show superuser nag when derived username is invalid (dots)", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "john.doe@example.com" });
    const items = await getSettingsNagItemsForOwner();
    expect(items.some((i) => i.href === SUPERUSER_HREF)).toBe(false);
  });

  it("does NOT show superuser nag when superuser_choice is 'self-managed'", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "admin@example.com" });
    settings.setForTest({ superuser_choice: "self-managed" });
    const items = await getSettingsNagItemsForOwner();
    expect(items.some((i) => i.href === SUPERUSER_HREF)).toBe(false);
  });

  it("does NOT show superuser nag when superuser_choice is 'enabled'", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "admin@example.com" });
    settings.setForTest({ superuser_choice: "enabled" });
    const items = await getSettingsNagItemsForOwner();
    expect(items.some((i) => i.href === SUPERUSER_HREF)).toBe(false);
  });

  it("does NOT show superuser nag when derived username exists AND is activated (has wrapped_data_key)", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "admin@example.com" });
    settings.setForTest({ superuser_choice: "" });
    const { createUser } = await import("#db/users.ts");
    const { hashPassword } = await import("#crypto/hashing.ts");
    const pw = await hashPassword("test");
    // Hand-crafted stored wrap — test fixture cast.
    await createUser("admin", pw, "some-wrapped-key" as WrappedKey, "owner");
    const items = await getSettingsNagItemsForOwner();
    expect(items.some((i) => i.href === SUPERUSER_HREF)).toBe(false);
  });

  it("shows superuser nag when derived username exists but is NOT activated (null wrapped_data_key)", async () => {
    using _env = withEnv({ ADMIN_EMAIL_ADDRESS: "admin@example.com" });
    settings.setForTest({ superuser_choice: "" });
    const { createUser } = await import("#db/users.ts");
    await createUser("admin", "", null, "owner");
    const items = await getSettingsNagItemsForOwner();
    expect(items.some((i) => i.href === SUPERUSER_HREF)).toBe(true);
  });
});
