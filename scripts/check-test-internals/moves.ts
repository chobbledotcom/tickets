/** A retired model can carry each counted import to its own replacement. */
import { join } from "@std/path";
import { compact, groupToMap, requiredMapValue, unique } from "#fp";
import { carriesPureMarker } from "#scripts/check-effects/effects.ts";
import { AliasesSchema } from "#scripts/check-imports/run.ts";
import { type Counts, countsByPath } from "#scripts/check-runner.ts";
import { hasOwnKey, mapFileIo, mapSubprocessIo } from "#scripts/fp.ts";
import { lstatOrNull, readTextFileOrNull } from "#scripts/not-found.ts";
import { gitNullPaths, gitStdoutOrThrow } from "#scripts/precommit/git.ts";
import { toDisplayPath } from "#scripts/project-root.ts";
import type { MoveRequest } from "#scripts/registry-ratchet/run.ts";
import { parseJson } from "#shared/validation/parse.ts";
import { type InternalsContext, internalImports } from "./rules.ts";

const MODELS = "scripts/verify-models";
const CAPACITY = "test/shared/db/attendees/capacity";
const STOCK = "test/shared/db/stock";
const SUBSCRIPTIONS = "test/features/subscriptions";

/** A source has one destination. Several sources can share a destination. */
const DESTINATIONS = {
  "attendee-capacity": `${CAPACITY}/booking-fixture.ts`,
  "attendee-capacity-service": `${CAPACITY}/booking-service.ts`,
  "hidden-answers":
    "test/shared/db/questions/attendee-answers/hidden-fixture.ts",
  "invoice-flow": "test/shared/db/invoices/flow.test.ts",
  "stock-allocations": `${STOCK}/reservations.ts`,
  "stock-extras": `${STOCK}/extras.test.ts`,
  "stock-fixtures": `${STOCK}/fixtures.ts`,
  "stock-item-commands": `${STOCK}/item-commands-fixture.ts`,
  "stock-kit-observed": `${STOCK}/kit-links-fixture.ts`,
  "stock-link-model": `${STOCK}/links-fixture.ts`,
  "stock-listing-observed": `${STOCK}/listing-links-fixture.ts`,
  "stock-location-commands": `${STOCK}/location-commands-fixture.ts`,
  "subscriptions/cancellation-checkout": `${SUBSCRIPTIONS}/cancellation/checkout-fixture.ts`,
  "subscriptions/cancellation-checkout-attempt": `${SUBSCRIPTIONS}/cancellation/checkout-attempt.ts`,
  "subscriptions/cancellation-owner": `${SUBSCRIPTIONS}/cancellation/owner-fixture.ts`,
  "subscriptions/cancellation-owner-fixture": `${SUBSCRIPTIONS}/cancellation/owner-fixture.ts`,
  "subscriptions/checkout-provider": `${SUBSCRIPTIONS}/checkout/provider.ts`,
  "subscriptions/checkout-storage": `${SUBSCRIPTIONS}/checkout/storage.ts`,
  "subscriptions/journey": `${SUBSCRIPTIONS}/checkout/journey.ts`,
  "subscriptions/records-observation": `${SUBSCRIPTIONS}/records/operations.ts`,
  "subscriptions/records-operations": `${SUBSCRIPTIONS}/records/operations.ts`,
  "subscriptions/records-projection": `${SUBSCRIPTIONS}/records/projection.ts`,
  "subscriptions/renewal-observations": `${SUBSCRIPTIONS}/renewals/observations.ts`,
};

interface Move {
  from: string;
  to: string;
}

const moves: Move[] = Object.entries(DESTINATIONS).map(([name, to]) => ({
  from: `${MODELS}/${name}.ts`,
  to,
}));

interface PreviousImport {
  target: string;
  to: string;
}

const targetsByDestination = groupToMap(
  (entry: PreviousImport) => entry.to,
  (entry) => entry.target,
);

export const evidenceMoves = async (
  { base, mergeBase, pending, root, run }: MoveRequest,
  context: InternalsContext,
): Promise<Counts> => {
  const added = new Map(
    Object.keys(pending)
      .filter((path) => !hasOwnKey(base, path))
      .map((path) => [toDisplayPath(root, path), path]),
  );
  const candidates = moves.filter(({ to }) => added.has(to));
  if (candidates.length === 0) return {};
  const destinations = unique(candidates.map(({ to }) => to)).toSorted();
  const paths = await gitNullPaths(run, [
    "ls-tree",
    "-rz",
    "--name-only",
    mergeBase,
    "--",
    MODELS,
    ...destinations,
  ]);
  const original = new Set(paths);
  const replacements = candidates.filter(
    ({ from, to }) => original.has(from) && !original.has(to),
  );
  if (replacements.length === 0) return {};
  const show = (path: string) =>
    gitStdoutOrThrow(run, ["show", `${mergeBase}:${path}`]);
  const previous = {
    ...context,
    aliases: parseJson(AliasesSchema, await show("deno.json")),
    pure: new Set<string>(),
  };
  const before = await mapSubprocessIo(async ({ from, to }: Move) => {
    if (await lstatOrNull(join(root, from))) return [];
    const imports = internalImports(from, await show(from), previous);
    return imports.map(({ target }) => ({ target, to }));
  })(replacements);

  // Count each destination import once, even if two predecessors share it.
  const after = await mapFileIo(async ([to, targets]: [string, string[]]) => {
    const text = await readTextFileOrNull(join(root, to));
    if (text === null) return [];
    const path = requiredMapValue(added, to);
    const available = new Set(targets);
    return internalImports(to, text, context)
      .filter(({ target }) => available.has(target))
      .map(({ target }) => ({ path, target }));
  })([...targetsByDestination(before.flat())]);

  // Only shared targets need a check for a pure marker at the base.
  const retained = after.flat();
  const marked = await mapSubprocessIo(async (target: string) =>
    carriesPureMarker(await show(target)) ? target : null,
  )(unique(retained.map(({ target }) => target)));
  const pure = new Set(compact(marked));
  return countsByPath(retained.filter(({ target }) => !pure.has(target)));
};
