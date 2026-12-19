import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
const producer = "scripts/verify-models/stock-catalogue-impact.ts";
const decision = "src/shared/stock/catalogue-impact.ts";

export const stockCatalogueImpact: ModelGuide = {
  badOutcome:
    "Booking 9 replaces booking 8 after the preview. The total stays at six lamps. The old confirmation lets the edit go ahead for the wrong booking.",
  cast: [
    { meaning: "A stock item with accessories.", term: "kit" },
    {
      meaning: "A reservation for one or more places on a listing.",
      term: "booking",
    },
    {
      meaning:
        "The stock needs of each affected booking before and after an edit.",
      term: "preview",
    },
    {
      meaning:
        "The code that comes with a preview. It identifies the edit and the effects that staff can review.",
      term: "confirmation",
    },
  ],
  claim:
    "A stock link edit needs confirmation only if it changes the stock needs of a booking.",
  limits: [
    "These examples use one accessory and selected bookings. They assume that the app supplies the correct rows in a stable order.",
    "The check covers the decision, not the database query, locks, writes or HTTP. A code does not prove that a person read the preview.",
  ],
  module: "StockCatalogueImpact",
  safety:
    "Only the exact edit and the current effects can use the confirmation from a preview.",
  steps: [
    {
      code: [
        { path: producer, symbol: "requests" },
        { detail: "declaration", path: decision, symbol: "reviewImpact" },
      ],
      rules: ["Init", "Coverage"],
      title: "Review a change from one lamp to two per kit",
      values: [
        { name: "Booking 7", value: "1 lamp to 2 lamps" },
        { name: "Booking 8", value: "2 lamps to 4 lamps" },
      ],
      what: "The first request supplies no code. The app returns a preview. The examples include a different kit with the same effects and different bookings with the same totals.",
    },
    {
      code: [
        { path: producer, symbol: "observations" },
        { detail: "declaration", path: producer, symbol: "factFor" },
      ],
      rules: ["ExactDecision"],
      title: "Try the code again",
      what: "The check compares the proposed edit and every booking with the inputs of the first preview. It does not compare codes to decide what to expect. A refusal must give the current rows and a code that works for those rows. If no booking changes, the edit needs no code.",
    },
    {
      code: [
        { path: producer, symbol: "otherBookingData" },
        { path: producer, symbol: "oldPreviewData" },
      ],
      rules: ["Next", "Safety"],
      title: "Check both permission and refusal",
      what: "A step can select any decision or do nothing. The checker tests the start and one step from every safe state. The controls substitute a wrong response, such as permission for another booking or an old preview after quantities change. Each must fail with a trace that names the example.",
    },
  ],
  title: "Confirm the exact stock change for each booking",
};
/* jscpd:ignore-end */
