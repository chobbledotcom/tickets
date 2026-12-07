import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { records } from "#test-utils/tla-data.ts";
import { registeredModel } from "./registered-model.ts";

const { data, controls } = registeredModel("StockLocationCommands");
const commands = (module: string) => records(module, "CommandFacts");

const evidence = (
  action: string,
  requestRevision: number,
  beforeStatus: string,
  beforeRevision: number,
  outcome: string,
  afterStatus: string,
  afterRevision: number,
) => ({
  action,
  afterRevision,
  afterStatus,
  beforeRevision,
  beforeStatus,
  outcome,
  requestRevision,
});

const stale = evidence("reopen", 2, "quarantine", 3, "stale", "quarantine", 3);
const missing = evidence("delete", 0, "absent", 0, "not-found", "absent", 0);

// The expected rows name both ends of each real sequence.
const EXPECTED = [
  evidence("quarantine", 2, "full", 2, "written", "quarantine", 3),
  stale,
  evidence("retire", 3, "quarantine", 3, "written", "retired", 4),
  evidence("delete", 0, "retired", 4, "written", "absent", 0),
  missing,
  evidence("reopen", 2, "full", 2, "written", "active", 3),
];

describe("stock location command evidence", () => {
  it("observes accepted commands and both race refusals", async () => {
    expect(commands(await data())).toEqual(EXPECTED);
  });

  it("changes only the relevant race outcome in each negative control", async () => {
    const [reopen, deleted] = controls;
    expect(commands(await reopen.data())).toEqual(
      EXPECTED.map((fact) =>
        fact === stale
          ? {
              ...stale,
              afterRevision: 4,
              afterStatus: "active",
              outcome: "written",
            }
          : fact,
      ),
    );
    expect(commands(await deleted!.data())).toEqual(
      EXPECTED.map((fact) =>
        fact === missing ? { ...missing, outcome: "failed" } : fact,
      ),
    );
  });
});
