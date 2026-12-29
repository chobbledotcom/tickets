import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { findModelGuideIssues } from "#scripts/model-guides/check.ts";
import type { ModelGuide } from "#scripts/model-guides/types.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import {
  declaration,
  guide,
  joinFindings,
  specification,
  state,
} from "./fixtures.ts";

const assess = (story: ModelGuide, text = specification) =>
  findModelGuideIssues(state().access, {
    guides: [story],
    modules: [{ ...declaration, text }],
  });

const modelIssues = (text = specification, registered = text) =>
  assess({ ...guide, specification: text }, registered);

const changeSection = (kind: string, title: string) => ({
  ...specification,
  sections: specification.sections.map((section) =>
    section.kind === kind ? { ...section, title } : section,
  ),
});

describe("English walkthrough coverage", () => {
  it("requires an exact step for each section even when titles match", async () => {
    expect(await modelIssues()).toEqual([]);
    const added = {
      ...specification,
      sections: [
        ...specification.sections,
        { ...specification.sections[2]!, title: "Extra" },
      ],
    };
    const removed = {
      ...specification,
      sections: specification.sections.filter((s) => s.kind !== "Invariant"),
    };
    expectIncludesAll(
      joinFindings(
        await modelIssues(added),
        await modelIssues(removed),
        await modelIssues(changeSection("Law", "Renamed")),
      ),
      [
        "Domain: Extra has no step",
        "does not define: Invariant: Outcome",
        "Law: Renamed has no step",
        "does not define: Law: Outcome",
      ],
    );
  });

  it("rejects stale and absent specifications even when all TLA names match", async () => {
    const stale = await modelIssues(
      specification,
      changeSection("Assume", "Two values"),
    );
    const { specification: _specification, ...withoutSpecification } = guide;
    const missing = await assess({
      ...withoutSpecification,
      safety: "Every accepted edit stays within the limit.",
    });
    for (const found of [stale, missing]) {
      expect(found.join("\n")).toContain("[guide-specification]");
    }
  });

  it("checks faults and phases against the controls, not only the steps", async () => {
    const wrongPhase = {
      ...specification,
      sections: specification.sections.map((s) =>
        s.kind === "Fault"
          ? { ...s, lines: [{ number: s.line + 1, text: "Reject the step" }] }
          : s,
      ),
    };
    expectIncludesAll(
      joinFindings(
        await modelIssues(changeSection("Fault", "unknown")),
        await modelIssues(wrongPhase),
      ),
      [
        "unknown fault unknown",
        "expected Reject the initial state for a bad fact",
      ],
    );
  });
});
