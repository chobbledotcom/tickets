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

  it("reads an array item and a picklist's options", () => {
    expect(schemaShape(v.array(v.object({ id: v.number() })))).toEqual({
      item: { entries: { id: { kind: "number" } }, kind: "object" },
      kind: "array",
    });
    expect(schemaShape(v.picklist(["standard", "daily"]))).toEqual({
      kind: "picklist",
      options: ["standard", "daily"],
    });
  });

  it("keeps the valibot type of a schema it cannot name", () => {
    expect(schemaShape(v.date())).toEqual({ kind: "unknown", type: "date" });
  });
});
