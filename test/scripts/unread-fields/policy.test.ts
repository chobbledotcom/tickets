import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { FindingIdentity } from "#scripts/unread-fields/identity.ts";
import {
  type ExemptionRule,
  exemptionsOf,
  reasonFor,
} from "#scripts/unread-fields/policy.ts";

const reason = reasonFor("external-output")(
  "sendSample serialises the complete value",
);

const reported: readonly FindingIdentity[] = [
  { exportedFrom: "src/sample.ts", field: "kept", path: [{ name: "Sample" }] },
  {
    exportedFrom: "src/sample.ts",
    field: "nested",
    path: [{ name: "Sample" }, { name: "inner" }],
  },
  {
    exportedFrom: "src/sample.ts",
    field: "item",
    path: [{ name: "Sample" }, { name: "items" }, { way: "[]" }],
  },
  { exportedFrom: "src/other.ts", field: "kept", path: [{ name: "Sample" }] },
];

describe("unread-field policy", () => {
  it("builds a reason of one kind", () => {
    expect(reason).toEqual({
      evidence: "sendSample serialises the complete value",
      kind: "external-output",
    });
  });

  it("covers every reported field under the rule's subtree", () => {
    const rule: ExemptionRule = {
      exportedFrom: "src/sample.ts",
      path: [{ name: "Sample" }],
      reason,
    };

    expect(exemptionsOf(reported)(rule)).toEqual([
      {
        identity: {
          exportedFrom: "src/sample.ts",
          field: "kept",
          path: [{ name: "Sample" }],
        },
        reason,
      },
      {
        identity: {
          exportedFrom: "src/sample.ts",
          field: "nested",
          path: [{ name: "Sample" }, { name: "inner" }],
        },
        reason,
      },
      {
        identity: {
          exportedFrom: "src/sample.ts",
          field: "item",
          path: [{ name: "Sample" }, { name: "items" }, { way: "[]" }],
        },
        reason,
      },
    ]);
  });

  it("narrows a member rule to that field and its nested shapes", () => {
    const leaf: ExemptionRule = {
      exportedFrom: "src/sample.ts",
      path: [{ name: "Sample" }, { name: "kept" }],
      reason,
    };
    const wayRule: ExemptionRule = {
      exportedFrom: "src/sample.ts",
      path: [{ name: "Sample" }, { name: "items" }, { way: "[]" }],
      reason,
    };

    expect(exemptionsOf(reported)(leaf)).toEqual([
      {
        identity: {
          exportedFrom: "src/sample.ts",
          field: "kept",
          path: [{ name: "Sample" }],
        },
        reason,
      },
    ]);
    expect(exemptionsOf(reported)(wayRule)).toEqual([
      {
        identity: {
          exportedFrom: "src/sample.ts",
          field: "item",
          path: [{ name: "Sample" }, { name: "items" }, { way: "[]" }],
        },
        reason,
      },
    ]);
  });

  it("covers nothing when the rule's owner holds no reported field", () => {
    expect(
      exemptionsOf(reported)({
        exportedFrom: "src/sample.ts",
        path: [{ name: "Absent" }],
        reason,
      }),
    ).toEqual([]);
  });
});
