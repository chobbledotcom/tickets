import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { SNAPSHOT_PROGRESS } from "#scripts/database-snapshot-lib.ts";
import {
  createSnapshotProgressOutput,
  type SnapshotProgressOutput,
} from "#scripts/database-snapshot-output.ts";
import { collectItems, stateCell } from "#scripts/fp.ts";

describe("database snapshot progress output", () => {
  it("writes stable progress lines when output is redirected", () => {
    const output: string[] = [];
    const progress = createSnapshotProgressOutput({
      terminal: false,
      write: (text) => output.push(text),
    });

    progress.report(SNAPSHOT_PROGRESS.checking);
    progress.report(SNAPSHOT_PROGRESS.syncing);
    progress.stop();

    expect(output.join("")).toBe(
      "[1/4] Checking destination\n[2/4] Syncing remote database\n",
    );
  });

  it("refreshes elapsed time on an active terminal line", async () => {
    using time = new FakeTime(0);
    const output: string[] = [];
    const progress = createSnapshotProgressOutput({
      terminal: true,
      write: (text) => output.push(text),
    });

    progress.report(SNAPSHOT_PROGRESS.checking);
    await time.tickAsync(1_001);
    progress.report(SNAPSHOT_PROGRESS.syncing);
    await time.tickAsync(2_100);
    progress.stop();

    expect(output.join("")).toBe(
      "\r\x1b[2K[1/4] Checking destination" +
        "\r\x1b[2K[1/4] Checking destination (1s)\n" +
        "\r\x1b[2K[2/4] Syncing remote database" +
        "\r\x1b[2K[2/4] Syncing remote database (1s)" +
        "\r\x1b[2K[2/4] Syncing remote database (2s)\n",
    );
  });

  it("can stop before progress starts", () => {
    const progress = createSnapshotProgressOutput({
      terminal: true,
      write: () => {
        throw new Error("write should not be called");
      },
    });

    expect(() => progress.stop()).not.toThrow();
  });

  const writesAroundFailingFinish = (
    trigger: (progress: SnapshotProgressOutput) => void,
  ): string[] => {
    using _time = new FakeTime(0);
    const shouldFail = stateCell(false);
    return collectItems<string>((emit) => {
      const progress = createSnapshotProgressOutput({
        terminal: true,
        write: (text) => {
          emit(text);
          if (shouldFail.get()) throw new Error("broken pipe");
        },
      });

      progress.report(SNAPSHOT_PROGRESS.checking);
      shouldFail.write(true);
      expect(() => trigger(progress)).toThrow("broken pipe");
      shouldFail.write(false);
      progress.stop();
    });
  };

  it("does not re-run a stale finish closure on stop after write throws in report", () => {
    expect(
      writesAroundFailingFinish((progress) =>
        progress.report(SNAPSHOT_PROGRESS.syncing),
      ),
    ).toEqual([`\r\x1b[2K${SNAPSHOT_PROGRESS.checking}`, "\n"]);
  });

  it("does not re-run a stale finish closure on a second stop after write throws", () => {
    expect(writesAroundFailingFinish((progress) => progress.stop())).toEqual([
      `\r\x1b[2K${SNAPSHOT_PROGRESS.checking}`,
      "\n",
    ]);
  });
});
