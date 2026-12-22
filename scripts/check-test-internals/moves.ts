/** A retired model can split its imports across its fixtures and tests.
 * Each occurrence in a base file can cover one file in the same family. */
import { join } from "@std/path";
import { compact, requiredMapValue, unique, uniqueBy } from "#fp";
import { carriesPureMarker } from "#scripts/check-effects/effects.ts";
import { AliasesSchema } from "#scripts/check-imports/run.ts";
import { type Counts, countsByPath } from "#scripts/check-runner.ts";
import { countBy } from "#scripts/count-by.ts";
import { hasOwnKey, mapFileIo, mapSubprocessIo } from "#scripts/fp.ts";
import { lstatOrNull, readTextFileOrNull } from "#scripts/not-found.ts";
import { gitNullPaths, gitStdoutOrThrow } from "#scripts/precommit/git.ts";
import { toDisplayPath } from "#scripts/project-root.ts";
import type { MoveRequest } from "#scripts/registry-ratchet/run.ts";
import { parseJson } from "#shared/validation/parse.ts";
import { type InternalsContext, internalImports } from "./rules.ts";

const EVIDENCE = "test/shared/evidence";
const MODELS = "scripts/verify-models";

/** These names identify predecessors, not an allowance. The base must hold
 * the old file and not the new one. The working tree must do the reverse. */
/* jscpd:ignore-start -- static data, not code */
const FAMILIES = [
  {
    fixtures: [
      "attendee-capacity",
      "attendee-capacity-facts",
      "attendee-capacity-seed",
      "attendee-capacity-service",
      "shared-group-capacity",
    ],
    tests: ["attendee-capacity.test", "shared-group-capacity.test"],
  },
  { fixtures: ["hidden-answers"], tests: ["hidden-answers.test"] },
  {
    fixtures: [
      "stock-allocations",
      "stock-extras",
      "stock-fixtures",
      "stock-item-commands",
      "stock-kit-observed",
      "stock-link-model",
      "stock-listing-facts",
      "stock-listing-observed",
      "stock-location-commands",
      "stock-reservation-commands",
      "stock-supply",
    ],
    tests: [
      "stock-catalogue-impact.test",
      "stock-command-evidence",
      "stock-extras.test",
      "stock-item-commands.test",
      "stock-kit-links.test",
      "stock-listing-links.test",
      "stock-location-commands.test",
    ],
  },
  {
    fixtures: [
      "subscriptions/cancellation",
      "subscriptions/cancellation-checkout",
      "subscriptions/cancellation-checkout-attempt",
      "subscriptions/cancellation-facts",
      "subscriptions/cancellation-owner",
      "subscriptions/cancellation-owner-fixture",
      "subscriptions/cancellation-support",
      "subscriptions/checkout",
      "subscriptions/checkout-admission",
      "subscriptions/checkout-facts",
      "subscriptions/checkout-provider",
      "subscriptions/checkout-storage",
      "subscriptions/journey",
      "subscriptions/records",
      "subscriptions/records-facts",
      "subscriptions/records-observation",
      "subscriptions/records-operations",
      "subscriptions/records-projection",
      "subscriptions/renewal-cases",
      "subscriptions/renewal-facts",
      "subscriptions/renewal-observations",
      "subscriptions/renewals",
    ],
    tests: [
      "subscriptions/cancellation-fixture",
      "subscriptions/cancellation.test",
      "subscriptions/checkout-boundaries.test",
      "subscriptions/checkout.test",
      "subscriptions/records.test",
      "subscriptions/renewals.test",
    ],
  },
];
/* jscpd:ignore-end */

interface Move {
  family: number;
  from: string;
  to: string;
}

const reservationFixture = "test/shared/db/stock/reservations.ts";

const PREDECESSORS: Move[] = FAMILIES.flatMap(({ fixtures, tests }, family) => [
  ...fixtures.map((name) => ({
    family,
    from: `${MODELS}/${name}.ts`,
    to:
      name === "stock-allocations"
        ? reservationFixture
        : `${EVIDENCE}/fixtures/${name.replace("stock-link-model", "stock-links")}.ts`,
  })),
  ...tests.map((name) => ({
    family,
    from: `test/${MODELS}/${name}.ts`,
    to: `${EVIDENCE}/${name}.ts`,
  })),
]);

const retiredFiles = async ({ root, run, mergeBase }: MoveRequest) => {
  const paths = await gitNullPaths(run, [
    "ls-tree",
    "-rz",
    "--name-only",
    mergeBase,
    "--",
    MODELS,
    `test/${MODELS}`,
    EVIDENCE,
    reservationFixture,
  ]);
  const base = new Set(paths);
  const candidates = uniqueBy((move: Move) => move.from)(
    PREDECESSORS.filter(({ from, to }) => base.has(from) && !base.has(to)),
  );
  return compact(
    await mapFileIo(async (move: Move) =>
      (await lstatOrNull(join(root, move.from))) === null ? move : null,
    )(candidates),
  );
};

interface Load {
  family: number;
  path: string;
  target: string;
}

const byTarget = ({ family, target }: Load) => JSON.stringify([family, target]);

/** Read the old pure marker only for modules that occur on both sides. */
const overlap = async (
  before: Load[],
  after: Load[],
  show: (path: string) => Promise<string>,
): Promise<Counts> => {
  const available = countBy(byTarget)(before);
  const groups = Map.groupBy(after, (load) => byTarget(load));
  const retained = [...groups].flatMap(([key, group]) =>
    group.slice(0, available[key] ?? 0),
  );
  const targets = unique(retained.map(({ target }) => target));
  const marked = await mapSubprocessIo(async (target: string) =>
    carriesPureMarker(await show(target)) ? target : null,
  )(targets);
  const pure = new Set(compact(marked));
  return countsByPath(retained.filter(({ target }) => !pure.has(target)));
};

export const evidenceMoves = async (
  request: MoveRequest,
  context: InternalsContext,
): Promise<Counts> => {
  const { base, mergeBase, pending, root, run } = request;
  const added = new Map(
    Object.keys(pending)
      .filter((path) => !hasOwnKey(base, path))
      .map((path) => [toDisplayPath(root, path), path]),
  );
  if (!PREDECESSORS.some(({ to }) => added.has(to))) return {};
  const retired = await retiredFiles(request);
  const moves = retired.filter(({ to }) => added.has(to));
  if (moves.length === 0) return {};
  const families = new Set(moves.map(({ family }) => family));
  const show = (path: string) =>
    gitStdoutOrThrow(run, ["show", `${mergeBase}:${path}`]);
  const original = {
    ...context,
    aliases: parseJson(AliasesSchema, await show("deno.json")),
    pure: new Set<string>(),
  };
  const sources = retired.filter(({ family }) => families.has(family));
  const before = await mapSubprocessIo(async ({ family, from }: Move) =>
    internalImports(from, await show(from), original).map(({ target }) => ({
      family,
      path: from,
      target,
    })),
  )(sources);
  const after = await mapFileIo(async ({ family, to }: Move) => {
    const path = requiredMapValue(added, to);
    const text = await readTextFileOrNull(join(root, to));
    if (text === null) return [];
    return internalImports(to, text, context).map(({ target }) => ({
      family,
      path,
      target,
    }));
  })(moves);
  const current = after.flat();
  const moved = Object.fromEntries(current.map(({ path }) => [path, 0]));
  return { ...moved, ...(await overlap(before.flat(), current, show)) };
};
