import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { GuideAccess } from "#scripts/model-guides/access.ts";
import {
  checkModelGuides,
  findModelGuideIssues,
  generateModelGuidePages,
} from "#scripts/model-guides/check.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  declaration,
  findWithGuide,
  guide,
  issues,
  joinFindings,
  replaceGuide,
  SAMPLE_TLA,
  state,
  withFirstStep,
} from "./fixtures.ts";

it("shows the TypeScript laws and example failure in each published walkthrough", async () => {
  const pages = await generateModelGuidePages();
  for (const [page, declaration, law, example] of [
    ["TwoWorkers.md", "refundMachine", "forbidden:", "replacement claim"],
    [
      "NotificationFlagLease.md",
      "notificationMachine",
      "forbidden:",
      "wrong origin",
    ],
    ["SealedOrder.md", "orderRules", "orderSafety", "lost order"],
    [
      "SubscriptionLifecycle.md",
      "subscriptionRules",
      "subscriptionSafety",
      "refused read",
    ],
  ] as const) {
    const text = pages.get(page);
    expectIncludesAll(text ?? "", [
      declaration,
      law,
      "actions:",
      example,
      `../../verification/${page.slice(0, -3)}.model`,
      "## The executable model",
      "### [Initially:",
      "### [Action:",
      "### [Invariant:",
      "## Faults the checker must detect",
      "Reject the step",
    ]);
  }
});

it("puts the English safety rules and fault phases before the technical evidence", async () => {
  const pages = await generateModelGuidePages();
  const order = pages.get("SealedOrder.md")!;
  const [model, claim] = order.split("## The safety claim");
  expect(model).toMatch(
    /### \[Action: Deliver a payment message[^\n]*\n(?:[^#\n]*\n)*### \[Law: Every delivery/,
  );
  expectIncludesAll(model!, [
    "A law checks the result of an action.",
    "### [Law: Missing order reply]",
    "### [Law: Whole order reply]",
    "### [Law: Receipt reply]",
    "### [Law: Every refund attempt]",
  ]);
  expect(claim).not.toContain("### [Law:");
  expect(claim!.split("### [Invariant:")[0]).toContain(
    "The model checks two things:",
  );
  for (const name of ["SealedOrder", "SubscriptionLifecycle"]) {
    expect(pages.get(`${name}.md`)!.match(/Next == Advance/g)).toHaveLength(1);
  }
  const [, story] = pages.get("TwoWorkers.md")!.split("## The walkthrough");
  expectIncludesAll(story!, [
    "[Action: Restart](../../verification/TwoWorkers.model#L",
    "done to ready",
  ]);
  const page = pages.get("SubscriptionLifecycle.md")!;
  const [rules, walkthrough] = page.split("## The walkthrough");
  expectIncludesAll(walkthrough!, [
    "A duplicate cannot replace a missing move.",
    "[Fault: duplicate lifecycle move]",
    "#requiredInputs",
  ]);
  expectIncludesAll(rules!, [
    "Commands run one at a time.",
    "Keep the paid count or raise it to one",
    "Recorded renewals must not exceed paid renewals",
    "Recorded renewals must equal paid renewals",
    "missing lifecycle move",
    "Reject the initial state",
  ]);
});

describe("findModelGuideIssues", () => {
  it("accepts a current guide set without running producers or controls", async () => {
    expect(await issues()).toEqual([]);
  });

  it("reports a guide with no cast", async () => {
    const found = await findWithGuide((first) => ({ ...first, cast: [] }));
    expectIncludesAll(found.join("\n"), ["no cast"]);
  });

  it("does not require a safety rule that the model does not define", async () => {
    const found = await issues((current) => {
      current.access.files.set(
        "verification/Sample.tla",
        SAMPLE_TLA.replace("Safety ==\n  TypeOK\n", ""),
      );
      const first = current.context.guides[0]!;
      replaceGuide(current, (currentGuide) => ({
        ...currentGuide,
        steps: [
          first.steps[0]!,
          first.steps[1]!,
          {
            ...first.steps[2]!,
            rules: first.steps[2]!.rules.map((name) =>
              name === "Safety" ? "TypeOK" : name,
            ),
          },
        ],
      }));
    });
    expect(found).toEqual([]);
  });

  it("reports a missing, extra, and duplicate guide", async () => {
    const found = [
      await issues((current) => {
        current.context.modules.push({
          ...declaration,
          module: "Uncovered",
        });
      }),
      await issues((current) => {
        current.context.guides.push({ ...guide, module: "Extra" });
      }),
      await issues((current) => {
        current.context.guides.push(guide);
      }),
    ];
    expectIncludesAll(joinFindings(...found), [
      "[guide-missing]",
      "[guide-extra]",
      "[guide-duplicate]",
    ]);
  });

  it("reports empty fields, a repeated cast word, and no limits", async () => {
    const found = await findWithGuide((first) => ({
      ...first,
      cast: [
        { meaning: "", term: "listing" },
        { meaning: "Again.", term: "listing" },
      ],
      claim: " ",
      limits: [],
      title: "",
    }));
    expect(found.filter((line) => line.includes("[guide-field]"))).toHaveLength(
      5,
    );
  });

  it("reports too few steps and an empty step", async () => {
    const empty = await issues((current) => {
      replaceGuide(current, (first) => ({ ...first, steps: [] }));
    });
    const oneStep = await issues((current) => {
      replaceGuide(current, (first) => ({
        ...first,
        steps: [
          {
            code: [],
            rules: [],
            title: "",
            values: [{ name: "", value: "" }],
            what: "",
          },
          ...first.steps.slice(1),
        ],
      }));
    });
    expectIncludesAll(joinFindings(empty, oneStep), ["[guide-steps]"]);
    expect(oneStep.filter((line) => line.includes("step 1")).length).toBe(5);
  });

  it("reports a rule with no step and a step with no rule", async () => {
    const found = await findWithGuide((first) => ({
      ...first,
      steps: [
        ...[["TypeOK"], ["Step"], ["Safety"]].map((rules, index) => ({
          ...first.steps[index]!,
          rules,
        })),
        { ...first.steps[2]!, rules: ["Ghost"], title: "Ghost" },
      ],
    }));
    expectIncludesAll(found.join("\n"), [
      "Init has no step",
      "Next has no step",
      "[guide-anchor]",
    ]);
  });

  it("reports a source outside the model context", async () => {
    const found = await issues((current) => {
      current.access.files.set("src/other.ts", "export const other = 1;\n");
      replaceGuide(current, (first) =>
        withFirstStep(first, (step) => ({
          ...step,
          code: [{ path: "src/other.ts", symbol: "other" }],
        })),
      );
    });
    expectIncludesAll(found.join("\n"), ["[guide-source-context]"]);
  });

  it("reports no production file, a missing symbol, and a missing file", async () => {
    const noProduction = await findWithGuide((first) => ({
      ...first,
      steps: first.steps.map((step) => ({
        ...step,
        code: [{ path: "scripts/producer.ts", symbol: "producer" }],
      })),
    }));
    expect(noProduction).toEqual([
      "guide Sample [guide-source]: The guide names no production source file. — Map at least one step to a declaration under src/.",
    ]);

    const unreadable = (symbol: string, reason: string) =>
      `guide Sample [guide-source]: The guide names a declaration that cannot be read: src/fake.ts#${symbol}. ${reason} — Read the declaration, or remove it from the step.`;
    const missingSymbol = await findWithGuide((first) =>
      withFirstStep(first, (step) => ({
        ...step,
        code: [{ path: "src/fake.ts", symbol: "missing" }],
      })),
    );
    expect(missingSymbol).toEqual([
      unreadable(
        "missing",
        "src/fake.ts has no top-level declaration named missing.",
      ),
    ]);

    const missingFile = await issues((current) => {
      current.access.files.delete("src/fake.ts");
    });
    expect(missingFile).toEqual(
      ["start", "step", "safety"].map((symbol) =>
        unreadable(symbol, "src/fake.ts"),
      ),
    );
  });

  it("regenerates the page when a model rule or a source declaration changes", async () => {
    const current = state();
    const first = (
      await generateModelGuidePages(current.access, current.context)
    ).get("Sample.md")!;
    current.access.files.set(
      "verification/Sample.tla",
      SAMPLE_TLA.replace("  x = 0", "  x = 1"),
    );
    current.access.files.set(
      "src/fake.ts",
      current.access.files
        .get("src/fake.ts")!
        .replace("start = 1", "start = 2"),
    );
    const next = (
      await generateModelGuidePages(current.access, current.context)
    ).get("Sample.md")!;
    expect(next).not.toBe(first);
    expectIncludesAll(next, ["  x = 1", "export const start = 2;"]);
  });

  it("skips an absent helper module and a helper that extends itself", async () => {
    const found = await issues((current) => {
      current.access.files.set(
        "verification/Sample.tla",
        SAMPLE_TLA.replace("EXTENDS ModelRules", "EXTENDS ModelRules, Missing"),
      );
    });
    expect(found).toEqual([]);
  });

  it("raises an error that is not a missing file", async () => {
    const current = state();
    current.access.files.set(
      "verification/Sample.tla",
      SAMPLE_TLA.replace("EXTENDS ModelRules", "EXTENDS ModelRules, Missing"),
    );
    const access: GuideAccess = {
      read: (path) =>
        path === "verification/Missing.tla"
          ? Promise.reject(new Error("boom"))
          : current.access.read(path),
    };
    await expect(findModelGuideIssues(access, current.context)).rejects.toThrow(
      /boom/,
    );
  });

  it("reports a source read that throws a plain value", async () => {
    const current = state();
    const access: GuideAccess = {
      read: (path) =>
        path === "src/fake.ts"
          ? Promise.reject("plain failure")
          : current.access.read(path),
    };
    expect(
      (await findModelGuideIssues(access, current.context)).join("\n"),
    ).toContain("plain failure");
  });
});

describe("generateModelGuidePages", () => {
  it("rejects a guide with no model and a model with no guide", async () => {
    const current = state();
    await expect(
      generateModelGuidePages(current.access, {
        ...current.context,
        guides: [...current.context.guides, { ...guide, module: "Extra" }],
      }),
    ).rejects.toThrow(/guide-extra/);
    await expect(
      generateModelGuidePages(current.access, {
        ...current.context,
        guides: [],
      }),
    ).rejects.toThrow(/guide-missing/);
  });

  it("rejects a missing source declaration", async () => {
    const current = state();
    await expect(
      generateModelGuidePages(current.access, {
        ...current.context,
        guides: [
          {
            ...guide,
            steps: [
              {
                ...guide.steps[0]!,
                code: [{ path: "src/fake.ts", symbol: "missing" }],
              },
            ],
          },
        ],
      }),
    ).rejects.toThrow(/cannot be read/);
  });
});

describe("checkModelGuides", () => {
  it("reports success and failure through the standard output", async () => {
    const current = state();
    const logged: string[] = [];
    const errors: string[] = [];
    expect(
      await checkModelGuides(
        { log: logged.push.bind(logged), logError: errors.push.bind(errors) },
        current.access,
        current.context,
      ),
    ).toBe(0);
    expect(logged).toEqual([
      "Model walkthroughs: every model has a guide with mapped rules and production code.",
    ]);
    expect(
      await checkModelGuides(
        { log: logged.push.bind(logged), logError: errors.push.bind(errors) },
        current.access,
        { ...current.context, guides: [] },
      ),
    ).toBe(1);
    expect(errors.join("\n")).toContain("model walkthrough issue(s) found");
  });
});
