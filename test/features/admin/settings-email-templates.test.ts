/**
 * Technical contracts for the email-template routes, beside the story
 * `@story:settings.writing-the-emails-the-site-sends`.
 *
 * The story owns the owner's journey: both templates offered by name with the
 * site's own wording showing through, writing custom wording and having it
 * kept (with form-scoped success flashes), clearing it again, and subject
 * syntax refusal.
 *
 * These own what the story does not observe directly: encryption at rest,
 * length-ceiling boundaries, html/text syntax box labels, and a crafted empty
 * POST carrying no fields at all.
 */

import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_EMAIL_TEMPLATE_LENGTH } from "#db/settings/constants.ts";
import { ALL_SETTINGS_KEYS, CONFIG_KEYS, settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import { expectFlash } from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { mockFormRequest } from "#test-utils/request.ts";
import { testCookie, testCsrfToken } from "#test-utils/session.ts";

const CONFIRMATION_PATH = "/admin/settings/email-templates/confirmation";

const NOTHING_KEPT = { html: "", subject: "", text: "" };

/** Wording no Liquid engine can read, whichever box it is typed into. */
const UNREADABLE = "{% for x in items %}unclosed";

describeWithEnv("admin email templates", { db: true }, () => {
  const postTemplateForm = async (fields: Record<string, string>) =>
    await handleRequest(
      mockFormRequest(
        CONFIRMATION_PATH,
        { ...fields, csrfToken: await testCsrfToken() },
        await testCookie(),
      ),
    );

  const storedTemplate = async (): Promise<{
    html: string;
    subject: string;
    text: string;
  }> => {
    settings.invalidateCache();
    await settings.loadKeys(ALL_SETTINGS_KEYS);
    const kept = settings.email.templateSet("confirmation");
    return { html: kept.html, subject: kept.subject, text: kept.text };
  };

  it("stores the owner's wording encrypted at rest", async () => {
    // The wording carries a business's own voice and often its addresses, so
    // it is encrypted like every other stored setting. A story cannot see
    // this: it reads what the site would send, which is the decrypted value.
    await postTemplateForm({
      html: "<b>{{ attendee.name }}</b>",
      subject: "Custom: {{ listing_names }}",
      text: "Hi {{ attendee.name }}",
    });
    await settings.loadKeys(ALL_SETTINGS_KEYS);

    for (const key of [
      CONFIG_KEYS.EMAIL_TPL_CONFIRMATION_SUBJECT,
      CONFIG_KEYS.EMAIL_TPL_CONFIRMATION_HTML,
      CONFIG_KEYS.EMAIL_TPL_CONFIRMATION_TEXT,
    ]) {
      const raw = settings.getCachedRaw(key);
      expect(raw).not.toBeNull();
      expect(raw?.startsWith("enc:1:")).toBe(true);
    }
    // Not merely prefixed: the plaintext must not be sitting there beside it.
    assert(
      !(
        settings.getCachedRaw(CONFIG_KEYS.EMAIL_TPL_CONFIRMATION_SUBJECT) ?? ""
      ).includes("listing_names"),
    );

    // And it reads back as what the owner wrote.
    expect(await storedTemplate()).toEqual({
      html: "<b>{{ attendee.name }}</b>",
      subject: "Custom: {{ listing_names }}",
      text: "Hi {{ attendee.name }}",
    });
  });

  it("refuses wording past the ceiling, and keeps nothing", async () => {
    // The boundary read from the constant the route enforces, so a changed
    // ceiling moves this test with it rather than leaving it asserting a
    // number nothing uses any more.
    const response = await postTemplateForm({
      html: "x".repeat(MAX_EMAIL_TEMPLATE_LENGTH + 1),
      subject: "",
      text: "",
    });

    expect(response.status).toBe(302);
    expectFlash(
      response,
      expect.stringContaining(
        `HTML Body must be ${MAX_EMAIL_TEMPLATE_LENGTH} characters or fewer`,
      ),
      false,
    );
    expect(await storedTemplate()).toEqual(NOTHING_KEPT);
  });

  it("accepts wording exactly at the ceiling", async () => {
    // The other side of the same boundary, so an off-by-one in the guard
    // fails here rather than silently refusing wording that should fit.
    const atTheLimit = "x".repeat(MAX_EMAIL_TEMPLATE_LENGTH);
    const response = await postTemplateForm({
      html: atTheLimit,
      subject: "",
      text: "",
    });

    expect(response.status).toBe(302);
    expect((await storedTemplate()).html).toBe(atTheLimit);
  });

  for (const box of ["html", "text"] as const) {
    it(`names the ${box} box when it holds wording the site cannot read`, async () => {
      // The story covers subject syntax refusal; these pin the html and text
      // box labels so a refusal always names the offending box.
      const response = await postTemplateForm({
        ...NOTHING_KEPT,
        [box]: UNREADABLE,
      });

      expect(response.status).toBe(302);
      expectFlash(
        response,
        expect.stringContaining(`Invalid template syntax in ${box}`),
        false,
      );
      expect(await storedTemplate()).toEqual(NOTHING_KEPT);
    });
  }

  it("treats a send carrying no fields at all as clearing the wording", async () => {
    // The form always carries all three boxes, so this send is one no browser
    // could have made. The story owns clearing them on the page.
    const response = await postTemplateForm({});

    expect(response.status).toBe(302);
    expect(await storedTemplate()).toEqual(NOTHING_KEPT);
  });
});
