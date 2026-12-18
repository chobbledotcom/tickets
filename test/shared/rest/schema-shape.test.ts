import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { schemaShape } from "#shared/rest/schema-shape.ts";

describe("schema shape", () => {
  it("lists accepted object fields in declaration order", () => {
    expect(
      schemaShape(
        v.object({
          name: v.string(),
          removed: v.optional(v.never()),
          seats: v.optional(v.number()),
        }),
      ),
    ).toEqual({
      entries: {
        name: { kind: "string" },
        seats: { kind: "optional", of: { kind: "number" } },
      },
      kind: "object",
    });
  });

  it("keeps an optional wrapper and a nullable wrapper", () => {
    expect(schemaShape(v.optional(v.string()))).toEqual({
      kind: "optional",
      of: { kind: "string" },
    });
    expect(schemaShape(v.nullable(v.boolean()))).toEqual({
      kind: "nullable",
      of: { kind: "boolean" },
    });
  });

  it("reads an array item, strict objects, literals, and a picklist's options", () => {
    expect(schemaShape(v.array(v.object({ id: v.number() })))).toEqual({
      item: { entries: { id: { kind: "number" } }, kind: "object" },
      kind: "array",
    });
    expect(
      schemaShape(v.strictObject({ kind: v.literal("transfer_hold") })),
    ).toEqual({
      entries: { kind: { kind: "picklist", options: ["transfer_hold"] } },
      kind: "object",
    });
    expect(schemaShape(v.picklist(["standard", "daily"]))).toEqual({
      kind: "picklist",
      options: ["standard", "daily"],
    });
  });

  it("reads integer pipes with numeric bounds across nested pipes", () => {
    expect(schemaShape(v.pipe(v.number(), v.integer(), v.minValue(1)))).toEqual(
      { kind: "whole_number", min: 1 },
    );
    expect(
      schemaShape(v.pipe(v.number(), v.safeInteger(), v.minValue(0))),
    ).toEqual({ kind: "whole_number", min: 0 });
    expect(
      schemaShape(
        v.pipe(
          v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
          v.minValue(2),
        ),
      ),
    ).toEqual({ kind: "whole_number", min: 2 });
    expect(
      schemaShape(
        v.pipe(v.number(), v.safeInteger(), v.minValue(5), v.minValue(2)),
      ),
    ).toEqual({ kind: "whole_number", min: 5 });
    expect(
      schemaShape(
        v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(5)),
      ),
    ).toEqual({ kind: "whole_number_range", max: 5, min: 1 });
    expect(
      schemaShape(
        v.pipe(
          v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
          v.maxValue(10),
          v.maxValue(5),
        ),
      ),
    ).toEqual({ kind: "whole_number_range", max: 5, min: 1 });
    expect(schemaShape(v.pipe(v.number(), v.integer()))).toEqual({
      kind: "number",
    });
    expect(schemaShape(v.pipe(v.number(), v.integer(), v.maxValue(5)))).toEqual(
      { kind: "number" },
    );
    expect(schemaShape(v.pipe(v.number(), v.minValue(1)))).toEqual({
      kind: "number",
    });
  });

  it("keeps the valibot type of a schema it cannot name", () => {
    expect(schemaShape(v.date())).toEqual({ kind: "unknown", type: "date" });
  });
});
