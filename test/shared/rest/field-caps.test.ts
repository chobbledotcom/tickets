import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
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
  it("give a name and a sealed text the input limit, an explicit maxLength its own, and other kinds none", () => {
    expect([
      fieldCapOrNull(NAME_FIELD),
      fieldCapOrNull(PATH_FIELD),
      fieldCapOrNull({ key: "text", kind: "text", maxLength: 9 }),
      fieldCapOrNull({ key: "text", kind: "text" }),
      fieldCapOrNull({ key: "notes", kind: "privateText", markdown: true }),
      fieldCapOrNull({ key: "months", kind: "count", max: 24 }),
      fieldCapOrNull({ key: "limit", kind: "optionalCount", max: 50 }),
    ]).toEqual([MAX_INPUT_LENGTH, MAX_INPUT_LENGTH, 9, null, null, null, null]);
  });

  it("accept a name inside or at the input limit", () => {
    for (const name of ["Holiday", "x".repeat(MAX_INPUT_LENGTH)]) {
      expect(fieldsTooLongErrorOrNull([NAME_FIELD], { name })).toBeNull();
    }
  });

  it("refuse a name past the input limit with the shared message", () => {
    expect(
      fieldsTooLongErrorOrNull([NAME_FIELD], {
        name: "x".repeat(MAX_INPUT_LENGTH + 1),
      }),
    ).toBe(`Name must be ${MAX_INPUT_LENGTH} characters or fewer`);
  });

  it("name the first field past its cap by its own label", () => {
    expect(
      fieldsTooLongErrorOrNull([NAME_FIELD, PATH_FIELD], {
        name: "Fits",
        path: "x".repeat(MAX_INPUT_LENGTH + 1),
      }),
    ).toBe(`From page must be ${MAX_INPUT_LENGTH} characters or fewer`);
  });

  it("skip a field the write leaves out, a value that is not text, and a field with no cap", () => {
    expect(
      fieldsTooLongErrorOrNull(
        [NAME_FIELD, PATH_FIELD, { key: "body", kind: "text" }],
        { body: "x".repeat(MAX_INPUT_LENGTH + 1), path: null },
      ),
    ).toBeNull();
  });

  it("throw for a capped field with no label to name", () => {
    expect(() =>
      fieldsTooLongErrorOrNull([{ key: "name", kind: "name" }], {
        name: "Fits",
      }),
    ).toThrow("The field name has a length cap but no label");
  });

  it("every admin API text and privateText field declares an explicit maxLength", () => {
    const uncapped = Object.entries(ADMIN_API_RESOURCES).flatMap(
      ([resource, entry]) =>
        "fields" in entry
          ? entry.fields.flatMap((field) => {
              const spec = field as {
                key: string;
                kind: string;
                maxLength?: number;
              };
              return (spec.kind === "text" || spec.kind === "privateText") &&
                spec.maxLength === undefined
                ? [`${resource}.${spec.key}`]
                : [];
            })
          : [],
    );
    expect(uncapped).toEqual([]);
  });
});
