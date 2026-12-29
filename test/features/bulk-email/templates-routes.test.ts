import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { getTemplateSubjectOrNull } from "#db/email-templates.ts";
import { records } from "#db/record-table.ts";
import { emailTemplateRecord } from "#features/bulk-email/template-record.ts";
import {
  seedDraft,
  seedTemplate,
} from "#test/integration/server/bulk-email/helpers.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { withRsaDecryptCount } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminGet, withTestSession } from "#test-utils/session.ts";

describeWithEnv("server bulk email > templates", { db: true }, () => {
  describe("template subject reads", () => {
    it("getTemplateSubjectOrNull opens the subject of the template it names", async () => {
      const id = await seedTemplate("Hello subject", "Hello body");
      expect(await withTestSession(() => getTemplateSubjectOrNull(id))).toEqual(
        { id, subject: "Hello subject" },
      );
    });

    it("getTemplateSubjectOrNull returns null for an unknown id", async () => {
      expect(await getTemplateSubjectOrNull(9999)).toBeNull();
    });

    it("records.email_templates.delete removes the row", async () => {
      const doomed = await seedTemplate("bye-subject", "bye-body");
      const kept = await seedTemplate("stay-subject", "stay-body");

      await records.email_templates.remove(doomed);

      expect(
        await withTestSession(() =>
          Promise.all([
            getTemplateSubjectOrNull(doomed),
            getTemplateSubjectOrNull(kept),
          ]),
        ),
      ).toEqual([null, { id: kept, subject: "stay-subject" }]);
    });
  });

  describe("email templates", () => {
    it("opens only the selected body and only for a valid recipient", async () => {
      using clock = new FakeTime();
      await adminGet("/admin/emails");
      const first = await seedTemplate("First subject", "First body");
      await seedTemplate("Second subject", "Second body");
      // The save reads each template back. Let those decryptions expire.
      clock.tick(61_000);
      const path = `/admin/emails?template=${first}`;
      const missing = await withRsaDecryptCount(() =>
        adminGet(`${path}&attendee=gone`),
      );
      expect(missing.result.status).toBe(404);
      expect(missing.rsaDecryptCount).toBe(0);

      const loaded = await withRsaDecryptCount(() => adminGet(path));
      expect(loaded.rsaDecryptCount).toBe(3);
      const html = await expectHtmlResponse(
        loaded.result,
        200,
        "Load a template",
        "First subject",
        "Second subject",
        "First body",
      );
      expect(html.indexOf("Second subject")).toBeLessThan(
        html.indexOf("First subject"),
      );
      expect(html).not.toContain("Second body");
    });

    it("?template=N pre-fills subject and body from the template", async () => {
      const id = await seedTemplate("Pre-fill Subject", "Pre-fill body");
      const html = await (
        await adminGet(`/admin/emails?audience=active&template=${id}`)
      ).text();
      expectIncludesAll(html, [
        "Pre-fill Subject",
        "Pre-fill body",
        // A template carries no marketing flag, so the box starts unticked
        // and the owner opts in deliberately.
        'name="marketing"',
      ]);
      assert(!html.includes('name="marketing" checked'));
      assert(!html.includes('checked name="marketing"'));
    });

    it("keeps the saved draft when the selected template is gone", async () => {
      await seedDraft({
        body: "Saved text",
        marketing: true,
        subject: "Saved title",
        target: { audience: "active", kind: "audience" },
      });
      await expectHtmlResponse(
        await adminGet("/admin/emails?audience=active&template=9999"),
        200,
        'value="Saved title"',
        "Saved text",
        'checked name="marketing"',
      );
    });

    it("?template=N keeps the saved draft's marketing flag while overriding subject and body", async () => {
      const id = await seedTemplate("Template Subject", "Template body");
      await seedDraft({
        body: "Draft body",
        marketing: true,
        subject: "Draft subject",
        target: { audience: "active", kind: "audience" },
      });
      const html = await (
        await adminGet(`/admin/emails?audience=active&template=${id}`)
      ).text();
      // The template's content replaces the draft's…
      expectIncludesAll(html, [
        "Template Subject",
        "Template body",
        // …but the marketing flag is carried over from the saved draft.
        'checked name="marketing" type="checkbox" value="1"',
      ]);
    });
  });

  describe("record declaration", () => {
    const input = { body: "<p>Body</p>", subject: "Welcome" };

    it("declares no collection read of its own", async () => {
      expect(await emailTemplateRecord.getAll()).toEqual([]);
    });

    it("logs the template by the subject the write saved", () => {
      expect(emailTemplateRecord.logName(input)).toBe("Welcome");
    });

    it("accepts every input its command writes", () => {
      expect(emailTemplateRecord.rule(input, null)).toEqual({
        ok: true,
        value: input,
      });
    });
  });
});
