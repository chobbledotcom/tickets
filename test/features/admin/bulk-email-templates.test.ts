/**
 * Bulk-email template saves and deletes: the routes in
 * bulk-email-templates.ts.
 */

import { assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { sql, sqlCommas } from "#db/sql.ts";
import { MAX_EMAIL_TEMPLATES } from "#shared/limits.ts";
import { seedTemplate } from "#test/integration/server/bulk-email/helpers.ts";
import {
  expectFlash,
  expectFormError,
} from "#test-utils/assertions/redirect.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtmlResponse,
  expectIncludesAll,
  expectSeeOther,
  expectStatus,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

const TEMPLATES_PATH = "/admin/emails/templates";

/** Posts the save form with the fields every save sends, plus `fields`. */
const postTemplate = async (fields: TestFormValues): Promise<Response> =>
  (
    await adminFormPost(TEMPLATES_PATH, {
      audience: "active",
      body: "Body",
      subject: "Subject",
      ...fields,
    })
  ).response;

/** Seeds a template with the subject "To delete", then posts the delete form
 * with `typed` as the confirmation. */
const postDeleteConfirm = async (
  typed: string,
): Promise<{ id: number; response: Response }> => {
  const id = await seedTemplate("To delete", "Body");
  const { response } = await adminFormPost(`${TEMPLATES_PATH}/${id}/delete`, {
    confirmIdentifier: typed,
  });
  return { id, response };
};

const refusedSaves: {
  name: string;
  fields: TestFormValues;
  message: string;
  status: number;
}[] = [
  {
    fields: { body: "Template body", subject: "" },
    message: "Subject is required",
    name: "rejects an empty subject",
    status: 422,
  },
  {
    fields: { templateId: "9999", updateExisting: "1" },
    message: "That template no longer exists.",
    name: "update returns 404 for missing template",
    status: 404,
  },
];

const unknownTemplateRequests: {
  name: string;
  send: () => Promise<Response>;
}[] = [
  {
    name: "GET /admin/emails/templates/:id/delete 404s for unknown template",
    send: () => adminGet(`${TEMPLATES_PATH}/9999/delete`),
  },
  {
    name: "POST /admin/emails/templates/:id/delete 404s for unknown template",
    send: async () =>
      (
        await adminFormPost(`${TEMPLATES_PATH}/9999/delete`, {
          confirmIdentifier: "anything",
        })
      ).response,
  },
];

describeWithEnv("bulk email templates", { db: true }, () => {
  it("POST /admin/emails/templates refuses to save when the template limit is reached", async () => {
    // The refusal page opens the saved templates, so copy a sealed row.
    const id = await seedTemplate("Saved subject", "Saved body");
    const copies = Array.from(
      { length: MAX_EMAIL_TEMPLATES - 1 },
      () => sql`(1)`,
    );
    await getDb().execute(
      sql`WITH copies AS (VALUES ${sqlCommas(copies)})
          INSERT INTO email_templates (subject, body)
          SELECT template.subject, template.body FROM email_templates AS template
          CROSS JOIN copies WHERE template.id = ${id}`,
    );
    await expectFormError(
      await postTemplate({}),
      `You've reached the limit of ${MAX_EMAIL_TEMPLATES} saved templates.`,
      409,
    );
  });

  it("POST /admin/emails/templates saves a new template and redirects", async () => {
    const response = await postTemplate({
      body: "Template body",
      subject: "Template subject",
    });
    assertStringIncludes(expectSeeOther(response), "template=");
    expectFlash(response, "Template saved.");
  });

  for (const { name, fields, message, status } of refusedSaves) {
    it(`POST /admin/emails/templates ${name}`, async () => {
      await expectFormError(await postTemplate(fields), message, status);
    });
  }

  it("POST /admin/emails/templates updates an existing template", async () => {
    const id = await seedTemplate("Old subject", "Old body");
    const response = await postTemplate({
      body: "Updated body",
      subject: "Updated subject",
      templateId: String(id),
      updateExisting: "1",
    });
    assertStringIncludes(expectSeeOther(response), `template=${id}`);
    expectFlash(response, "Template updated.");
  });

  it("GET /admin/emails/templates/:id/delete shows the confirmation page with the decrypted subject", async () => {
    const id = await seedTemplate("To delete", "Body");
    const response = await adminGet(`${TEMPLATES_PATH}/${id}/delete`);
    const html = await expectHtmlResponse(response, 200);
    expectIncludesAll(html, [
      "Delete template",
      // The subject (encrypted at rest) is decrypted to confirm against.
      "To delete",
      'name="confirmIdentifier"',
      `action="/admin/emails/templates/${id}/delete"`,
    ]);
  });

  for (const { name, send } of unknownTemplateRequests) {
    it(name, async () => {
      expectStatus(404)(await send());
    });
  }

  it("POST /admin/emails/templates/:id/delete removes the template when the subject matches", async () => {
    const { response } = await postDeleteConfirm("To delete");
    await expectFlashRedirect(
      "/admin/emails?audience=active",
      "Template deleted.",
    )(response);
  });

  it("POST /admin/emails/templates/:id/delete rejects a mismatched subject", async () => {
    const { id, response } = await postDeleteConfirm("Wrong subject");
    const html = await expectFormError(
      response,
      "Template subject does not match. Please type the exact template subject to confirm deletion.",
    );
    assertStringIncludes(html, `action="${TEMPLATES_PATH}/${id}/delete"`);
  });
});
