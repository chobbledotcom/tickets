// test-groups: run-alone
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  earlyGuardData,
  emptyCustomerData,
  lostRollbackData,
  lostServiceDateData,
} from "#scripts/verify-models/attendee-capacity.ts";
import { tlaSchemaOf } from "#scripts/verify-models/data.ts";
import { records } from "#test-utils/tla-data.ts";
import { cleanFacts, registeredModel } from "./registered-model.ts";

const { data: attendeeCapacityModelData, controls } =
  registeredModel("AttendeeCapacity");
const [overfill, partial] = controls;

type Fact = Record<string, string | boolean | number>;

/** One line fact, named by field: the batch, its slot, the line's quantity,
 *  its edit kind, and the production capacity decision. */
const line = (
  batch: string,
  fits: boolean,
  kind: string,
  listing: string,
  quantity: number,
): Fact => ({ batch, fits, kind, listing, quantity });

/** One batch fact, named by field: the slot totals and line count after the
 *  batch, whether it commits, and whether it holds only preserves. */
const batch = (
  batch: string,
  commits: boolean,
  lineCountAfter: number,
  preserveOnly: boolean,
  slot1AfterTotal: number,
  slot2AfterTotal: number,
  [lineCountBefore, slot1BeforeTotal, slot2BeforeTotal]: [
    number,
    number,
    number,
  ],
  service = false,
): Fact => ({
  batch,
  commits,
  lineCountAfter,
  lineCountBefore,
  preserveOnly,
  service,
  slot1AfterTotal,
  slot1BeforeTotal,
  slot2AfterTotal,
  slot2BeforeTotal,
});

const [facts, setFacts] = cleanFacts<{
  data: string;
  batches: Fact[];
  lines: Fact[];
  services: Fact[];
}>("attendee capacity");

const service = (name: string, samples = facts().services) =>
  samples.find((fact) => fact.batch === name);

describe("attendee capacity checker data", () => {
  beforeAll(async () => {
    const data = await attendeeCapacityModelData();
    setFacts({
      batches: records(data, "BatchFacts"),
      data,
      lines: records(data, "LineFacts"),
      services: records(data, "ServiceFacts"),
    });
  });

  it("carries the production slot quantities as the checker constants", () => {
    const { data } = facts();
    expect(data).toContain("QuantityOne == 3");
    expect(data).toContain("QuantityTwo == 2");
  });

  it("names the data module the runner writes it to", () => {
    const { data } = facts();
    // The runner writes the data to AttendeeCapacityData.tla, and the
    // checker requires the module inside to carry the file's name.
    expect(data).toContain("---- MODULE AttendeeCapacityData ----");
  });

  it("records the production outputs for every line", () => {
    const { lines } = facts();
    // A create: one new line fits an empty slot.
    expect(lines).toContainEqual(line("create", true, "insert", "one", 2));
    // An unchanged preserve: no capacity check, so it always fits.
    expect(lines).toContainEqual(
      line("preserve-only", true, "preserve", "one", 1),
    );
    // The same preserve on a deactivated listing: the unconditional update
    // is not stranded, so it still fits.
    expect(lines).toContainEqual(
      line("preserve-inactive", true, "preserve", "one", 1),
    );
    // An update that grows the line but still fits the cap.
    expect(lines).toContainEqual(
      line("edit-increase", true, "update", "one", 2),
    );
    // An update past the cap, where other attendees already hold two places.
    expect(lines).toContainEqual(
      line("edit-refused", false, "update", "one", 3),
    );
    // A refused insert past the cap, beside its unchanged preserve.
    expect(lines).toContainEqual(
      line("insert-refused", false, "insert", "one", 3),
    );
    // An earlier insert that fits, and a later insert the capacity refuses.
    expect(lines).toContainEqual(
      line("partial-basis", true, "insert", "two", 1),
    );
    expect(lines).toContainEqual(
      line("partial-basis", false, "insert", "one", 2),
    );
    // A full edit: a preserve, an update, and a new insert all fit.
    expect(lines).toContainEqual(
      line("multi-line-commit", true, "preserve", "one", 1),
    );
    expect(lines).toContainEqual(
      line("multi-line-commit", true, "update", "two", 2),
    );
    expect(lines).toContainEqual(
      line("multi-line-commit", true, "insert", "one", 1),
    );
    // A zero-quantity line demands no places, so it fits a full slot.
    expect(lines).toContainEqual(
      line("zero-qty-insert", true, "insert", "one", 0),
    );
  });

  it("reads the customer rows and totals even when the edit fails", () => {
    const { batches } = facts();
    // A create commits one line on an empty slot.
    expect(batches).toContainEqual(
      batch("create", true, 1, false, 2, 0, [0, 0, 0]),
    );
    // A preserve-only batch never refuses.
    expect(batches).toContainEqual(
      batch("preserve-only", true, 1, true, 1, 0, [1, 1, 0]),
    );
    // A preserve on a deactivated listing still commits: the unconditional
    // update is not stranded by the capacity condition's active check.
    expect(batches).toContainEqual(
      batch("preserve-inactive", true, 1, true, 1, 0, [1, 1, 0]),
    );
    // A fitting update commits, and a refused update does not.
    expect(batches).toContainEqual(
      batch("edit-increase", true, 1, false, 2, 0, [1, 1, 0]),
    );
    expect(batches).toContainEqual(
      batch("edit-refused", false, 1, false, 3, 0, [1, 3, 0]),
    );
    // A refused insert rolls the whole batch back.
    expect(batches).toContainEqual(
      batch("insert-refused", false, 1, false, 1, 0, [1, 1, 0]),
    );
    // A later refused line takes an earlier fitting line back with it.
    expect(batches).toContainEqual(
      batch("partial-basis", false, 0, false, 2, 0, [0, 2, 0]),
    );
    // A full edit commits all three lines.
    expect(batches).toContainEqual(
      batch("multi-line-commit", true, 3, false, 2, 2, [2, 1, 1]),
    );
    // Omitting a line deletes it, and the kept line preserves.
    expect(batches).toContainEqual(
      batch("delete-line", true, 1, true, 1, 0, [2, 1, 1]),
    );
    // A zero-quantity line commits on a full slot without pushing it over.
    expect(batches).toContainEqual(
      batch("zero-qty-insert", true, 1, false, 3, 0, [0, 3, 0]),
    );
    expect(batches).toContainEqual(
      batch("empty-desired", false, 1, false, 1, 0, [1, 1, 0]),
    );
  });

  it("accepts a service event with no holds and writes the new date", () => {
    const { batches } = facts();
    expect(batches).toContainEqual(
      batch("release", true, 0, false, 0, 0, [2, 1, 1], true),
    );
    expect(batches).toContainEqual(
      batch("add", true, 2, false, 2, 1, [0, 0, 0], true),
    );
    for (const name of ["release", "add"]) {
      expect(service(name)).toMatchObject({
        afterDate: "2026-04-03",
        afterExists: true,
        afterName: "Draft",
        beforeDate: "2026-04-01",
        keptBlob: false,
        outcome: "saved",
        sameBlobAtWrite: true,
        sameRevisionAtWrite: true,
      });
    }
  });

  it("refuses an old edit after a change to the holds, date or whole event", () => {
    for (const [name, date, one, two, winner] of [
      ["holds", "2026-04-01", 2, 1, "Original"],
      ["date", "2026-04-02", 1, 1, "Original"],
      ["changed", "2026-04-02", 0, 2, "Winner"],
    ] as const) {
      expect(service(name)).toMatchObject({
        afterDate: date,
        afterName: winner,
        afterOne: one,
        afterTwo: two,
        keptBlob: true,
        outcome: "stale",
        sameBlobAtWrite: name !== "changed",
        sameRevisionAtWrite: false,
      });
    }
  });

  it("detects fresh ciphertext even after a no-op save or a return to the same details", () => {
    for (const name of ["no-op", "aba"]) {
      expect(service(name)).toMatchObject({
        afterDate: "2026-04-01",
        afterName: "Original",
        afterOne: 1,
        afterTwo: 1,
        keptBlob: true,
        outcome: "stale",
        sameBlobAtWrite: false,
        sameRevisionAtWrite: true,
      });
    }
  });

  it("leaves a deleted event absent and releases both places", () => {
    expect(service("deleted")).toMatchObject({
      afterExists: false,
      beforeExists: false,
      outcome: "deleted",
    });
    expect(facts().batches).toContainEqual(
      batch("deleted", false, 0, false, 0, 0, [0, 0, 0], true),
    );
  });

  it("keeps the competing places but rolls back the earlier insert and event details", () => {
    expect(facts().batches).toContainEqual(
      batch("capacity", false, 0, false, 2, 0, [0, 2, 0], true),
    );
    expect(service("capacity")).toMatchObject({
      afterDate: "2026-04-01",
      afterName: "Original",
      afterOne: 0,
      afterTwo: 0,
      keptBlob: true,
      outcome: "capacity",
      requestOne: 2,
      requestTwo: 1,
      sameBlobAtWrite: true,
      sameRevisionAtWrite: true,
    });
  });

  it("reports the stale save before the late capacity loss can mask it", () => {
    expect(service("stale-full")).toMatchObject({
      afterName: "Original",
      keptBlob: true,
      outcome: "stale",
      requestOne: 2,
      sameBlobAtWrite: false,
      sameRevisionAtWrite: true,
    });
    expect(facts().batches).toContainEqual(
      batch("stale-full", false, 0, false, 2, 0, [0, 2, 0], true),
    );
  });

  it("the overfill control lets the refused insert land", async () => {
    const data = await overfill.data();
    const lines = records(data, "LineFacts") as Fact[];
    const batches = records(data, "BatchFacts") as Fact[];
    // The one refused insert now fits, so the batch commits past the slot's
    // quantity: slot one after holds four against a cap of three.
    expect(lines).toContainEqual(
      line("insert-refused", true, "insert", "one", 3),
    );
    expect(batches).toContainEqual(
      batch("insert-refused", true, 2, false, 4, 0, [1, 1, 0]),
    );
    // Every other line and batch keeps its honest verdict.
    expect(lines).toContainEqual(
      line("edit-refused", false, "update", "one", 3),
    );
    expect(batches).toContainEqual(
      batch("partial-basis", false, 0, false, 2, 0, [0, 2, 0]),
    );
  });

  it("the partial control commits a batch with a later refused line", async () => {
    const data = await partial!.data();
    const lines = records(data, "LineFacts") as Fact[];
    const batches = records(data, "BatchFacts") as Fact[];
    // The later slot-one insert stays refused, but the batch claims to
    // commit anyway, so the earlier slot-two line survives alone: the
    // refused line's places never land, and both slots stay inside their
    // caps, so NoPartialCommit alone can reject the control.
    expect(lines).toContainEqual(
      line("partial-basis", false, "insert", "one", 2),
    );
    expect(batches).toContainEqual(
      batch("partial-basis", true, 1, false, 2, 1, [0, 2, 0]),
    );
    // The overfill batch stays refused, so only the intended control breaks.
    expect(batches).toContainEqual(
      batch("insert-refused", false, 1, false, 1, 0, [1, 1, 0]),
    );
  });

  it("the empty ticket control loses the last customer line", async () => {
    expect(records(await emptyCustomerData(), "BatchFacts")).toContainEqual(
      batch("empty-desired", true, 0, false, 0, 0, [1, 1, 0]),
    );
  });

  it("a guard outside the batch lets an old tab erase the later save", async () => {
    const data = await earlyGuardData();
    expect(service("aba", records(data, "ServiceFacts"))).toMatchObject({
      afterName: "Draft",
      keptBlob: false,
      outcome: "saved",
      sameBlobAtWrite: false,
      sameRevisionAtWrite: true,
    });
    expect(records(data, "BatchFacts")).toContainEqual(
      batch("aba", true, 0, false, 0, 0, [2, 1, 1], true),
    );
  });

  it("the lost date control commits the release without the date change", async () => {
    const data = await lostServiceDateData();
    expect(service("release", records(data, "ServiceFacts"))).toMatchObject({
      afterDate: "2026-04-01",
      outcome: "saved",
      requestDate: "2026-04-03",
    });
  });

  it("the rollback control leaves a fitting insert behind after a refusal", async () => {
    const data = await lostRollbackData();
    expect(records(data, "BatchFacts")).toContainEqual(
      batch("capacity", false, 1, false, 2, 1, [0, 2, 0], true),
    );
  });
});

describe("the checker type note derivation", () => {
  it("stops on a field type with no checker note", () => {
    // A field type outside the table has no checker note. The derivation
    // stops instead of writing a wrong note the checker set would trust.
    expect(() => tlaSchemaOf(v.object({ tags: v.array(v.string()) }))).toThrow(
      "No checker type note for field type array.",
    );
  });
});
