/** One attendee and two invoice numbers on an isolated production schema.
 * InvoiceFlow.tla decides which observed outcomes are correct. */
import * as v from "valibot";
import { attendeeOwedSubquery } from "#accounting/projection-sql.ts";
import { encryptWithKey } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { encryptWithOwnerKey, generateKeyPair } from "#crypto/hybrid.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { execute } from "#db/client.ts";
import {
  cancelInvoiceStatement,
  createInvoiceStatement,
  type InvoiceRow,
  markOpenInvoicesPaidStatement,
} from "#db/invoices.ts";
import { records } from "#db/record-table.ts";
import { sql } from "#db/sql.ts";
import { mapSequential, once } from "#fp";
import {
  corruptOneFact,
  type ModelDataSource,
  type TlaFact,
  tlaModule,
  tlaRecords,
  tlaSet,
} from "#scripts/verify-models/data.ts";
import {
  MODEL_TIME,
  withSubscriptionDb,
} from "#scripts/verify-models/subscriptions/environment.ts";
import { invoiceBodyKey } from "#shared/invoices/seal.ts";
import {
  INVOICE_STATUSES,
  type InvoiceStatus,
  InvoiceStatusSchema,
} from "#shared/invoices/status.ts";
import { requireValue } from "#shared/required-value.ts";

const ATTENDEE_ID = 7;
const SLOTS = [1, 2] as const;
const STATUSES = ["absent", ...INVOICE_STATUSES] as const;
type Slot = (typeof SLOTS)[number];
type SlotStatus = (typeof STATUSES)[number];
type State = { slot: Slot; status: SlotStatus; other: SlotStatus };
type Attempt = {
  kind: "cancel" | "create" | "settle";
  expectedAmount: number;
  payment: number;
};

/* jscpd:ignore-start -- static data, not code */
const fields = {
  accepted: "Bool",
  expectedAmount: "Int",
  kind: "Str",
  liveAmount: "Int",
  otherAfter: "Str",
  otherBefore: "Str",
  slot: "Int",
  statusAfter: "Str",
  statusBefore: "Str",
} as const;
/* jscpd:ignore-end */
type InvoiceAttempt = TlaFact<typeof fields>;

/** Keep the draft token distinct from both stored tokens. A taken number
 * must refuse the draft even if no token index conflicts. */
const sealedRow = async (publicKey: string, token: string, id: Slot) => ({
  attendeeId: ATTENDEE_ID,
  body: await encryptWithKey("Example bill", await invoiceBodyKey(token)),
  created: MODEL_TIME,
  id,
  shareToken: await encryptWithOwnerKey(token, publicKey),
  shareTokenIndex: await hmacHash(token),
});

type Fixture = {
  draft: Omit<InvoiceRow, "status">;
  existing: Record<Slot, Omit<InvoiceRow, "status">>;
  piiBlob: OwnerKeyEncrypted;
};

const fixture = async (): Promise<Fixture> => {
  const { publicKey } = await generateKeyPair();
  const piiBlob = await encryptWithOwnerKey("{}", publicKey);
  await execute(sql`INSERT INTO attendees (id, created, pii_blob)
    VALUES (${ATTENDEE_ID}, ${MODEL_TIME}, ${piiBlob})`);
  await execute(sql`INSERT INTO transfers
    (source_type, source_id, dest_type, dest_id, amount, occurred_at, recorded_at, reference, event_group, kind)
    VALUES ('attendee', ${String(ATTENDEE_ID)}, 'revenue', '12', 3, 1, 1, 'bill', 'order', 'sale'),
           ('external', 'world', 'attendee', ${String(ATTENDEE_ID)}, 1, 2, 2, 'receipt', 'order', 'payment')`);
  return {
    draft: await sealedRow(publicKey, "draft", 1),
    existing: {
      1: await sealedRow(publicKey, "first", 1),
      2: await sealedRow(publicKey, "second", 2),
    },
    piiBlob,
  };
};

const otherSlot = (slot: Slot): Slot => (slot === 1 ? 2 : 1);

/** Reset both numbers before each attempt. Only the example sale and
 * payment contribute to the balance, so their difference is an independent
 * check on the account projection in the production statements. */
const prepare = async (
  { existing }: Fixture,
  { slot, status, other }: State,
  payment: number,
): Promise<number> => {
  await execute(sql`DELETE FROM invoices`);
  const seed = async (id: Slot, value: SlotStatus) => {
    if (value === "absent") return;
    await execute(
      await records.invoices.insertStatement({
        ...existing[id],
        status: value,
      }),
    );
  };
  await seed(slot, status);
  await seed(otherSlot(slot), other);
  await execute(
    sql`UPDATE transfers SET amount = ${payment} WHERE reference = 'receipt'`,
  );
  const { rows } = await execute(sql`SELECT sale.amount - payment.amount AS due
    FROM transfers AS sale JOIN transfers AS payment ON payment.reference = 'receipt'
    WHERE sale.reference = 'bill'`);
  const pair = requireValue(rows[0], "The invoice ledger pair is absent.");
  return v.parse(v.number(), pair.due);
};

const storedStatuses = async (): Promise<
  ReadonlyMap<number, InvoiceStatus>
> => {
  const { rows } = await execute(sql`SELECT id, status FROM invoices`);
  return new Map(
    rows.map(
      (row) =>
        [Number(row.id), v.parse(InvoiceStatusSchema, row.status)] as const,
    ),
  );
};

/** A create returns its new row or none. The updates report rows affected.
 * A constraint error is not a refusal. */
const accepted = async (
  { draft, piiBlob }: Fixture,
  id: Slot,
  { kind, expectedAmount }: Attempt,
): Promise<boolean> => {
  switch (kind) {
    case "create": {
      const statement = await createInvoiceStatement(
        { ...draft, id },
        { amountDue: expectedAmount, piiBlob },
      );
      return (await execute(statement)).rows.length === 1;
    }
    case "cancel":
      return (await execute(cancelInvoiceStatement(id))).rowsAffected === 1;
    case "settle": {
      const owed = attendeeOwedSubquery(String(ATTENDEE_ID));
      const statement = markOpenInvoicesPaidStatement(
        ATTENDEE_ID,
        owed,
        expectedAmount,
      );
      return (await execute(statement)).rowsAffected === 1;
    }
  }
};

const observe = async (
  data: Fixture,
  state: State,
  attempt: Attempt,
): Promise<InvoiceAttempt> => {
  const { slot } = state;
  const other = otherSlot(slot);
  const liveAmount = await prepare(data, state, attempt.payment);
  const before = await storedStatuses();
  const result = await accepted(data, slot, attempt);
  const after = await storedStatuses();
  return {
    accepted: result,
    expectedAmount: attempt.expectedAmount,
    kind: attempt.kind,
    liveAmount,
    otherAfter: after.get(other) ?? "absent",
    otherBefore: before.get(other) ?? "absent",
    slot,
    statusAfter: after.get(slot) ?? "absent",
    statusBefore: before.get(slot) ?? "absent",
  };
};

/** A bill for three leaves two or one after the payment. */
const balanceCases = (kind: "create" | "settle"): Attempt[] =>
  [1, 2].map((payment) => ({ expectedAmount: 2, kind, payment }));

const creates = balanceCases("create");
const firstInvoices: Attempt[] = [
  ...creates,
  ...[2, 1].map((payment) => ({
    expectedAmount: 1,
    kind: "create" as const,
    payment,
  })),
  ...[2, 0].map((expectedAmount) => ({
    expectedAmount,
    kind: "create" as const,
    payment: 3,
  })),
];
const withCancel: Attempt[] = [
  ...creates,
  { expectedAmount: 2, kind: "cancel", payment: 1 },
];
const withSettlement = [...withCancel, ...balanceCases("settle")];

/** Settlement targets the attendee. When an open invoice exists, only
 * that number can name the attempt. Otherwise both closed numbers must refuse. */
const attemptsFor = ({ status, other }: State): Attempt[] => {
  if (status === "absent") return other === "absent" ? firstInvoices : creates;
  return other === "new" ? withCancel : withSettlement;
};

/** The clean run and all controls share immutable observations, not a client. */
const invoiceFlowFacts = once(() =>
  withSubscriptionDb(async () => {
    const data = await fixture();
    const states = SLOTS.flatMap((slot) =>
      STATUSES.flatMap((status) =>
        STATUSES.filter((other) => status !== "new" || other !== "new").map(
          (other) => ({ other, slot, status }),
        ),
      ),
    );
    const cases = states.flatMap((state) =>
      attemptsFor(state).map((attempt) => ({ attempt, state })),
    );
    return mapSequential((item: (typeof cases)[number]) =>
      observe(data, item.state, item.attempt),
    )(cases);
  }),
);

const moduleFor = (attempts: readonly InvoiceAttempt[]): string =>
  tlaModule("InvoiceFlowData", [
    `InvoiceStatuses == ${tlaSet(STATUSES)}`,
    tlaRecords("Attempts", fields, attempts),
  ]);

export const invoiceFlowModelData: ModelDataSource = async () =>
  moduleFor(await invoiceFlowFacts());

/** Change only the observed outcome. The independent TLA law must reject
 * the successful write without a supplied verdict flag. */
const controlData =
  (
    kind: Attempt["kind"],
    status: SlotStatus,
    other: SlotStatus,
    liveAmount: number,
  ): ModelDataSource =>
  async () => {
    const corrupted = corruptOneFact(
      await invoiceFlowFacts(),
      (fact) =>
        fact.kind === kind &&
        fact.slot === 1 &&
        !fact.accepted &&
        fact.statusBefore === status &&
        fact.otherBefore === other &&
        fact.expectedAmount === 2 &&
        fact.liveAmount === liveAmount,
      `No refused ${kind} on ${status} beside ${other} with balance ${liveAmount}.`,
      (fact) => ({ ...fact, accepted: true, statusAfter: "new" }),
    );
    return moduleFor(corrupted);
  };

export const secondOpenInvoiceData = controlData("create", "absent", "new", 2);
export const reopenedInvoiceData = controlData(
  "cancel",
  "cancelled",
  "absent",
  2,
);
export const staleInvoiceData = controlData("create", "absent", "absent", 1);
export const takenInvoiceData = controlData("create", "paid", "absent", 2);
