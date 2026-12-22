import { assertEquals } from "@std/assert";
import { lazyRef, mapSequential } from "#fp";
import { itemAt } from "#shared/required-value.ts";

export type Step<State> = { before: State; after: State; outcome: string };

/** Each command sees the rows that its predecessor left, even after refusal. */
export const observedSteps = <Snapshot extends { state: object }, Command>(
  read: () => Promise<Snapshot>,
  send: (command: Command, before: Snapshot) => Promise<string>,
) => {
  const [snapshot, save] = lazyRef(read);
  return mapSequential(async (command: Command) => {
    const before = await snapshot();
    const outcome = await send(command, before);
    const next = read();
    save(next);
    const after: Snapshot["state"] = (await next).state;
    const previous: Snapshot["state"] = before.state;
    return { after, before: previous, outcome };
  });
};

/** Each patch names every permitted change. A refusal keeps the entire row set. */
export const expectStockChanges = async <Command, State extends object>(
  observe: (commands: readonly Command[]) => Promise<Step<State>[]>,
  initial: NoInfer<State>,
  steps: readonly (readonly [
    NoInfer<Command>,
    string,
    Partial<NoInfer<State>>?,
  ])[],
) => {
  const results = await observe(steps.map(([command]) => command));
  assertEquals(results.length, steps.length);
  for (const [index, [command, outcome, changes]] of steps.entries()) {
    const before =
      index === 0
        ? initial
        : itemAt(results, index - 1, `Missing result for step ${index}`).after;
    const after = changes ? { ...before, ...changes } : before;
    assertEquals(
      results[index],
      { after, before, outcome },
      `Command ${index + 1}: ${JSON.stringify(command)}`,
    );
  }
};
