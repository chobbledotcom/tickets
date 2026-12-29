import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import {
  failAfterCleanups,
  releaseWhenStarted,
  removeIfPresent,
  runCleanups,
  waitForAll,
  withCleanup,
  withTempDirectory,
} from "#scripts/cleanup.ts";
import { collectItemsAsync } from "#scripts/fp.ts";
import { pathExists } from "#scripts/not-found.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { withScratchDir } from "#scripts/scratch.ts";

const failingCleanup =
  (calls: string[], name: string, error: unknown) => () => {
    calls.push(name);
    throw error;
  };

describe("script cleanup", () => {
  it("runs cleanup tasks in order after a successful task", async () => {
    const calls: string[] = [];

    const result = await withCleanup(() => {
      calls.push("task");
      return Promise.resolve(42);
    }, [
      () => {
        calls.push("stripe");
      },
      () => {
        calls.push("state");
      },
      () => {
        calls.push("assets");
      },
    ]);

    expect(result).toBe(42);
    expect(calls).toEqual(["task", "stripe", "state", "assets"]);
  });

  it("attempts every cleanup and aggregates their errors", async () => {
    const calls: string[] = [];
    const stripeError = new Error("stripe stop failed");
    const assetError = new Error("asset removal failed");

    const error = await runCleanups([
      failingCleanup(calls, "stripe", stripeError),
      () => {
        calls.push("state");
      },
      failingCleanup(calls, "assets", assetError),
    ]).catch((error) => error);

    expect(calls).toEqual(["stripe", "state", "assets"]);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).message).toBe("Multiple errors occurred");
    expect((error as AggregateError).errors).toEqual([stripeError, assetError]);
  });

  it("preserves the task error together with cleanup errors", async () => {
    const taskError = new Error("tests failed");
    const stripeError = new Error("stripe stop failed");
    const stateError = new Error("state cleanup failed");

    const error = await withCleanup(
      () => Promise.reject(taskError),
      [() => Promise.reject(stripeError), () => Promise.reject(stateError)],
    ).catch((error) => error);

    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).message).toBe("Multiple errors occurred");
    expect((error as AggregateError).errors).toEqual([
      taskError,
      stripeError,
      stateError,
    ]);
  });

  it("rethrows one task error unchanged after cleanup", async () => {
    const taskError = new Error("tests failed");
    let cleaned = false;

    const error = await withCleanup(
      () => Promise.reject(taskError),
      [
        () => {
          cleaned = true;
        },
      ],
    ).catch((error) => error);

    expect(cleaned).toBe(true);
    expect(error).toBe(taskError);
  });

  it("rethrows one cleanup AggregateError unchanged", async () => {
    const cleanupError = new AggregateError(
      [new Error("dispose failed"), new Error("remove failed")],
      "asset cleanup failed",
    );

    const error = await withCleanup(
      () => Promise.resolve("finished"),
      [() => Promise.reject(cleanupError)],
    ).catch((error) => error);

    expect(error).toBe(cleanupError);
  });

  it("accepts a generated file that is already gone", async () => {
    await expect(
      removeIfPresent("generated.js", () =>
        Promise.reject(new Deno.errors.NotFound("already removed")),
      ),
    ).resolves.toBe(undefined);
  });

  it("surfaces generated file removal failures", async () => {
    const removeError = new Deno.errors.PermissionDenied("cannot remove");

    await expect(
      removeIfPresent("generated.js", () => Promise.reject(removeError)),
    ).rejects.toBe(removeError);
  });

  it("preserves setup and rollback failures", async () => {
    const setupError = new Error("setup failed");
    const rollbackError = new Error("rollback failed");
    const result = failAfterCleanups(setupError, [
      () => Promise.reject(rollbackError),
    ]).catch((error) => error);

    const error = await result;
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toEqual([
      setupError,
      rollbackError,
    ]);
  });

  it("uses Deno remove by default", async () => {
    const paths: Array<string | URL> = [];
    using _remove = stub(Deno, "remove", (path) => {
      paths.push(path);
      return Promise.resolve();
    });

    await removeIfPresent("generated.js");

    expect(paths).toEqual(["generated.js"]);
  });

  it("starts the task synchronously before awaiting cleanup", async () => {
    const { items: events, result } = await collectItemsAsync<string, string>(
      (emit) => {
        const pending = withCleanup(() => {
          emit("task started");
          return Promise.resolve("done");
        }, [
          () => {
            emit("cleaned");
          },
        ]);
        emit("after call");
        return pending;
      },
    );

    expect(result).toBe("done");
    expect(events).toEqual(["task started", "after call", "cleaned"]);
  });

  it("runs cleanups when the task throws synchronously", async () => {
    const syncError = new Error("sync boom");
    const { items: events, result: error } = await collectItemsAsync<
      string,
      unknown
    >((emit) =>
      withCleanup((): Promise<never> => {
        emit("task threw");
        throw syncError;
      }, [
        () => {
          emit("cleaned");
        },
      ]).catch((thrown: unknown) => thrown),
    );

    expect(error).toBe(syncError);
    expect(events).toEqual(["task threw", "cleaned"]);
  });

  it("creates and cleans up a temporary directory even when body removes it", async () => {
    const created = await withTempDirectory(
      { prefix: "tickets-cleanup-test-" },
      async (dir) => {
        expect(await pathExists(dir)).toBe(true);
        return dir;
      },
    );
    expect(await pathExists(created)).toBe(false);

    const removedByBody = await withTempDirectory(
      { prefix: "tickets-cleanup-gone-" },
      async (dir) => {
        await Deno.remove(dir, { recursive: true });
        return dir;
      },
    );
    expect(await pathExists(removedByBody)).toBe(false);
  });

  it("removes the project scratch tree even when the caller throws", async () => {
    const seen: string[] = [];
    await expect(
      withScratchDir("tickets-cleanup-throw-", async (dir) => {
        seen.push(dir);
        await Deno.writeTextFile(`${dir}/partial`, "unfinished");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(seen).toEqual([
      expect.stringContaining(`${projectRoot}/.scratch/tickets-cleanup-throw-`),
    ]);
    expect(await pathExists(seen[0]!)).toBe(false);
  });
});

describe("releaseWhenStarted", () => {
  /** A resource that takes a moment to arrive, like a spawned mock server. */
  const arrivesLater = <T>(value: T): Promise<T> =>
    new Promise((resolve) => setTimeout(() => resolve(value), 5));

  it("releases a resource that only finished starting after the failure", async () => {
    const stopped: string[] = [];
    const starting = arrivesLater("mock");
    const cleanup = releaseWhenStarted(starting, (started) => {
      stopped.push(started);
    });

    // The work fails immediately — long before the resource is up. This is the
    // case a "did it finish yet" check gets wrong, leaving the process behind.
    await expect(
      withCleanup(() => Promise.reject(new Error("setup failed")), [cleanup]),
    ).rejects.toThrow("setup failed");

    expect(stopped).toEqual(["mock"]);
  });

  it("releases a resource that had already started", async () => {
    const stopped: string[] = [];
    const cleanup = releaseWhenStarted(Promise.resolve("mock"), (started) => {
      stopped.push(started);
    });

    await withCleanup(() => Promise.resolve("done"), [cleanup]);

    expect(stopped).toEqual(["mock"]);
  });

  it("releases nothing when the resource never started", async () => {
    let released = 0;
    const cleanup = releaseWhenStarted(
      Promise.reject(new Error("could not start")),
      () => {
        released += 1;
      },
    );

    await expect(
      withCleanup(() => Promise.resolve("done"), [cleanup]),
    ).rejects.toThrow("could not start");

    expect(released).toBe(0);
  });

  it("reports a failed start alongside the failure that came first", async () => {
    const cleanup = releaseWhenStarted(
      Promise.reject(new Error("could not start")),
      () => {},
    );

    // Both went wrong at once. Neither may be dropped: the setup failure says
    // what stopped the run, the start failure says why the resource is missing.
    const error = await withCleanup(
      () => Promise.reject(new Error("setup failed")),
      [cleanup],
    ).catch((thrown: unknown) => thrown as AggregateError);

    expect(error.errors.map((each: Error) => each.message)).toEqual([
      "setup failed",
      "could not start",
    ]);
  });

  it("surfaces a failure to release the resource", async () => {
    const cleanup = releaseWhenStarted(arrivesLater("mock"), () => {
      throw new Error("could not stop the mock");
    });

    await expect(
      withCleanup(() => Promise.resolve("done"), [cleanup]),
    ).rejects.toThrow("could not stop the mock");
  });

  it("waits for all work in waitForAll and raises every collected rejection", async () => {
    expect(
      await waitForAll([Promise.resolve("a"), Promise.resolve("b")]),
    ).toEqual(["a", "b"]);

    const later = Promise.withResolvers<string>();
    const settledOrder: string[] = [];
    const finishLater = async (): Promise<string> => {
      const value = await later.promise;
      // single-assignment-ignore: records sibling settlement order in test
      settledOrder.push(value);
      return value;
    };
    const pending = waitForAll([
      Promise.reject(new Error("first")),
      finishLater(),
    ]);
    await Promise.resolve();
    later.resolve("second");
    await expect(pending).rejects.toThrow("first");
    expect(settledOrder).toEqual(["second"]);
  });
});
