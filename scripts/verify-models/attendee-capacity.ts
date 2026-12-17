/** The attendee capacity machine: one atomic attendee edit batch over one
 *  attendee's lines, on two representative slots. Every fact comes from the
 *  production statements run against a seeded in-memory copy of the slots: a
 *  line's fit is its own capacity-checked write landing, and a batch's commit
 *  is the real edit batch surviving its guards. A slip in the statements
 *  shows up as a corrupted fact the checker rejects. The model does not
 *  encode SQL text. */

import type { DesiredListingLine } from "#db/attendee-types.ts";
import {
  buildAttendeeEditBatch,
  isUnchangedLine,
  lineKeyFromBooking,
  lineStatementFor,
} from "#db/attendees/atomic-update.ts";
import type { StoredBooking } from "#db/attendees/booking-review.ts";
import { notNullGuardFailureAt } from "#db/query.ts";
import { withCleanup } from "#scripts/cleanup.ts";
import {
  type BatchFact,
  batchTlaSchema,
  type LineFact,
  lineTlaSchema,
  type ServiceFact,
  serviceTlaSchema,
} from "#scripts/verify-models/attendee-capacity-facts.ts";
import {
  ATTENDEE_ID,
  bookingRow,
  existingKeyMap,
  observedBatch,
  quantityOn,
  type Scenario,
  SLOT_IDS,
  type SlotName,
  seededClient,
  storedTotals,
} from "#scripts/verify-models/attendee-capacity-seed.ts";
import {
  customerWithoutLines,
  serviceEdits,
} from "#scripts/verify-models/attendee-capacity-service.ts";
import {
  corruptOneFact,
  type ModelDataSource,
  tlaModule,
  tlaRecords,
} from "#scripts/verify-models/data.ts";
import { outcomeOf } from "#scripts/verify-models/subscriptions/environment.ts";

/** The two representative slots' fixed caps: the checker constants. */
const QuantityOne = 3;
const QuantityTwo = 2;

/** The scenario slot a listing id books. */
const slotName = (listingId: number): SlotName =>
  listingId === SLOT_IDS.one ? "one" : "two";

/** One desired line on a slot. An existing line carries the key production
 *  derives from the stored row's slot identity; a new line carries the empty
 *  key production uses for a newly-added line. Two lines on one slot book
 *  through two package paths: production reads two same-path lines on a slot
 *  as one duplicate slot and refuses the edit before its batch. */
const line = (
  slot: SlotName,
  quantity: number,
  existing: boolean,
  path: 0 | 1 = 0,
): DesiredListingLine => {
  const draft: DesiredListingLine = {
    date: null,
    durationDays: 1,
    exists: existing,
    key: "",
    listingId: SLOT_IDS[slot],
    quantity,
  };
  // A package path is part of the row's slot identity. A plain line books
  // without one, the way the form sends it, and production resolves the
  // absence to 0. The key names the row through its final slot identity.
  const withPath = path === 0 ? draft : { ...draft, packageGroupId: path };
  return existing
    ? { ...withPath, key: lineKeyFromBooking(bookingRow(withPath)) }
    : withPath;
};

/** The edit kind of one desired line, classified the way production
 *  classifies it: a new line inserts, an unchanged line preserves, a changed
 *  line updates. */
const kindOf = (
  row: DesiredListingLine,
  existingByKey: ReadonlyMap<string, StoredBooking>,
): LineFact["kind"] => {
  if (!row.exists) return "insert";
  return isUnchangedLine(row, existingByKey) ? "preserve" : "update";
};

/** The production capacity decision for one line: the line's own write, run
 *  against a fresh seeded copy of the slots. A capacity-checked write that
 *  lands fits; a zero-row write is the refusal. A preserve's unconditional
 *  update always lands. A delete is a line's absence, so it never becomes a
 *  fact. */
const fitsFor = async (
  scenario: Scenario,
  row: DesiredListingLine,
): Promise<boolean> => {
  const client = await seededClient(scenario);
  try {
    const { statement } = lineStatementFor(
      row,
      ATTENDEE_ID,
      existingKeyMap(scenario),
      false,
    );
    const result = await client.execute(statement);
    return result.rowsAffected === 1;
  } finally {
    client.close();
  }
};

/** Read the same database on each side of the write, including a refusal. */
const batchFactFor = async (scenario: Scenario): Promise<BatchFact> => {
  const existingByKey = existingKeyMap(scenario);
  const preserveOnly = scenario.desired.every((row) =>
    isUnchangedLine(row, existingByKey),
  );
  const client = await seededClient(scenario);
  return await withCleanup(async () => {
    const before = await storedTotals(client);
    const writes = buildAttendeeEditBatch(
      ATTENDEE_ID,
      scenario.desired,
      existingByKey,
      { allowOverbook: false, removedLineAnswers: "refuse" },
    );
    const commits = await outcomeOf(async () => {
      await client.batch(writes, "write");
      return true;
    }, [[notNullGuardFailureAt("listing_attendees.listing_id"), false]]);
    const after = await storedTotals(client);
    return observedBatch(
      scenario.tag,
      commits,
      before,
      after,
      false,
      preserveOnly,
    );
  }, [() => client.close()]);
};

/** One scenario's lines and batch fact. */
const factsFor = async (
  scenario: Scenario,
): Promise<{ batch: BatchFact; lines: LineFact[] }> => {
  const existingByKey = existingKeyMap(scenario);
  const lines: LineFact[] = await Promise.all(
    scenario.desired.map(async (row) => ({
      batch: scenario.tag,
      fits: await fitsFor(scenario, row),
      kind: kindOf(row, existingByKey),
      listing: slotName(row.listingId),
      quantity: row.quantity,
    })),
  );
  return { batch: await batchFactFor(scenario), lines };
};

/** One scenario over the two representative slots. Every scenario edits the
 *  same two listings, so the caps are the fixed checker constants. */
const scenario = (
  tag: string,
  booked: Record<SlotName, number>,
  existing: DesiredListingLine[],
  desired: DesiredListingLine[],
): Scenario => ({
  active: { one: true, two: true },
  booked,
  caps: { one: QuantityOne, two: QuantityTwo },
  desired,
  existing,
  tag,
});

/** One scenario where the attendee already holds the given lines and no
 *  other attendee books the slots, so the booked totals equal the hold. With
 *  `deactivatesListingOne`, listing one is seeded inactive, so the scenario
 *  shows an unchanged preserve surviving a deactivated listing. */
const editingHeld = (
  tag: string,
  existing: DesiredListingLine[],
  desired: DesiredListingLine[],
  deactivatesListingOne = false,
): Scenario => ({
  ...scenario(
    tag,
    {
      one: quantityOn(existing, "one"),
      two: quantityOn(existing, "two"),
    },
    existing,
    desired,
  ),
  active: { one: !deactivatesListingOne, two: true },
});

/** The attendee holds one line on each slot: the start of the two scenarios
 *  that edit both slots. */
const bothSlotsHeld = [line("one", 1, true), line("two", 1, true)];

const twoInserts = [line("two", 1, false), line("one", 2, false)];

const SCENARIOS: readonly Scenario[] = [
  // A create: the attendee commits one new line on slot one.
  editingHeld("create", [], [line("one", 2, false)]),
  // An unchanged preserve only: no capacity check, so it always commits.
  editingHeld("preserve-only", [line("one", 1, true)], [line("one", 1, true)]),
  // The same preserve on a deactivated listing: the unconditional update
  // must not be stranded, so the batch still commits.
  editingHeld(
    "preserve-inactive",
    [line("one", 1, true)],
    [line("one", 1, true)],
    true,
  ),
  // An update that grows the line but still fits the cap.
  editingHeld("edit-increase", [line("one", 1, true)], [line("one", 2, true)]),
  // An update past the cap: other attendees already hold two places.
  scenario(
    "edit-refused",
    { one: 3, two: 0 },
    [line("one", 1, true)],
    [line("one", 3, true)],
  ),
  // An insert past the cap, beside an unchanged preserve. Nothing of the
  // batch commits.
  editingHeld(
    "insert-refused",
    [line("one", 1, true)],
    [line("one", 1, true), line("one", 3, false, 1)],
  ),
  // An earlier fitting insert on slot two, then a later refused insert on
  // slot one. The refusal must refuse the whole batch, earlier line included.
  scenario("partial-basis", { one: 2, two: 0 }, [], twoInserts),
  // A full edit: a preserve, an update, and a new insert all fit. The
  // preserve holds the slot-one row booked through the package, and the new
  // insert joins it on the plain path.
  editingHeld(
    "multi-line-commit",
    [line("one", 1, true, 1), line("two", 1, true)],
    [line("one", 1, true, 1), line("two", 2, true), line("one", 1, false)],
  ),
  // A removal: omitting a line deletes it, and deletes carry no capacity
  // condition.
  editingHeld("delete-line", bothSlotsHeld, [line("one", 1, true)]),
  // A zero-quantity line demands no places, so it lands on a full slot.
  scenario("zero-qty-insert", { one: 3, two: 0 }, [], [line("one", 0, false)]),
];

type ProofFacts = {
  batches: readonly BatchFact[];
  lines: readonly LineFact[];
  services: readonly ServiceFact[];
};

/** A service edit calls the real caller with its date and revision guard.
 * Customer and service edits share both slot limits. */
const proofFacts = async (
  fault?: "empty-customer" | "early-guard",
): Promise<ProofFacts> => {
  const facts = await Promise.all(SCENARIOS.map(factsFor));
  const empty = await customerWithoutLines(
    editingHeld("empty-desired", [line("one", 1, true)], []),
    fault === "empty-customer",
  );
  const edits = await serviceEdits(
    editingHeld("release", bothSlotsHeld, []),
    editingHeld("add", [], twoInserts),
    fault === "early-guard",
  );
  return {
    batches: [
      empty,
      ...facts.map(({ batch }) => batch),
      ...edits.map(({ batch }) => batch),
    ],
    lines: facts.flatMap(({ lines }) => lines),
    services: edits.map(({ service }) => service),
  };
};

const moduleFor = (facts: ProofFacts): string =>
  tlaModule("AttendeeCapacityData", [
    `QuantityOne == ${QuantityOne}`,
    `QuantityTwo == ${QuantityTwo}`,
    tlaRecords("LineFacts", lineTlaSchema, facts.lines),
    tlaRecords("BatchFacts", batchTlaSchema, facts.batches),
    tlaRecords("ServiceFacts", serviceTlaSchema, facts.services),
  ]);

const dataFor =
  (fault?: Parameters<typeof proofFacts>[0]): ModelDataSource =>
  async () =>
    moduleFor(await proofFacts(fault));

export const attendeeCapacityModelData = dataFor();

const extraInsert =
  (commits: boolean, slot: SlotName) => (batch: BatchFact) => ({
    ...batch,
    commits,
    lineCountAfter: batch.lineCountBefore + 1,
    ...(slot === "one"
      ? { slot1AfterTotal: batch.slot1BeforeTotal + 3 }
      : { slot2AfterTotal: batch.slot2BeforeTotal + 1 }),
  });

/** Model the insert that escaped its guard. Its quantity adds to the real
 * pre-write total, not the total of a hypothetical successful edit. */
export const overfillInsertData: ModelDataSource = async () => {
  const facts = await proofFacts();
  const tag = "insert-refused";
  const lines = corruptOneFact(
    facts.lines,
    (fact) => fact.batch === tag && fact.kind === "insert",
    "Missing refused insert.",
    (fact) => ({ ...fact, fits: true }),
  );
  const batches = changeBatch(facts, tag, extraInsert(true, "one"));
  return moduleFor({ ...facts, batches, lines });
};

const changeBatch = (
  facts: ProofFacts,
  tag: string,
  change: (batch: BatchFact) => BatchFact,
) =>
  corruptOneFact(
    facts.batches,
    (fact) => fact.batch === tag,
    `Missing batch ${tag}.`,
    change,
  );

/** Only the first insert survives. One control reports success and the other
 * reports a refusal, so the checker must check both sides of the boundary. */
const partialData =
  (tag: string, commits: boolean): ModelDataSource =>
  async () => {
    const facts = await proofFacts();
    const batches = changeBatch(facts, tag, extraInsert(commits, "two"));
    return moduleFor({ ...facts, batches });
  };

export const partialCommitData = partialData("partial-basis", true);
export const lostRollbackData = partialData("capacity", false);

/** Give the service exception to the customer caller. */
export const emptyCustomerData = dataFor("empty-customer");

/** Run the real check, but let another save intervene before the writes. */
export const earlyGuardData = dataFor("early-guard");

/** Lose just the service date after a successful release. */
export const lostServiceDateData: ModelDataSource = async () => {
  const facts = await proofFacts();
  const services = corruptOneFact(
    facts.services,
    (fact) => fact.batch === "release",
    "Missing service release.",
    (fact) => ({ ...fact, afterDate: fact.beforeDate }),
  );
  return moduleFor({ ...facts, services });
};
