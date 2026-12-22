import { assertEquals } from "@std/assert";
import type { Step } from "#test/shared/db/stock/changes.ts";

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
