import { assertExists, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { findIssues } from "#scripts/check-double-casts/rules.ts";

describe("check-double-casts rules", () => {
  test("flags every double cast in line order", () => {
    const issues = findIssues(
      "new.ts",
      "const a = b as unknown as Bar;\nconst c = d as unknown as Foo;\n",
    );
    expect(issues).toHaveLength(2);
    expect(issues[0]?.rule).toBe("double-cast");
    expect(issues[0]?.line).toBe(1);
    expect(issues[1]?.line).toBe(2);
    assertExists(issues[0]);
    assertStringIncludes(issues[0].fix, "narrow");
  });

  test("reads the cast only where code casts, not in comments or strings", () => {
    const source =
      '// as unknown as never\nconst s = "as unknown as string";\n';
    expect(findIssues("quoted.ts", source)).toEqual([]);
  });

  test("leaves single casts and stacked casts without unknown alone", () => {
    expect(
      findIssues(
        "stacked.ts",
        "const a = b as Foo;\nconst c = d as unknown;\nconst e = f as string as number;\n",
      ),
    ).toEqual([]);
  });
});
