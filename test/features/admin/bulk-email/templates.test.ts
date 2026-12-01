import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  getTemplateSubjectOrNull,
  getTemplateSubjects,
} from "#db/email-templates.ts";
import { records } from "#db/record-table.ts";
import { emailTemplateRecord } from "#shared/records/email-templates.ts";
import {
  seedDraft,
  seedTemplate,
} from "#test/integration/server/bulk-email/helpers.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { adminGet, withTestSession } from "#test-utils/session.ts";

describeWithEnv("server bulk email > templates", { db: true }, () => {
  describe("template subject reads", () => {
    test("getTemplateSubjectOrNull opens the subject of the template it names", async () => {
      const id = await seedTemplate("Hello subject", "Hello body");
      expect(await withTestSession(() => getTemplateSubjectOrNull(id))).toEqual(
        { id, subject: "Hello subject" },
      );
    });

    test("getTemplateSubjectOrNull returns null for an unknown id", async () => {
      expect(await getTemplateSubjectOrNull(9999)).toBeNull();
    });

    test("records.email_templates.delete removes the row", async () => {
      const doomed = await seedTemplate("bye-subject", "bye-body");
      const kept = await seedTemplate("stay-subject", "stay-body");

      await records.email_templates.delete(doomed);

      expect(
        await withTestSession(() =>
          Promise.all([
            getTemplateSubjectOrNull(doomed),
            getTemplateSubjectOrNull(kept),
          ]),
        ),
      ).toEqual([null, { id: kept, subject: "stay-subject" }]);
    });

    test("getTemplateSubjects lists every subject newest-first", async () => {
      const first = await seedTemplate("first-subject", "first-body");
      const second = await seedTemplate("second-subject", "second-body");
      expect(await withTestSession(getTemplateSubjects)).toEqual([
        { id: second, subject: "second-subject" },
        { id: first, subject: "first-subject" },
      ]);
    });
  });

  describe("email templates", () => {
    test("compose page lists saved templates", async () => {
      await seedTemplate("My Newsletter", "Hello everyone");
      const html = await (
        await adminGet("/admin/emails?audience=active")
      ).text();
      expectIncludesAll(html, ["Load a template", "My Newsletter"]);
    });

    test("?template=N pre-fills subject and body from the template", async () => {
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

    test("?template=N for an unknown id still renders the compose page", async () => {
      expectHtmlResponse(
        await adminGet("/admin/emails?audience=active&template=9999"),
        200,
      );
    });

    test("?template=N keeps the saved draft's marketing flag while overriding subject and body", async () => {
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

    test("declares no collection read of its own", async () => {
      expect(await emailTemplateRecord.getAll()).toEqual([]);
    });

    test("logs the template by the subject the write saved", () => {
      expect(emailTemplateRecord.logName(input)).toBe("Welcome");
    });

    test("accepts every input its command writes", () => {
      expect(emailTemplateRecord.rule(input, null)).toEqual({
        ok: true,
        value: input,
      });
    });
  });
});
