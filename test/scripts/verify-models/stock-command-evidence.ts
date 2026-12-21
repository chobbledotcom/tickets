import { assertEquals } from "@std/assert";
import { itemAt } from "#shared/required-value.ts";

type Step<State> = { before: State; after: State; outcome: string };

/** Cancellation changes the claim revision, not the original item revision. */
export const expectedClaim = (
  booking: number,
  quantity: number,
  itemRevision: number,
  cancelled = false,
) => ({
  booking,
  itemRevision,
  quantity,
  revision: cancelled ? 2 : 1,
  status: cancelled ? ("cancelled" as const) : ("reserved" as const),
});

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

type Row = { status: string; revision: number };
export type Attempt<State> = Step<State> & {
  action: string;
  name: string;
  requestRevision: number;
};

/** The first value is the target. The rest are the allowed source statuses. */
type Moves = Readonly<Record<string, readonly [string, ...string[]]>>;

const oldPage = ({ before, requestRevision }: Attempt<Row>) =>
  before.status !== "absent" &&
  requestRevision !== 0 &&
  requestRevision !== before.revision;

export const commandCase = (attempt: Attempt<Row>, contents: string) =>
  [
    attempt.before.status,
    contents,
    attempt.action,
    oldPage(attempt) ? "old" : "current",
  ].join(" ");

/** A stale page takes precedence even when the event itself is illegal. */
const refusal = (attempt: Attempt<Row>, moves: Moves, own: string | null) => {
  const { action, before } = attempt;
  if (before.status === "absent") {
    return action === "putaway" ? "location_missing" : "notFound";
  }
  if (oldPage(attempt)) return "stale";
  const move = moves[action];
  if (move && move.indexOf(before.status, 1) === -1) return "refused";
  if (action === "delete" && before.status !== "retired") return "not_retired";
  return own;
};

export const expectCommand = <State extends Row>(
  attempt: Attempt<State>,
  moves: Moves,
  firstStatus: string,
  own: string | null,
  written: (target: string | undefined) => object,
) => {
  const { action, after, before, name, outcome } = attempt;
  const reason = refusal(attempt, moves, own);
  const target = moves[action]?.[0];
  const revised =
    target !== undefined || action === "save" || action === "move";
  const page = before.status === firstStatus ? 1 : 2;
  const revision =
    before.status === "absent" ? 0 : page + Number(oldPage(attempt));
  assertEquals(
    [attempt.requestRevision, before.revision],
    [revised ? page : 0, revision],
    `${name}: ${action} from the wrong page`,
  );
  const saved = {
    revision: before.revision + Number(revised),
    status: target ?? before.status,
  };
  const row = action === "delete" ? { revision: 0, status: "absent" } : saved;
  assertEquals(
    { after, outcome },
    {
      after: reason ? before : { ...before, ...row, ...written(target) },
      outcome: reason ?? "written",
    },
    `${name}: ${action} from ${before.status}`,
  );
};
