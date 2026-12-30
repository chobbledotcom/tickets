/** Owner-run rebuild of payment rows written before blind indexes existed.
 *
 * Old releases stored an encrypted provider payment reference with no blind
 * index or provider tag. The refund authority therefore refuses those
 * attendees. This rebuild gives each row the same identity as a modern write.
 * The owner's key opens the reference, the stated provider tags that row, and
 * both are written back.
 *
 * A site can change provider, so one page can span several and the row never
 * says which. The owner states one per row, and an unstated row fails the run.
 * It contacts no payment provider and moves no money. */

import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { provenancePointerStatement } from "#db/attendees/payment-provenance.ts";
import { decryptPiiBlob } from "#db/attendees/pii.ts";
import { sealedContactsOf } from "#db/attendees/reads.ts";
import { executeBatchWithResults, queryAllPrimary } from "#db/client.ts";
import {
  knownPart,
  primaryPageRows,
  projectPart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { totalRowsAffected } from "#db/on-tx.ts";
import {
  type IndexedPaymentReferenceSource,
  loadRowPaymentReference,
  type StoredPaymentReference,
  storePaymentReference,
} from "#db/payment-reference-store.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
  typedSql,
} from "#db/sql.ts";
import { update } from "#db/write.ts";
import { compact, mapSequential, requiredMapValue } from "#fp";
import {
  type PaymentReference,
  type TaggedPaymentReference,
  taggedPaymentReference,
} from "#payment/provider-reference.ts";
import { loadByUniqueIds } from "#shared/fp-records.ts";
import { requireValue } from "#shared/required-value.ts";
import type { PaymentProviderType } from "#types";

/** How many rows one rebuild run rewrites. The owner presses the button again
 * until nothing remains, so a large site stays inside one request budget. */
const REBUILD_PAGE_SIZE = 50;

/** The rows a rebuild can touch: attendee-bearing rows that still hold a
 * payment reference with no blind index beside it. A rebuilt row leaves this
 * predicate, so every run naturally takes the next unrepaired page. */
const LEGACY_ROW_PREDICATE = sql`
       payment_reference != ''
       AND payment_reference_index = ''
       AND attendee_id IS NOT NULL`;

const primaryCountPart = (
  statement: RowsStatement<{ total: number }>,
  missingMessage: string,
) =>
  projectPart(primaryPageRows(statement), (rows) =>
    Number(requireValue(rows[0], missingMessage).total),
  );

export const legacyPaymentReferenceCountPart = () =>
  primaryCountPart(
    typedSql<RowsStatement<{ total: number }>>(
      sql`SELECT COUNT(*) AS total
         FROM processed_payments
        WHERE ${LEGACY_ROW_PREDICATE}`,
    ),
    "Legacy payment reference count returned no row",
  );

/** A still-legacy row: the indexed-source shape with its attendee linkage,
 * its index still blank. */
type LegacyPaymentReferenceRow = IndexedPaymentReferenceSource & {
  attendee_id: number;
  processed_at: string;
};

const LEGACY_PAGE_STATEMENT = typedSql<
  RowsStatement<LegacyPaymentReferenceRow>
>(
  sql`SELECT attendee_id, payment_reference, payment_reference_index,
             payment_session_id, processed_at
        FROM processed_payments
       WHERE ${LEGACY_ROW_PREDICATE}
       ORDER BY processed_at, payment_session_id
       LIMIT ${REBUILD_PAGE_SIZE}`,
);

const loadLegacyPaymentReferencePage = (): Promise<
  LegacyPaymentReferenceRow[]
> => queryAllPrimary<LegacyPaymentReferenceRow>(LEGACY_PAGE_STATEMENT);

/** The provider each row takes: the one it already names, or the one the
 * owner stated for that row. An untagged row with no stated provider fails the
 * run - one page's answer never becomes another row's answer. */
const tagFor = (
  row: LegacyPaymentReferenceRow,
  payment: PaymentReference,
  providers: StatedPaymentProviders,
): TaggedPaymentReference => {
  if (payment.kind === "tagged") {
    return payment;
  }
  const stated = providers.get(row.payment_session_id);
  if (stated === undefined) {
    throw new Error(
      `Rebuild has no stated provider for payment session ${row.payment_session_id}`,
    );
  }
  return taggedPaymentReference(stated, payment.reference);
};

/** The stored identity one legacy row needs: its tagged reference, encrypted
 * for the owner key, beside its blind index. */
const rebuiltReferenceStorage = async (
  row: LegacyPaymentReferenceRow,
  providers: StatedPaymentProviders,
  privateKey: CryptoKey,
): Promise<{ payment: PaymentReference; stored: StoredPaymentReference }> => {
  const payment = await loadRowPaymentReference(row, privateKey);
  return {
    payment,
    stored: await storePaymentReference(tagFor(row, payment, providers)),
  };
};

/** The payment id inside each attendee's PII blob, keyed by attendee id, or
 * "" where the blob carries none. This is the id the refund path compares a
 * reference set against, so it is the only payment a provenance pointer can
 * name. One read covers the page: a per-row query spends the run's whole
 * subrequest allowance. */
const attendeePiiPaymentIds = (
  rows: readonly LegacyPaymentReferenceRow[],
  privateKey: CryptoKey,
): Promise<ReadonlyMap<number, string>> =>
  loadByUniqueIds(
    rows.map((row) => row.attendee_id),
    async (attendeeIds) => {
      const blobs = await queryAllPrimary<{
        id: number;
        piiBlob: OwnerKeyEncrypted | "";
      }>(sealedContactsOf(attendeeIds));
      return new Map(
        await Promise.all(
          blobs.map(
            async (row): Promise<[number, string]> => [
              row.id,
              row.piiBlob === ""
                ? ""
                : (
                    await decryptPiiBlob(row.piiBlob, privateKey, {
                      paidListing: true,
                    })
                  ).payment_id,
            ],
          ),
        ),
      );
    },
  );

/** The rows the next run rewrites, read for the owner to state a
 * provider against. The page is the one the run takes, so a provider is never
 * chosen for a row the run will not touch. */
export const legacyPaymentReferencePagePart = (privateKey: CryptoKey) =>
  projectPart(primaryPageRows(LEGACY_PAGE_STATEMENT), (rows) =>
    Promise.all(
      rows.map(async (row) => {
        const payment = await loadRowPaymentReference(row, privateKey);
        return {
          alreadyTagged: payment.kind === "tagged",
          paymentSessionId: row.payment_session_id,
          processedAt: row.processed_at,
          reference: payment.reference,
        };
      }),
    ),
  );

export const legacyPaymentReferencePage = (
  privateKey: CryptoKey,
): Promise<LegacyPaymentReferencePreview[]> =>
  readPart(legacyPaymentReferencePagePart(privateKey));

/** Give one row the modern reference write: the encrypted tag beside its
 * index. The guard prevents a replayed or concurrent rebuild from overwriting
 * a row another path already indexed. */
const referenceWrite = (
  sessionId: string,
  stored: StoredPaymentReference,
): SqlStatement =>
  update(tables.processed_payments, {
    paymentReference: stored.encrypted,
    paymentReferenceIndex: stored.index,
  }).where({ paymentReferenceIndex: "", paymentSessionId: sessionId });

/** The provider the owner states for each row, keyed by payment session id.
 * A row that already names its provider needs no entry. */
export type StatedPaymentProviders = ReadonlyMap<string, PaymentProviderType>;

export type LegacyPaymentReferencePreview = {
  /** The row's reference already names its provider, so none is needed. */
  readonly alreadyTagged: boolean;
  readonly paymentSessionId: string;
  readonly processedAt: string;
  /** The provider's own id for the charge, in the clear. */
  readonly reference: string;
};

export type RebuiltLegacyReferences = {
  /** Rows whose reference write landed in this run. */
  readonly rebuilt: number;
  /** Legacy rows still waiting, counted after this run's writes. */
  readonly remaining: number;
  /** Attendees on this page left holding no provenance pointer, so they still
   * cannot be refunded here. */
  readonly unqualifiedAttendees: number;
};

/** How many of the page's attendees still hold no provenance pointer. Read
 * after the batch instead of counted in the loop. Several rows can belong to
 * one attendee, and an attendee already pointed by earlier work was never
 * unqualified. */
const unqualifiedAttendeesCountPart = (attendeeIds: readonly number[]) =>
  attendeeIds.length === 0
    ? knownPart(0)
    : primaryCountPart(
        typedSql<RowsStatement<{ total: number }>>(
          sql`SELECT COUNT(*) AS total
             FROM attendees
            WHERE id IN (${sqlList(attendeeIds)})
              AND (pii_payment_session_id IS NULL OR pii_payment_session_id = '')`,
        ),
        "Unqualified attendee count returned no row",
      );

/** Rebuild one bounded page of legacy payment rows, oldest first. Returns the
 * rebuilt count, how many rows still wait, and how many of the page's
 * attendees remain unqualified. An empty page reports all three as zero. The
 * page commits as one batch. A row that fails decryption or lacks a stated
 * provider fails the run loudly and leaves every row unchanged. */
export const rebuildLegacyPaymentReferences = async (
  providers: StatedPaymentProviders,
  privateKey: CryptoKey,
): Promise<RebuiltLegacyReferences> => {
  const rows = await loadLegacyPaymentReferencePage();
  const piiPaymentIds = await attendeePiiPaymentIds(rows, privateKey);
  const prepared = await mapSequential(
    async (row: LegacyPaymentReferenceRow) => {
      const { payment, stored } = await rebuiltReferenceStorage(
        row,
        providers,
        privateKey,
      );
      const piiPaymentId = requiredMapValue(piiPaymentIds, row.attendee_id);
      return {
        provenanceWrite:
          payment.reference === piiPaymentId
            ? provenancePointerStatement(row.payment_session_id)
            : null,
        referenceWrite: referenceWrite(row.payment_session_id, stored),
      };
    },
  )(rows);
  const referenceWrites = prepared.map((item) => item.referenceWrite);
  const provenanceWrites = compact(
    prepared.map((item) => item.provenanceWrite),
  );
  // Every reference write precedes every provenance write, so the provenance
  // subquery of each row sees that row's new index.
  const results =
    referenceWrites.length > 0
      ? await executeBatchWithResults([...referenceWrites, ...provenanceWrites])
      : [];
  const rebuilt = totalRowsAffected(results.slice(0, referenceWrites.length));
  const { remaining, unqualifiedAttendees } = await readPage({
    remaining: legacyPaymentReferenceCountPart(),
    unqualifiedAttendees: unqualifiedAttendeesCountPart([
      ...new Set(rows.map((row) => row.attendee_id)),
    ]),
  });
  return { rebuilt, remaining, unqualifiedAttendees };
};
