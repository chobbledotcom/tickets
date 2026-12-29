import { expect } from "@std/expect";
import { join } from "@std/path";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import type { ModelCheck } from "#scripts/verify-models/runner/jobs.ts";
import { requireVerdict } from "#scripts/verify-models/runner/run.ts";
import { tempDir } from "#test-utils/files.ts";
import {
  control,
  initialReport,
  one,
  report,
  saveTrace,
  zero,
} from "./trace-fixture.ts";

const proof = (directory: string, module: string, phase: ModelCheck["phase"]) =>
  ({ directory, kind: "proof", module, phase }) as const;

const stepHeading =
  "The step starts in an arbitrary safe state. The trace does not show a path from the initial state.\nBefore -> after one step (Safety fails):";

describe("counterexamples in the checker report", () => {
  it("explains a failed initial check without a fictitious step", async () => {
    using dir = tempDir();
    const check = proof(dir.path, "SubscriptionLifecycle", "initial");
    await saveTrace(dir.path, {
      movesSafe: false,
      paid: zero,
      provider: "past_due",
      recorded: zero,
      stored: "past_due",
    });
    await expect(requireVerdict(initialReport, check)).rejects.toThrow(
      [
        `SubscriptionLifecycle: initial state failed. Read ${dir.path}.`,
        "The initial state violates Safety.",
        "  Subscription checks that the model records: fail",
        "  Paid renewals at Stripe: 0",
        "  Stripe status: past due",
        "  Recorded renewals in the ledger: 0",
        "  Booking status: past due",
        initialReport.output,
      ].join("\n"),
    );
  });

  it("shows the extra place and the unchanged sale without a claim of reachability", async () => {
    using dir = tempDir();
    const check = proof(dir.path, "SealedOrder", "step");
    const sale = {
      age: { "#bigint": "345600000" },
      bookings: one,
      bundle: "order",
      ledger: "booked",
      provider: "stripe",
      refunds: zero,
      row: "none",
      safe: true,
    };
    await saveTrace(dir.path, sale, {
      ...sale,
      bookings: { "#bigint": "2" },
      bundle: "receipt",
      row: "finalized",
      safe: false,
    });
    await expect(requireVerdict(report, check)).rejects.toThrow(
      [
        stepHeading,
        "  Age on the cleanup clock (milliseconds): 345600000 (unchanged)",
        "  Places ever granted: 1 -> 2",
        "  Bundle: the order -> a receipt",
        "  Ledger: a live ticket (unchanged)",
        "  Cleanup clock: Stripe (unchanged)",
        "  Refund requests: 0 (unchanged)",
        "  Payment row: no row -> a final row",
        "  Order checks that the model records: pass -> fail",
        report.output,
      ].join("\n"),
    );
  });

  it("reports the actual runs even if the expected fault differs", async () => {
    using dir = tempDir();
    const check = {
      ...control(dir.path),
      module: "TwoWorkers",
      name: "a run taking a live claim",
      witnesses: [[{ owner: "w1" }, { owner: "w2" }]],
    } as const;
    const file = await saveTrace(
      dir.path,
      {
        expired: false,
        owner: "w1",
        staleRelease: false,
        w1: "active",
        w2: "replaced",
      },
      {
        expired: false,
        owner: "none",
        staleRelease: true,
        w1: "active",
        w2: "done",
      },
    );
    await expect(requireVerdict(report, check)).rejects.toThrow(
      [
        `The trace does not show ${check.name}. Read ${file}.`,
        stepHeading,
        "  Lease: current (unchanged)",
        "  Owner: the first run -> nobody",
        "  Stale release mark: off -> on",
        "  First run: active (unchanged)",
        "  Second run: replaced -> done",
        report.output,
      ].join("\n"),
    );
  });

  it("logs the stored flags and claims together on an expected violation", async () => {
    using dir = tempDir();
    const check = {
      ...control(dir.path),
      module: "NotificationFlagLease",
      name: "a claim without capture",
      witnesses: [[{ email: 2 }, { email: 0, emailLease: "none" }]],
    } as const;
    await saveTrace(
      dir.path,
      {
        email: { "#bigint": "2" },
        emailLease: "none",
        webhooks: one,
        webhooksLease: "none",
      },
      {
        email: zero,
        emailLease: "none",
        webhooks: zero,
        webhooksLease: "w2",
      },
    );
    using log = stub(console, "log", () => {});
    await requireVerdict(report, check);
    const message = [
      "Expected counterexample for NotificationFlagLease: a claim without capture.",
      stepHeading,
      "  Stored email flag: admin (2, orange) -> clear (0)",
      "  Email lease: unclaimed (unchanged)",
      "  Stored webhook flag: online (1, red) -> clear (0)",
      "  Webhook lease: unclaimed -> with the second recovery",
    ].join("\n");
    expect(log.calls.map(({ args }) => args)).toEqual([[message]]);
  });

  it("quotes unfamiliar values and fields without a guessed meaning", async () => {
    using dir = tempDir();
    await saveTrace(dir.path, {
      email: "2",
      emailLease: "sent",
      extra: "bad\nvalue",
    });
    const run = (module: string) =>
      requireVerdict(initialReport, proof(dir.path, module, "initial"));
    await expect(run("NotificationFlagLease")).rejects.toThrow(
      '  Stored email flag: "2"\n  Email lease: sent\n  "extra": "bad\\nvalue"',
    );
    await expect(run("WordSample")).rejects.toThrow(
      '  "email": "2", "emailLease": "sent", "extra": "bad\\nvalue"',
    );
  });

  it("keeps the proof error and checker report if the trace is absent or incomplete", async () => {
    using dir = tempDir();
    const check = proof(dir.path, "TwoWorkers", "step");
    const label = "TwoWorkers: unrestricted safety step";
    const file = join(dir.path, "artifacts", "violation1.itf.json");
    await expect(requireVerdict(report, check)).rejects.toThrow(
      `${label} failed. Read ${dir.path}.\nCannot read the ITF trace for ${label}. Read ${file}.\n${report.output}`,
    );
    await saveTrace(dir.path, { owner: "w2" });
    await expect(requireVerdict(report, check)).rejects.toThrow(
      `${label} failed. Read ${dir.path}.\nThe trace does not match the step check.\n${report.output}`,
    );
  });
});
