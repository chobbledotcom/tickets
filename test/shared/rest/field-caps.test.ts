import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  fieldCapOrNull,
  fieldsTooLongErrorOrNull,
  NAME_FIELD,
} from "#shared/rest/field-caps.ts";

const PATH_FIELD = {
  key: "path",
  kind: "sealedText",
  label: "fields.redirect.from_path",
} as const;

describe("the field caps", () => {
  test("give a name and a sealed text the input limit, an explicit max its own, and other kinds none", () => {
    expect([
      fieldCapOrNull(NAME_FIELD),
      fieldCapOrNull(PATH_FIELD),
      fieldCapOrNull({ key: "text", kind: "text", max: 9 }),
      fieldCapOrNull({ key: "text", kind: "text" }),
      fieldCapOrNull({ key: "notes", kind: "privateText", markdown: true }),
    ]).toEqual([MAX_INPUT_LENGTH, MAX_INPUT_LENGTH, 9, null, null]);
  });

  test("accept a name inside or at the input limit", () => {
    for (const name of ["Holiday", "x".repeat(MAX_INPUT_LENGTH)]) {
      expect(fieldsTooLongErrorOrNull([NAME_FIELD], { name })).toBeNull();
    }
  });

  test("refuse a name past the input limit with the shared message", () => {
    expect(
      fieldsTooLongErrorOrNull([NAME_FIELD], {
        name: "x".repeat(MAX_INPUT_LENGTH + 1),
      }),
    ).toBe(`Name must be ${MAX_INPUT_LENGTH} characters or fewer`);
  });

  test("name the first field past its cap by its own label", () => {
    expect(
      fieldsTooLongErrorOrNull([NAME_FIELD, PATH_FIELD], {
        name: "Fits",
        path: "x".repeat(MAX_INPUT_LENGTH + 1),
      }),
    ).toBe(`From page must be ${MAX_INPUT_LENGTH} characters or fewer`);
  });

  test("skip a field the write leaves out, a value that is not text, and a field with no cap", () => {
    expect(
      fieldsTooLongErrorOrNull(
        [NAME_FIELD, PATH_FIELD, { key: "body", kind: "text" }],
        { body: "x".repeat(MAX_INPUT_LENGTH + 1), path: null },
      ),
    ).toBeNull();
  });

  test("throw for a capped field with no label to name", () => {
    expect(() =>
      fieldsTooLongErrorOrNull([{ key: "name", kind: "name" }], {
        name: "Fits",
      }),
    ).toThrow("The field name has a length cap but no label");
  });
});
