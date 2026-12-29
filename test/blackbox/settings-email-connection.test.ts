import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { boxText } from "#test/blackbox/settings.ts";
import { expectRedirectWithFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { racedBy } from "#test-utils/record-queries.ts";
import { adminGet, postFormAs, testCookie } from "#test-utils/session.ts";
import {
  seedEmailSettings,
  storedEmailSettings,
  withEmailKeyWriteFailure,
} from "#test-utils/settings.ts";

const PAGE = "/admin/settings/emails";
const RESULT = `${PAGE}?form=settings-email#settings-email`;
const EXPECTED_KEY_MESSAGE = "Enter an API key for this email provider.";
const STALE_MESSAGE = "Settings changed. Reload the page and try again.";
const ORIGINAL = {
  apiKey: "original-key",
  from: "first@example.com",
  provider: "resend",
};
const REPLACEMENT = {
  emailApiKey: "replacement-key",
  emailFromAddress: "second@example.com",
  emailProvider: "postmark",
};

const formVersion = async () =>
  boxText(await (await adminGet(PAGE)).text(), "settingsVersion");

const postConnection = async (fields: TestFormValues) =>
  postFormAs("/admin/settings/email", await testCookie(), fields);

const expectRefusal = (message: string) =>
  expectRedirectWithFlash(RESULT, message, false);

const expectSaved = expectRedirectWithFlash(RESULT, "Email settings updated");

describeWithEnv("blackbox > email connection", { db: true }, () => {
  it("refuses to connect without a new key and does not change the settings version", async () => {
    const version = await formVersion();
    expectRefusal(EXPECTED_KEY_MESSAGE)(
      await postConnection({
        emailProvider: "resend",
        settingsVersion: version,
      }),
    );
    expect(await formVersion()).toBe(version);
  });

  for (const [keyChoice, emailApiKey] of [
    ["blank", ""],
    ["masked", MASK_SENTINEL],
  ] as const) {
    it(`keeps a ${keyChoice} key only for the current provider`, async () => {
      await seedEmailSettings(ORIGINAL);
      const settingsVersion = await formVersion();
      const fields = { ...REPLACEMENT, emailApiKey, settingsVersion };
      expectRefusal(EXPECTED_KEY_MESSAGE)(await postConnection(fields));
      expect(await storedEmailSettings()).toEqual(ORIGINAL);
      expect(await formVersion()).toBe(settingsVersion);

      expectSaved(
        await postConnection({ ...fields, emailProvider: ORIGINAL.provider }),
      );
      expect(await storedEmailSettings()).toEqual({
        ...ORIGINAL,
        from: REPLACEMENT.emailFromAddress,
      });
      expect(await formVersion()).toBe(String(Number(settingsVersion) + 1));
    });
  }

  it("rolls back the provider and version when the key write fails", async () => {
    await seedEmailSettings(ORIGINAL);
    const settingsVersion = await formVersion();
    await withEmailKeyWriteFailure(() =>
      expect(
        postConnection({ ...REPLACEMENT, settingsVersion }),
      ).rejects.toThrow("email key write failed"),
    );
    expect(await storedEmailSettings()).toEqual(ORIGINAL);
    expect(await formVersion()).toBe(settingsVersion);
  });

  it("refuses a version that changes just before the save reaches its transaction", async () => {
    await seedEmailSettings(ORIGINAL);
    const settingsVersion = await formVersion();
    const winner = {
      ...ORIGINAL,
      apiKey: "another-key",
      from: "other@example.com",
    };
    expectRefusal(STALE_MESSAGE)(
      await racedBy(
        () => seedEmailSettings(winner),
        () => postConnection({ ...REPLACEMENT, settingsVersion }),
      ),
    );
    expectRefusal(STALE_MESSAGE)(
      await postConnection({ emailProvider: "", settingsVersion }),
    );
    expect(await storedEmailSettings()).toEqual(winner);
  });

  it("refuses a malformed version instead of treating it as a legacy request", async () => {
    await seedEmailSettings(ORIGINAL);
    expectRefusal(STALE_MESSAGE)(
      await postConnection({ emailProvider: "", settingsVersion: "invalid" }),
    );
    expect(await storedEmailSettings()).toEqual(ORIGINAL);
  });
});
