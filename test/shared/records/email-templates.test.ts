import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { decryptWithOwnerKey } from "#crypto/hybrid.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { execute, queryAll } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  type EmailTemplateInput,
  emailTemplateRecord,
} from "#shared/records/email-templates.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { writtenRow } from "#test-utils/record-commands.ts";
import { describeRecord } from "#test-utils/record-labels.ts";
import { withTestSession } from "#test-utils/session.ts";

/** The stored columns of one template, as the database holds them. */
type StoredTemplate = {
  body: OwnerKeyEncrypted;
  id: number;
  subject: OwnerKeyEncrypted;
};

/** Every stored template, opened with the owner key the way an admin reads
 *  it. The read is plain SQL, so it proves what the database holds. */
const storedTemplates = () =>
  withTestSession(async () => {
    const key = await requireRequestPrivateKey();
    const rows = await queryAll<StoredTemplate>(
      sql`SELECT id, subject, body FROM email_templates ORDER BY id`,
    );
    return Promise.all(
      rows.map(async (row) => ({
        body: await decryptWithOwnerKey(row.body, key),
        id: row.id,
        subject: await decryptWithOwnerKey(row.subject, key),
      })),
    );
  });

const createTemplate = (subject: string, body: string) =>
  withTestSession(() =>
    writtenRow(emailTemplateRecord.create({ body, subject })),
  );

const updateTemplate = (id: number, input: EmailTemplateInput) =>
  withTestSession(() => emailTemplateRecord.update(id, input));

const removeTemplate = (id: number) =>
  withTestSession(() => emailTemplateRecord.remove(id));

describeRecord(emailTemplateRecord, "Template", "Template subject", () => {
  test("lists no templates through the record", async () => {
    await createTemplate("Hello", "Body");

    expect(await emailTemplateRecord.getAll()).toEqual([]);
  });

  test("creates a sealed template and answers its subject", async () => {
    expect(await createTemplate("Hello", "Welcome aboard")).toEqual({
      id: 1,
      subject: "Hello",
    });
    expect(await storedTemplates()).toEqual([
      { body: "Welcome aboard", id: 1, subject: "Hello" },
    ]);
  });

  test("updates the template it names in place", async () => {
    await createTemplate("Keep", "Kept body");
    const second = await createTemplate("Old", "Old body");

    expect(
      await updateTemplate(second.id, { body: "New body", subject: "New" }),
    ).toEqual({ kind: "written", row: { id: second.id, subject: "New" } });
    expect(await storedTemplates()).toEqual([
      { body: "Kept body", id: 1, subject: "Keep" },
      { body: "New body", id: second.id, subject: "New" },
    ]);
  });

  test("updates a template stored under id 0 in place", async () => {
    await createTemplate("Old", "Old body");
    await execute(sql`UPDATE email_templates SET id = 0 WHERE id = 1`);

    expect(
      await updateTemplate(0, { body: "New body", subject: "New" }),
    ).toEqual({ kind: "written", row: { id: 0, subject: "New" } });
    expect(await storedTemplates()).toEqual([
      { body: "New body", id: 0, subject: "New" },
    ]);
  });

  test("answers not-found for an update of a missing template", async () => {
    expect(await updateTemplate(99, { body: "B", subject: "S" })).toEqual({
      kind: "not-found",
    });
    expect(await storedTemplates()).toEqual([]);
  });

  test("loads a template's subject for its delete page", async () => {
    const template = await createTemplate("Weekly news", "Body");

    expect(
      await withTestSession(() => emailTemplateRecord.load(template.id)),
    ).toEqual({ id: template.id, subject: "Weekly news" });
    expect(await withTestSession(() => emailTemplateRecord.load(99))).toBe(
      null,
    );
  });

  test("names a template by its subject", () => {
    expect(emailTemplateRecord.nameOf({ id: 1, subject: "Weekly" })).toBe(
      "Weekly",
    );
    expect(emailTemplateRecord.logName({ body: "B", subject: "Monthly" })).toBe(
      "Monthly",
    );
  });

  test("deletes a template it holds and answers not-found after", async () => {
    const template = await createTemplate("Gone soon", "Body");

    expect(await removeTemplate(template.id)).toEqual({ kind: "deleted" });
    expect(await storedTemplates()).toEqual([]);
    expect(await removeTemplate(template.id)).toEqual({ kind: "not-found" });
  });
});
