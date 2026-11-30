/**
 * The subject reads of the email templates.
 *
 * The codec seals the subject and body under the owner key, the same key that
 * seals bulk_email_draft in settings. A read opens only the columns that it
 * picks, so a subject read never opens a body.
 */

import { readOneRow, readRows } from "#db/read.ts";
import { desc, named } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";

/** Every template subject, newest first (the compose page list). */
export const getTemplateSubjects = () =>
  readRows(
    from(tables.email_templates)
      .orderBy(() => [desc(named<number>("emailTemplate.id"))])
      .pick("id", "subject"),
  );

/** The subject of one template, or null when it is gone. A delete of a
 *  template that another admin deleted first finds none. */
export const getTemplateSubjectOrNull = (id: number) =>
  readOneRow(from(tables.email_templates).where({ id }).pick("id", "subject"));
