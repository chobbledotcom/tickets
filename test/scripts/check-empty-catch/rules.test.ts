import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findIssues } from "#scripts/check-empty-catch/rules.ts";

describe("check-empty-catch rules", () => {
  it("flags a catch block that holds nothing", () => {
    const issues = findIssues("one.ts", "try {\n  save();\n} catch (e) {}\n");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.caught).toBe("catch (e)");
    expect(issues[0]?.line).toBe(3);
  });

  it("flags a parameterless empty catch, inside a nested function", () => {
    const issues = findIssues(
      "two.ts",
      "const run = () => {\n  try {\n    save();\n  } catch {}\n};\n",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.caught).toBe("catch");
    expect(issues[0]?.line).toBe(4);
  });

  it("lets a catch that states its fallback in a comment stand", () => {
    expect(
      findIssues(
        "three.ts",
        "try {\n  save();\n} catch (e) {\n  // Fall back to the raw value.\n}\n",
      ),
    ).toEqual([]);
  });

  it("lets a catch that recovers stand", () => {
    expect(
      findIssues(
        "four.ts",
        "try {\n  save();\n} catch (e) {\n  recover(e);\n}\n",
      ),
    ).toEqual([]);
  });

  it("flags a swallowed promise callback", () => {
    const issues = findIssues(
      "five.ts",
      "addPendingWork(touch().catch(() => {}));\n",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.caught).toBe(".catch");
    expect(issues[0]?.line).toBe(1);
  });

  it("lets a promise callback that states its fallback stand", () => {
    expect(
      findIssues(
        "seven.ts",
        "touch().catch(() => {\n  // The stats write must not fail the request.\n});\n",
      ),
    ).toEqual([]);
  });

  it("lets a promise callback that recovers stand", () => {
    expect(findIssues("eight.ts", "touch().catch(() => save());\n")).toEqual(
      [],
    );
  });

  it("leaves an empty callback on another member alone", () => {
    expect(findIssues("nine.ts", "items.map(() => {});\n")).toEqual([]);
  });

  it("leaves a catch call with no callback alone", () => {
    expect(findIssues("ten.ts", "touch().catch();\n")).toEqual([]);
  });

  it("leaves a named handler alone, empty or not", () => {
    expect(findIssues("eleven.ts", "touch().catch(handleIt);\n")).toEqual([]);
  });

  it("flags an empty function-expression callback", () => {
    const issues = findIssues(
      "thirteen.ts",
      "touch().catch(function () {});\n",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.caught).toBe(".catch");
  });

  it("flags an empty callback reached through a computed catch", () => {
    const issues = findIssues("fourteen.ts", 'touch()["catch"](() => {});\n');
    expect(issues).toHaveLength(1);
    expect(issues[0]?.caught).toBe(".catch");
  });

  it("flags an empty rejection handler passed to then", () => {
    // Spelled computed so the repo's own no-.then rule does not read the
    // fixture as a real call.
    const issues = findIssues(
      "sixteen.ts",
      'touch()["then"](useIt, () => {});\n',
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.caught).toBe(".then rejection handler");
    expect(issues[0]?.line).toBe(1);
  });

  it("leaves a then call with no rejection handler alone", () => {
    expect(findIssues("seventeen.ts", 'touch()["then"](useIt);\n')).toEqual([]);
  });

  it("lets a recovering then rejection handler stand", () => {
    expect(
      findIssues("eighteen.ts", 'touch()["then"](useIt, () => save());\n'),
    ).toEqual([]);
  });

  it("leaves a computed member with a non-string key alone", () => {
    expect(findIssues("fifteen.ts", "touch()[0](() => {});\n")).toEqual([]);
  });

  it("lets a callback that recovers inside braces stand", () => {
    expect(
      findIssues("twelve.ts", "touch().catch(() => {\n  save();\n});\n"),
    ).toEqual([]);
  });

  it("reports the finding with the rule's fix", () => {
    const [issue] = findIssues("six.ts", "try {\n} catch (e) {}\n");
    expect(issue?.rule).toBe("empty-catch");
    assertStringIncludes(issue?.problem ?? "", "no statement");
    assertStringIncludes(issue?.fix ?? "", "re-raise");
  });
});
