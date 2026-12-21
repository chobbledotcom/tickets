import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import type { App } from "#test/blackbox/driver.ts";
import {
  activityLog,
  boxText,
  loggedIn,
  pageAfter,
  redirectOf,
  refusedPage,
  type SettingsForm,
  send,
} from "#test/blackbox/settings.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** One text setting with its own form. */
interface TextSetting extends SettingsForm {
  /** The message after a save of an empty box. */
  cleared: string;
  /** The words that the page shows for the setting. */
  label: string;
  /** The message after a save of `value`. */
  saved: string;
  value: string;
}

const BUSINESS_EMAIL: TextSetting = {
  action: "/admin/settings/business-email",
  cleared: "Business email cleared",
  field: "businessEmail",
  label: t("settings.business_email"),
  page: "/admin/settings/emails",
  saved: "Business email updated",
  value: "contact@example.com",
};

const CUSTOM_CSS: TextSetting = {
  action: "/admin/settings/custom-css",
  cleared: "Custom CSS removed",
  field: "customCss",
  label: t("settings.advanced.custom_css"),
  page: "/admin/settings/appearance",
  saved: "Custom CSS updated",
  value: "body { color: red; }",
};

const SITE_FOOTER: TextSetting = {
  action: "/admin/settings/site-footer",
  cleared: t("success.site_footer_removed"),
  field: "siteFooter",
  label: t("settings.site_footer"),
  page: "/admin/settings/appearance",
  saved: t("success.site_footer_updated"),
  value: "Thank you for supporting our event!",
};

const TERMS: TextSetting = {
  action: "/admin/settings/terms",
  cleared: t("success.terms_removed"),
  field: "termsAndConditions",
  label: t("settings.terms"),
  page: "/admin/settings/terms",
  saved: t("success.terms_updated"),
  value: "By registering you agree to our listing policy.",
};

const textNow = async (app: App, setting: TextSetting): Promise<string> =>
  boxText((await app.get(setting.page)).html, setting.field);

/** The owner saves `value` and reads the message on the next page. */
const save = (
  app: App,
  setting: TextSetting,
  value: string | null,
): Promise<string> => pageAfter(app, setting, { [setting.field]: value });

for (const setting of [BUSINESS_EMAIL, CUSTOM_CSS, SITE_FOOTER, TERMS]) {
  describeWithEnv(`the setting ${setting.action}`, { db: true }, () => {
    it("the page shows the setting with an empty box", async () => {
      const app = await loggedIn();
      const page = await app.get(setting.page);
      expect(page.status).toBe(200);
      expect(page.html).toContain(setting.label);
      expect(boxText(page.html, setting.field)).toBe("");
    });

    it("a save says so, stays in the box, and shows in the activity log", async () => {
      const app = await loggedIn();
      expect(await save(app, setting, setting.value)).toContain(setting.saved);
      expect(await textNow(app, setting)).toBe(setting.value);
      expect(await activityLog(app)).toContain(setting.saved);
    });

    it("an empty box clears the saved text, and shows in the activity log", async () => {
      const app = await loggedIn();
      await save(app, setting, setting.value);
      expect(await save(app, setting, "")).toContain(setting.cleared);
      expect(await textNow(app, setting)).toBe("");
      expect(await activityLog(app)).toContain(setting.cleared);
    });
  });
}

describeWithEnv(
  "the setting texts that need their own rules",
  { db: true },
  () => {
    it("normalises Business email, refuses an invalid change and clears a blank address", async () => {
      const app = await loggedIn();
      await save(app, BUSINESS_EMAIL, BUSINESS_EMAIL.value);
      await save(app, BUSINESS_EMAIL, "  Test@Example.Com  ");
      expect(await textNow(app, BUSINESS_EMAIL)).toBe("test@example.com");
      const sent = await send(app, BUSINESS_EMAIL, {
        [BUSINESS_EMAIL.field]: "not-an-email",
      });
      expect(refusedPage(sent).html).toContain(t("fields.validation.email"));
      expect(await textNow(app, BUSINESS_EMAIL)).toBe("test@example.com");
      expect(await save(app, BUSINESS_EMAIL, "   ")).toContain(
        BUSINESS_EMAIL.cleared,
      );
      expect(await textNow(app, BUSINESS_EMAIL)).toBe("");
    });

    it("terms sent with no box at all are cleared", async () => {
      const app = await loggedIn();
      await save(app, TERMS, TERMS.value);
      expect(await save(app, TERMS, null)).toContain(TERMS.cleared);
      expect(await textNow(app, TERMS)).toBe("");
    });

    it("the site footer and terms show their formatting help", async () => {
      const app = await loggedIn();
      const appearance = await app.get("/admin/settings/appearance");
      const terms = await app.get("/admin/settings/terms");
      const help = t("common.formatting_help");
      expect(
        (appearance.html + terms.html).split(help).length - 1,
      ).toBeGreaterThanOrEqual(2);
    });

    describe("the policy for Bunny's fonts follows the saved CSS", () => {
      const fontsAllowed = async (app: App): Promise<boolean> => {
        const policy = (await app.get("/")).headers.get(
          "content-security-policy",
        );
        if (policy === null) throw new Error("The page sends no policy.");
        return policy.includes("https://fonts.bunny.net");
      };

      it("CSS that loads Bunny's fonts allows them, and other CSS does not", async () => {
        const app = await loggedIn();
        expect(await fontsAllowed(app)).toBe(false);

        redirectOf(
          await send(app, CUSTOM_CSS, {
            customCss: "@import url(https://fonts.bunny.net/css?family=aleo);",
          }),
        );
        expect(await fontsAllowed(app)).toBe(true);

        await save(app, CUSTOM_CSS, CUSTOM_CSS.value);
        expect(await fontsAllowed(app)).toBe(false);

        redirectOf(
          await send(app, CUSTOM_CSS, {
            customCss: "@import url(https://fonts.bunny.net/css?family=aleo);",
          }),
        );
        await save(app, CUSTOM_CSS, "");
        expect(await fontsAllowed(app)).toBe(false);
      });
    });
  },
);
