import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { projectPageRows } from "#db/fill-together.ts";
import { readOneRow } from "#db/read.ts";
import { desc, equal, valued, when } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { openForAdmin } from "#features/external-sources/sealing.ts";

/** Keep the text sealed until the compose page accepts the recipient.
 * A direct column pick opens it as soon as the batch returns. */
export const composeTemplatesPart = (selectedId: number | null) => {
  const statement = from(tables.email_templates)
    .orderBy((row) => [desc(row.id)])
    .select((row) => ({
      body:
        selectedId === null
          ? valued<null>(sql`NULL`)
          : when<OwnerKeyEncrypted | null>(
              [[equal(row.id, selectedId), row.body]],
              null,
            ),
      id: row.id,
      subject: valued<OwnerKeyEncrypted>(sql`${row.subject}`),
    }));
  return projectPageRows(
    statement,
    (rows) => async () =>
      Promise.all(
        rows.map(async ({ id, subject, body }) => ({
          body: body === null ? null : await openForAdmin(body),
          id,
          subject: await openForAdmin(subject),
        })),
      ),
  );
};

/** The subject of one template, or null when it is gone. A delete of a
 *  template that another admin deleted first finds none. */
export const getTemplateSubjectOrNull = (id: number) =>
  readOneRow(from(tables.email_templates).where({ id }).pick("id", "subject"));
