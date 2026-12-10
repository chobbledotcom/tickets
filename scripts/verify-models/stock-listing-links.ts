import { once } from "#fp";
import { tlaRecordModuleFor } from "#scripts/verify-models/data.ts";
import {
  type LinkCommand,
  type LinkFault,
  observeLinks,
} from "#scripts/verify-models/stock-listing-observed.ts";
import { requireValue } from "#shared/required-value.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  action: "Str",
  afterA: "Str",
  afterAX: "Int",
  afterAY: "Int",
  afterB: "Str",
  afterBX: "Int",
  afterBY: "Int",
  afterX: "Bool",
  afterY: "Bool",
  beforeA: "Str",
  beforeAX: "Int",
  beforeAY: "Int",
  beforeB: "Str",
  beforeBX: "Int",
  beforeBY: "Int",
  beforeX: "Bool",
  beforeY: "Bool",
  item: "Int",
  listing: "Int",
  outcome: "Str",
  quantity: "Int",
} as const;

const victim = {
  detachBoth: ["detach", 1, 1, 0],
  retiredLinked: ["retire", 1, 0, 0],
  wrongPair: ["update", 1, 2, 2],
} as const satisfies Record<LinkFault, LinkCommand>;

/** One reachable path through the two-item, two-listing graph. Commands after
 * a refusal run against the actual database, not an expected safe state. */
const trail: readonly LinkCommand[] = [
  ["attach", 1, 1, 1],
  ["deleteListing", 0, 1, 0],
  ["attach", 1, 2, 1],
  ["attach", 2, 1, 2],
  ["update", 2, 1, 1],
  ["detach", 2, 1, 0],
  ["attach", 2, 1, 1],
  ["attach", 2, 2, 1],
  ["attach", 2, 1, 2],
  ["update", 2, 1, 2],
  victim.wrongPair,
  ["deleteListing", 0, 2, 0],
  ["setUnit", 1, 0, 0],
  ["deleteItem", 1, 0, 0],
  victim.detachBoth,
  ["deleteListing", 0, 1, 0],
  victim.retiredLinked,
  ["detach", 2, 1, 0],
  ["deleteListing", 0, 1, 0],
  ["attach", 2, 1, 1],
  ["update", 2, 1, 1],
  ["detach", 2, 1, 0],
  ["update", 1, 2, 1],
  ["setBulk", 2, 0, 0],
  ["update", 2, 2, 2],
  ["setUnit", 1, 0, 0],
  ["detach", 1, 2, 0],
  ["retire", 1, 0, 0],
  ["retire", 1, 0, 0],
  ["attach", 1, 2, 1],
  ["deleteItem", 1, 0, 0],
  ["attach", 1, 2, 1],
  ["update", 1, 2, 1],
  ["detach", 1, 2, 0],
  ["setUnit", 1, 0, 0],
  ["setBulk", 1, 0, 0],
  ["retire", 1, 0, 0],
  ["deleteItem", 1, 0, 0],
  ["detach", 2, 2, 0],
  ["deleteListing", 0, 2, 0],
  ["attach", 1, 2, 1],
];
/* jscpd:ignore-end */

const render = tlaRecordModuleFor("StockListingLinksData", [
  "LinkFacts",
  fields,
]);
const clean = once(() => observeLinks(trail));

export const stockListingData = async () => render(await clean());

/** Replay the prefix in a separate database. Substitute only its final step,
 * so later observations do not add another fault to the control. */
const control = (fault: LinkFault) => async () => {
  const facts = await clean();
  const at = trail.indexOf(victim[fault]);
  const changed = await observeLinks(trail.slice(0, at + 1), fault);
  return render(
    facts.with(at, requireValue(changed.at(-1), `No victim for ${fault}`)),
  );
};

export const wrongPairData = control("wrongPair");
export const detachBothData = control("detachBoth");
export const retiredLinkedData = control("retiredLinked");

/** Corrupt the start of the first fact: three units on one pair, which no
 * valid link state allows. The initial check must reject the trail itself. */
export const invalidBeforeData = async () => {
  const facts = await clean();
  const first = requireValue(facts[0], "No first link fact");
  return render(facts.with(0, { ...first, beforeAX: 3 }));
};
