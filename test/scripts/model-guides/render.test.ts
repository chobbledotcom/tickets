import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  codeFence,
  renderIndex,
  renderPage,
} from "#scripts/model-guides/render.ts";
import { renderSitePage } from "#scripts/model-guides/site.ts";
import type { SourceDefinition } from "#scripts/model-guides/source.ts";
import type { TlaDefinition, TlaModule } from "#scripts/model-guides/tla.ts";
import type { ModelGuide } from "#scripts/model-guides/types.ts";
import { parseModel } from "#scripts/verify-models/compiler/language.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { checkRender } from "./fixtures.ts";

const model: TlaModule = {
  definitions: new Map(),
  extends: [],
  module: "Sample",
};

const safety: TlaDefinition = {
  line: 10,
  text: "Safety ==\n  TRUE",
};

const source: SourceDefinition = {
  line: 5,
  path: "src/fake.ts",
  signature: "export const rule = 1;",
  symbol: "rule",
  text: "export const rule = 1;",
};

const modelSource: SourceDefinition = {
  line: 8,
  path: "scripts/verify-models/sample.ts",
  signature: "export const sample = 1;",
  symbol: "sample",
  text: "export const sample = 1;",
};

/* jscpd:ignore-start -- static data, not code */
const guide: ModelGuide = {
  badOutcome: "A listing takes more places than it holds.",
  cast: [{ meaning: "A bookable item.", term: "listing" }],
  claim: "The edit writes all lines or none.",
  limits: ["The model uses two listings."],
  module: "Sample",
  safety: "Every accepted edit stays within the limit.",
  steps: [
    {
      code: [{ path: "src/fake.ts", symbol: "rule" }],
      rules: ["Safety"],
      title: "Start",
      values: [{ name: "slot", value: "3" }],
      what: "The model starts empty.",
    },
  ],
  title: "A sample walkthrough",
};
/* jscpd:ignore-end */

const sources = {
  definition: (name: string) => (name === "Safety" ? safety : undefined),
  model,
  source: (anchor: { path: string }) =>
    anchor.path.startsWith("src/") ? source : modelSource,
};

/* jscpd:ignore-start -- static data, not code */
const PAGE_FRAGMENTS = [
  "# A sample walkthrough",
  "[Read the model](../../verification/Sample.tla).",
  "The edit writes all lines or none.",
  "## The bad outcome it rules out",
  "| **listing** | A bookable item. |",
  "### Step 1: Start",
  "| `slot` | 3 |",
  "**Model rule: [`Safety`](../../verification/Sample.tla#L10)**",
  "```tla\nSafety ==\n  TRUE\n```",
  "**Production code: [`src/fake.ts#rule`](../../src/fake.ts#L5)**",
  "Source fingerprint: `sha256:",
  "## The safety claim",
  "## What this model does not prove",
  "- The model uses two listings.",
  "## How to read the model text",
] as const;

const INDEX_FRAGMENTS = [
  "# Model walkthroughs",
  "[A sample walkthrough](Sample.md)",
  "a guide names a rule or a declaration that no longer exists",
  "## The notation key",
] as const;
/* jscpd:ignore-end */

const missingRuleGuide = (): ModelGuide => ({
  ...guide,
  steps: [{ ...guide.steps[0]!, rules: ["Missing"] }],
});

describe("renderPage", () => {
  it("keeps Markdown links, tags and emphasis literal in every model field", () => {
    const markup =
      "](javascript:go) [x](evil.md) <img src=x> **bold** & `code`";
    const specification = parseModel(
      "Sample",
      `Model: Sample
Assume: ${markup}
Outside: ${markup}
Domain: ${markup}
  ${markup}
Initially: Start
  Use zero
Action: Step
  Keep zero
Invariant: ${markup}
  ${markup}
Fault: ${markup}
  ${markup}`,
    );
    const { safety: _safety, ...story } = guide;
    const page = renderPage(
      {
        ...story,
        specification,
        steps: [{ ...story.steps[0]!, rules: [`Domain: ${markup}`] }],
      },
      sources,
    );
    expect(page).not.toContain("[x](evil.md)");
    const html = renderSitePage(page);
    expect(html).not.toMatch(
      /<img|href="(?:javascript:|evil.html)|<strong>bold|<code>code/,
    );
    expect(html.match(/&lt;img src=x&gt;/g)).toHaveLength(9);
    expect(html).toContain("verification/Sample.model#L4");
  });

  it("renders every section and both links", () => {
    const page = renderPage(guide, sources);
    expectIncludesAll(page, [...PAGE_FRAGMENTS]);
    expect(page).toMatch(/sha256:[0-9a-f]{16}/);
  });

  it("escapes a pipe and a newline in a table cell", () => {
    const page = renderPage(
      {
        ...guide,
        cast: [{ meaning: "first | second\nthird", term: "word" }],
      },
      sources,
    );
    expectIncludesAll(page, ["| **word** | first \\| second third |"]);
  });

  it("omits the value table when a step has no values", () => {
    const page = renderPage(
      {
        ...guide,
        steps: [{ ...guide.steps[0]!, values: [] }],
      },
      sources,
    );
    expect(page).not.toContain("| Value | This step |");
  });

  it("renders several rules and code anchors", () => {
    const page = renderPage(
      {
        ...guide,
        steps: [
          {
            ...guide.steps[0]!,
            code: [
              { path: "src/fake.ts", symbol: "rule" },
              {
                detail: "declaration" as const,
                path: "scripts/verify-models/sample.ts",
                symbol: "sample",
              },
            ],
            rules: ["Safety", "Safety"],
          },
        ],
      },
      sources,
    );
    expect(page.match(/\*\*Model rule: /g)).toHaveLength(2);
    expect(page.match(/\*\*Production code: /g)).toHaveLength(1);
    expect(page.match(/\*\*Model code: /g)).toHaveLength(1);
    checkRender(page, () => renderPage(missingRuleGuide(), sources));
  });
});

describe("renderIndex", () => {
  it("links every guide and explains the check", () => {
    const index = renderIndex([guide]);
    expectIncludesAll(index, [...INDEX_FRAGMENTS]);
    expect(codeFence("plain")).toBe("```");
    expect(codeFence("```tla\nvalue\n```")).toBe("````");
  });
});
