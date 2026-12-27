import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type AgentFilter,
  agentFilterOptions,
  agentFilterParam,
  assignmentMatchesAgentFilter,
  parseAgentFilter,
} from "#features/logistics/filter.ts";
import type { LogisticsAgent } from "#types";

const agents: LogisticsAgent[] = [
  { id: 1, name: "Van 1" },
  { id: 2, name: "Van 2" },
];
const agentIds = new Set([1, 2]);

describe("logistics-filter parseAgentFilter", () => {
  it("defaults to all for null/blank/unknown values", () => {
    expect(parseAgentFilter(null, agentIds)).toBe("all");
    expect(parseAgentFilter("", agentIds)).toBe("all");
    expect(parseAgentFilter("nope", agentIds)).toBe("all");
    expect(parseAgentFilter("999", agentIds)).toBe("all");
    expect(parseAgentFilter("2x", agentIds)).toBe("all");
  });

  it("parses none", () => {
    expect(parseAgentFilter("none", agentIds)).toBe("none");
  });

  it("parses a known agent id", () => {
    expect(parseAgentFilter("2", agentIds)).toBe(2);
  });
});

describe("logistics-filter agentFilterParam", () => {
  it("all yields an empty (omitted) param", () => {
    expect(agentFilterParam("all")).toBe("");
  });

  it("none and ids serialize to their string", () => {
    expect(agentFilterParam("none")).toBe("none");
    expect(agentFilterParam(3)).toBe("3");
  });
});

describe("logistics-filter assignmentMatchesAgentFilter", () => {
  it("all matches everything", () => {
    expect(assignmentMatchesAgentFilter("all", null, null)).toBe(true);
    expect(assignmentMatchesAgentFilter("all", 1, 2)).toBe(true);
  });

  it("none matches only unassigned bookings", () => {
    expect(assignmentMatchesAgentFilter("none", null, null)).toBe(true);
    expect(assignmentMatchesAgentFilter("none", 1, null)).toBe(false);
    expect(assignmentMatchesAgentFilter("none", null, 2)).toBe(false);
  });

  it("an id matches either drop-off or collection", () => {
    expect(assignmentMatchesAgentFilter(1, 1, null)).toBe(true);
    expect(assignmentMatchesAgentFilter(1, null, 1)).toBe(true);
    expect(assignmentMatchesAgentFilter(1, 2, 2)).toBe(false);
  });
});

describe("logistics-filter agentFilterOptions", () => {
  const href = (f: AgentFilter): string => `/x?agent=${agentFilterParam(f)}`;

  it("offers All / None / each agent in order, with an agent id active", () => {
    expect(agentFilterOptions(1, agents, href)).toEqual([
      { active: false, href: "/x?agent=", label: "All" },
      { active: false, href: "/x?agent=none", label: "None" },
      { active: true, href: "/x?agent=1", label: "Van 1" },
      { active: false, href: "/x?agent=2", label: "Van 2" },
    ]);
  });

  it("marks the All option active when it is the filter", () => {
    expect(agentFilterOptions("all", agents, href)[0]).toEqual({
      active: true,
      href: "/x?agent=",
      label: "All",
    });
  });

  it("marks the None option active when it is the filter", () => {
    expect(agentFilterOptions("none", agents, href)[1]).toEqual({
      active: true,
      href: "/x?agent=none",
      label: "None",
    });
  });

  it("offers just All / None when there are no agents", () => {
    expect(agentFilterOptions("all", [], href)).toHaveLength(2);
  });

  it("carries agent names through unchanged for the bar to escape", () => {
    expect(
      agentFilterOptions("all", [{ id: 9, name: "<b>x</b>" }], href)[2],
    ).toEqual({ active: false, href: "/x?agent=9", label: "<b>x</b>" });
  });
});
