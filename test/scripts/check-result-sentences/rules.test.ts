import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findIssues } from "#scripts/check-result-sentences/rules.ts";

const templateOf = (text: string): string => `\`\u0024{at}${text}\``;

const rulesOf = (source: string): string[] =>
  findIssues("page.tsx", source).map((issue) => issue.rule);

/** Assert the lines and the one rule of every finding. */
const expectFindings = (
  source: string,
  lines: readonly number[],
  rule: string,
): void => {
  const issues = findIssues("page.tsx", source);
  expect(issues.map((issue) => issue.line)).toEqual(lines);
  expect(issues.map((issue) => issue.rule)).toEqual(lines.map(() => rule));
};

describe("check-result-sentences rules", () => {
  it("flags a literal or template sentence in errorResult", () => {
    const source = [
      'const a = errorResult("lines is required");',
      `const b = errorResult(${templateOf(".freeText must be text")});`,
      'const c = errorResult("wrapped" as const);',
    ].join("\n");
    expectFindings(source, [1, 2, 3], "result-sentence");
    assertStringIncludes(
      findIssues("parse.ts", source)[0]?.fix ?? "",
      "paramFault",
    );
  });

  it("allows a fault, a code, and a catalog message", () => {
    const source = [
      'const a = errorResult(paramFault("text", key, "must be text"));',
      'const b = errorResult(refuse("notFound"));',
      'const c = errorResult(t("images.storage_off"));',
      "const d = errorResult(refusal);",
      "const e = errorResult();",
    ].join("\n");
    expect(findIssues("parse.ts", source)).toEqual([]);
  });

  it("flags a sentence passed to refuse", () => {
    const source = 'const a = refuse("the site is down");';
    expect(rulesOf(source)).toEqual(["result-sentence"]);
  });

  it("flags a hand-written result that holds a sentence", () => {
    const source = [
      'const a = { error: "Please select a ticket", ok: false };',
      "const b = {\n  ok: false,\n  error: `Price exceeds the maximum`,\n};",
      'const c = { ...base, ok: false, error: "bad value" };',
    ].join("\n");
    expectFindings(source, [1, 2, 6], "result-sentence");
  });

  it("allows a hand-written result that holds a code or no error", () => {
    const source = [
      'const a = { error: "notFound", ok: false };',
      "const b = { ok: false };",
    ].join("\n");
    expect(findIssues("form.ts", source)).toEqual([]);
  });

  it("flags a bare error or message rendered in an error box", () => {
    const source = [
      "const a = <ErrorAlert>{error}</ErrorAlert>;",
      "const b = <ErrorNote>{line.error}</ErrorNote>;",
      "const c = <ErrorNote>{data.message}</ErrorNote>;",
    ].join("\n");
    expectFindings(source, [1, 2, 3], "raw-error-render");
  });

  it("allows a worded value in an error box and a raw value elsewhere", () => {
    const source = [
      'const a = <ErrorAlert>{t("form.name_required")}</ErrorAlert>;',
      "const b = <ErrorAlert>{lineFaultText(line)}</ErrorAlert>;",
      "const c = <div>{error}</div>;",
      "const d = <ErrorAlert>{data.saveError}</ErrorAlert>;",
      "const e = <ErrorAlert>Plain text</ErrorAlert>;",
    ].join("\n");
    expect(findIssues("page.tsx", source)).toEqual([]);
  });

  it("keeps a site that carries a marker with a reason", () => {
    const source = [
      "// result-sentences-ignore: provider diagnostic for the operator log",
      'const a = errorResult("EasyPostcodes lookup failed");',
    ].join("\n");
    expect(findIssues("lookup.ts", source)).toEqual([]);
  });

  it("reports a marker with no site and a marker with a short reason", () => {
    const source = [
      "// result-sentences-ignore: because",
      "const a = errorResult(fault);",
    ].join("\n");
    const issues = findIssues("lookup.ts", source);
    expect(issues.map((issue) => issue.rule)).toEqual([
      "marker-reason",
      "unused-marker",
    ]);
  });
});
