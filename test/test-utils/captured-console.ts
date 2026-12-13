import { setTimeout } from "node:timers/promises";
import { expect } from "@std/expect";
import { stub } from "@std/testing/mock";

/** Run something with the console captured, keeping each stream apart. */
export const capturingConsole = async <T>(
  run: () => T | Promise<T>,
): Promise<{ errors: string[]; logs: string[]; value: T }> => {
  const logs: string[] = [];
  const errors: string[] = [];
  using _log = stub(console, "log", (line?: unknown) => {
    logs.push(String(line));
  });
  using _error = stub(console, "error", (line?: unknown) => {
    errors.push(String(line));
  });

  return { errors, logs, value: await run() };
};

/** The guard sends its console report after the request returns. */
export const expectDeferredError = async (
  message: string,
  run: () => Promise<void>,
): Promise<void> => {
  using errors = stub(console, "error");
  await run();
  await setTimeout(0);
  expect(errors.calls.flatMap(({ args }) => args.map(String))).toEqual(
    expect.arrayContaining([expect.stringContaining(message)]),
  );
};
