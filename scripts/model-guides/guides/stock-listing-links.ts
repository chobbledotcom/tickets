import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock-listing-links.ts";
const itemLinks = "src/shared/db/stock/item-listings.ts";
const items = "src/shared/db/stock/items.ts";

export const stockListingLinks: ModelGuide = {
  badOutcome:
    "An operator changes the number of tents for listing Y, but the change lands on listing X. The total across both listings still looks right.",
  cast: [
    { meaning: "Something that a customer can book.", term: "listing" },
    {
      meaning:
        "Something that the warehouse supplies. A bulk item can supply several units. A unit item represents just one.",
      term: "stock item",
    },
    {
      meaning:
        "One stock item and one listing. Their link records the quantity of that item per booking for that listing.",
      term: "pair",
    },
    {
      meaning:
        "The stored state of both items, both listings and all four pairs at one point in time. Zero denotes a pair with no link.",
      term: "snapshot",
    },
  ],
  claim:
    "For each observed command, the result must give the correct verdict. The next snapshot must change only what that command permits.",
  limits: [
    "The observations cover selected commands on items A and B and listings X and Y. A link requires one or two units. The model does not cover all quantities or all possible commands from every state.",
    "An item starts available. The snapshots distinguish bulk, unit, retired and absent. They do not distinguish tracking modes after retirement. They do not record revisions, history or activity logs.",
    "Each transaction finishes before the next starts. The check does not prove database locks or the outcome of a race. It does not check stale pages, HTTP or kit links.",
    "The listing delete takes an existing listing with no other reason to refuse. The model makes no claim about a delete request for a missing listing.",
  ],
  module: "StockListingLinks",
  safety:
    "Each link needs a live item and an existing listing. A unit item supplies only one unit per link. A refusal changes no part of the snapshot.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/stock-listing-observed.ts",
          symbol: "observeLinks",
        },
      ],
      rules: [
        "Ids",
        "ItemStates",
        "Snapshot",
        "Before",
        "After",
        "Current",
        "CommandInScope",
        "FactDomain",
        "Init",
      ],
      title: "Start with two items and two listings",
      values: [
        { name: "itemA", value: "bulk" },
        { name: "itemB", value: "unit" },
        { name: "unitsAX", value: "0" },
      ],
      what: "Both listings exist. Neither has a link yet. The producer reads the initial rows and the rows after each call. With no other writer, that result also supplies the next call's first snapshot. The command verdict comes from the call itself.",
    },
    {
      code: [
        { path: itemLinks, symbol: "attachStockItemListing" },
        { path: itemLinks, symbol: "updateStockItemListing" },
        { path: itemLinks, symbol: "listingLinkOps" },
      ],
      rules: ["Row", "Units", "LinkVerdict", "WrittenUnits"],
      title: "Change one pair",
      values: [
        { name: "action", value: "update" },
        { name: "item", value: "1 (A)" },
        { name: "listing", value: "2 (Y)" },
        { name: "quantity", value: "2" },
      ],
      what: "To add a link, both rows must exist. The item must not be retired. To update or remove a link, that exact pair must exist. An update from one to two for A and Y must keep the quantity for A and X. Both pairs of B must also stay unchanged.",
    },
    {
      code: [
        { path: items, symbol: "stockItemWrites" },
        { path: items, symbol: "transitionStockItem" },
        { path: items, symbol: "deleteStockItem" },
        {
          path: "src/shared/listings-actions.ts",
          symbol: "performListingDelete",
        },
      ],
      rules: ["ItemVerdict", "Verdict", "WrittenItem", "ValidLinks"],
      title: "Keep both ends of each link",
      values: [
        { name: "unitsAY", value: "2" },
        { name: "setUnit on A", value: "listing_quantity_unit" },
        { name: "unitsBX", value: "1" },
        { name: "deleteListing on X", value: "has_stock" },
      ],
      what: "A link that needs two units blocks a switch to unit. Any link blocks retirement of its item and deletion of its listing. Only a retired item can be deleted. A link to the other listing does not block deletion of a listing with no links.",
    },
    {
      code: [{ path: producer, symbol: "stockListingData" }],
      rules: ["Expected", "ApplyCommand", "Next"],
      title: "Compare the whole result",
      what: "A step can choose any observation whose whole first snapshot matches the current state. The model derives the expected verdict and every field from that state and the command. It compares them with the observed verdict and final snapshot. An idle step changes nothing.",
    },
    {
      code: [
        { path: producer, symbol: "wrongPairData" },
        { path: producer, symbol: "detachBothData" },
        { path: producer, symbol: "retiredLinkedData" },
        { path: producer, symbol: "invalidBeforeData" },
      ],
      rules: ["Safety"],
      title: "Check the start and each possible next step",
      what: "The checker first tests the initial state. It then tests one step from any state that satisfies the safety rules. Four controls must fail with a trace: an update to the wrong pair, a detach that clears both items on X, retirement with a surviving link, and a start that breaks the link rules.",
    },
  ],
  title: "Keep stock quantities on the right listing",
};
/* jscpd:ignore-end */
