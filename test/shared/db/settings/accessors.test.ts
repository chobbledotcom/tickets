import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  boolUpdate,
  ENCRYPTED_KEY_SET,
  generatedAccessors,
  PLAINTEXT_KEY_SET,
  rawUpdate,
  timestampUpdate,
} from "#db/settings/accessors.ts";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describe("db > settings accessors getters", () => {
  test("reads the generated getter from the snapshot at read time", () => {
    settings.setForTest({ sms_gateway_base_url: "https://gw.example" });
    try {
      expect(generatedAccessors.getters.smsGatewayBaseUrl).toBe(
        "https://gw.example",
      );
      settings.setForTest({ sms_gateway_base_url: "https://other.example" });

      // The getter reads at read time. A frozen copy would keep the first
      // value here.
      expect(generatedAccessors.getters.smsGatewayBaseUrl).toBe(
        "https://other.example",
      );
    } finally {
      settings.clearTestOverrides();
    }
  });

  test("keeps every generated getter on its own snapshot field", () => {
    settings.setForTest({ business_email: "owner@example.com" });
    try {
      expect(generatedAccessors.getters.businessEmail).toBe(
        "owner@example.com",
      );
    } finally {
      settings.clearTestOverrides();
    }
  });

  test("splits the registry keys into encrypted and plaintext sets", () => {
    expect(ENCRYPTED_KEY_SET.has(CONFIG_KEYS.BUSINESS_EMAIL)).toBe(true);
    expect(PLAINTEXT_KEY_SET.has(CONFIG_KEYS.SMS_GATEWAY_BASE_URL)).toBe(true);
    expect(ENCRYPTED_KEY_SET.has(CONFIG_KEYS.SMS_GATEWAY_BASE_URL)).toBe(false);
  });

  test("gives a readOnly accessor no updater", () => {
    expect(
      Object.hasOwn(generatedAccessors.getters, "supportFormLastSubmitted"),
    ).toBe(true);
    expect(
      Object.hasOwn(generatedAccessors.updaters, "supportFormLastSubmitted"),
    ).toBe(false);
  });

  test("names a switch or a choice accessor from its config key", () => {
    settings.setForTest({
      calendar_feeds_group_by: "listings",
      welcome_enabled: true,
    });
    try {
      expect(generatedAccessors.getters.calendarFeedsGroupBy).toBe("listings");
      expect(generatedAccessors.getters.welcomeEnabled).toBe(true);
    } finally {
      settings.clearTestOverrides();
    }
  });

  test("gives a read-only switch a getter and no updater", () => {
    expect(
      Object.hasOwn(generatedAccessors.getters, "customCssBunnyFonts"),
    ).toBe(true);
    expect(
      Object.hasOwn(generatedAccessors.updaters, "customCssBunnyFonts"),
    ).toBe(false);
  });

  test("gives a switch that another namespace owns no accessor", () => {
    expect(Object.hasOwn(generatedAccessors.getters, "squareSandbox")).toBe(
      false,
    );
    expect(Object.hasOwn(generatedAccessors.updaters, "squareSandbox")).toBe(
      false,
    );
  });
});

describeWithEnv(
  "db > settings accessors updaters",
  { db: true, encryptionKey: true },
  () => {
    test("an encrypted updater stores ciphertext and mirrors the plaintext", async () => {
      await generatedAccessors.updaters.businessEmail("owner@example.com");

      const storedAtRest = settings.getCachedRaw(CONFIG_KEYS.BUSINESS_EMAIL);
      expect(storedAtRest).not.toBeNull();
      expect(storedAtRest).not.toBe("owner@example.com");
      expect(settings.businessEmail).toBe("owner@example.com");
    });

    test("a plaintext updater stores the value verbatim", async () => {
      await generatedAccessors.updaters.smsGatewayBaseUrl("https://gw.example");

      expect(settings.getCachedRaw(CONFIG_KEYS.SMS_GATEWAY_BASE_URL)).toBe(
        "https://gw.example",
      );
      expect(settings.smsGatewayBaseUrl).toBe("https://gw.example");
    });

    test("a raw update writes the given string and mirrors it", async () => {
      await rawUpdate(CONFIG_KEYS.SMS_GATEWAY_BASE_URL)("https://raw.example");

      expect(settings.getCachedRaw(CONFIG_KEYS.SMS_GATEWAY_BASE_URL)).toBe(
        "https://raw.example",
      );
      expect(settings.smsGatewayBaseUrl).toBe("https://raw.example");
    });

    test("a boolean update stores the strings the row holds", async () => {
      const setShowPublicApi = boolUpdate(CONFIG_KEYS.SHOW_PUBLIC_API);

      await setShowPublicApi(true);
      expect(settings.getCachedRaw(CONFIG_KEYS.SHOW_PUBLIC_API)).toBe("true");
      expect(settings.showPublicApi).toBe(true);

      await setShowPublicApi(false);
      expect(settings.getCachedRaw(CONFIG_KEYS.SHOW_PUBLIC_API)).toBe("false");
      expect(settings.showPublicApi).toBe(false);
    });

    test("a timestamp update writes the current time and mirrors it", async () => {
      await timestampUpdate(CONFIG_KEYS.SUPPORT_FORM_LAST_SUBMITTED)();

      const stored = settings.getCachedRaw(
        CONFIG_KEYS.SUPPORT_FORM_LAST_SUBMITTED,
      );
      expect(stored).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(settings.supportFormLastSubmitted).toBe(stored);
    });

    test("a generated choice updater stores the value and mirrors it", async () => {
      await generatedAccessors.updaters.listingMode("image");

      expect(settings.getCachedRaw(CONFIG_KEYS.LISTING_MODE)).toBe("image");
      expect(settings.listingMode).toBe("image");
    });

    test("a generated switch updater stores the word the row holds", async () => {
      await generatedAccessors.updaters.reviewsEnabled(true);

      expect(settings.getCachedRaw(CONFIG_KEYS.REVIEWS_ENABLED)).toBe("true");
      expect(settings.reviewsEnabled).toBe(true);
    });
  },
);
