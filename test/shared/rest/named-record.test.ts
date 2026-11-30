/**
 * A named record fills its display name, log name, and confirmation column
 * from the row's `name`, and caps that name on every write.
 */

import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import type { IdNameInput, IdNameRow } from "#test-utils/rest-fixtures.ts";

describe("the named record", () => {
  const record = defineNamedRowRecord<RecordShapeOf<IdNameRow, IdNameInput>>()({
    activityName: "Widget",
    surface: "holidays",
  });

  test("names the row, the log line, and the confirmation column by name", () => {
    expect(record.nameField).toBe("name");
    expect(record.logName({ name: "Logged" })).toBe("Logged");
    expect(record.nameOf({ id: 1, name: "Shown" })).toBe("Shown");
    expect(record.activityName).toBe("Widget");
  });

  test("caps the name by the name field when it declares no field list", async () => {
    expect(record.fields).toEqual([
      { key: "name", kind: "name", label: "common.name" },
    ]);
    expect(
      await record.create({ name: "x".repeat(MAX_INPUT_LENGTH + 1) }),
    ).toEqual({
      kind: "refused",
      message: `Name must be ${MAX_INPUT_LENGTH} characters or fewer`,
    });
  });

  test("keeps the field list it declares", () => {
    const fields = [
      { key: "name", kind: "name", label: "fields.holiday.name" },
    ] as const;
    const declared = defineNamedRowRecord<
      RecordShapeOf<IdNameRow, IdNameInput>
    >()({ activityName: "Widget", fields, surface: "holidays" });
    expect(declared.fields).toBe(fields);
  });
});
