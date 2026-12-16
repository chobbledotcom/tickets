/**
 * The bulk-email template record. The codec seals its subject and body under
 * the owner key. Its read opens the subject for the delete page.
 */

import { getTemplateSubjectOrNull } from "#db/email-templates.ts";
import { records } from "#db/record-table.ts";
import {
  defineRecord,
  type Missing,
  type RecordShapeOf,
  type Written,
} from "#shared/rest/record.ts";
import { deleteIfPresent } from "#shared/rest/record-command.ts";

export type EmailTemplateRow = { id: number; subject: string };
export type EmailTemplateInput = { body: string; subject: string };

/** The verdict of one template write: the row it wrote, or not-found when an
 *  update named no row. */
const writtenTemplate = (
  row: EmailTemplateRow | null,
): Written<EmailTemplateRow> | Missing =>
  row === null
    ? { kind: "not-found" }
    : { kind: "written", row: { id: row.id, subject: row.subject } };

/** The columns of one template write. */
const templateColumns = ({ body, subject }: EmailTemplateInput) => ({
  body,
  subject,
});

export const emailTemplateRecord = defineRecord<
  RecordShapeOf<EmailTemplateRow, EmailTemplateInput>
>()({
  activityName: "Template",
  getAll: () => Promise.resolve([]),
  load: getTemplateSubjectOrNull,
  logName: (input) => input.subject,
  nameLabel: "bulk_email.name_label",
  nameOf: (template) => template.subject,
  surface: { deleteDestination: "emailTemplateDelete", list: "emails" },
  write: {
    create: async (input) =>
      writtenTemplate(
        await records.email_templates.insert(templateColumns(input)),
      ),
    remove: (id) =>
      deleteIfPresent(id, {
        // single-assignment-ignore: deletes email template row from database table
        destroy: () => records.email_templates.delete(id),
        load: getTemplateSubjectOrNull,
      }),
    update: async (id, input) =>
      writtenTemplate(
        await records.email_templates.update(id, templateColumns(input)),
      ),
  },
});
