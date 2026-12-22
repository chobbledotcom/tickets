import type { ModelGuide } from "#scripts/model-guides/types.ts";

/** Hidden ticket answers must stay visible in the warning and delete only when
 * still hidden and unchanged. */
/* jscpd:ignore-start -- static data, not code */
export const hiddenAnswers: ModelGuide = {
  badOutcome:
    "A stale confirmation page deletes an answer that another session edited or re-booked, or a cleared unbooked answer drops out of the warning.",
  cast: [
    {
      meaning:
        "Booked quantity of the line: one hides ticket one, and two books ticket one.",
      term: "qty",
    },
    {
      meaning:
        "Current answer stored in attendee_answers for ticket one: none, v1, or v2.",
      term: "current",
    },
    {
      meaning:
        "Original answer stored in answers_at_booking for ticket one: none or v1.",
      term: "original",
    },
    {
      meaning:
        "The current text that the confirmation page captured when the operator opened it.",
      term: "snapshot",
    },
    {
      meaning:
        "Model-only verdict flags that stay FALSE once any warning or delete observation breaks its law.",
      term: "warningSafe and deleteSafe",
    },
  ],
  claim:
    "This page follows one per-ticket answer on ticket one across quantity changes, edits, and confirmed deletes. A hidden answer stays in the warning even after staff clear its current text. A confirmed delete removes both the current answer and its original only when the ticket is still hidden and its current text still matches the snapshot.",
  limits: [
    "The examples use one attendee, one listing, one per-ticket question, quantities one and two, and answer labels none, v1, and v2.",
    "They do not prove multiple lines, concurrent SQL transactions, or authentication rules.",
    "The model checks safety. It does not prove that an operator eventually deletes a hidden answer.",
  ],
  module: "HiddenAnswers",
  safety:
    "countHiddenLineAnswers and sealedLineAnswersPart agree with IsHidden on every state. deleteHiddenLineAnswers removes rows only when qty is one and current matches snapshot. A matched delete clears both tables. A mismatched or booked delete changes neither table.",
  steps: [
    {
      code: [
        {
          path: "scripts/verify-models/hidden-answers.ts",
          symbol: "observeHiddenAnswers",
        },
      ],
      rules: ["Init", "TypeOK", "Coverage"],
      title: "Start with two booked tickets",
      values: [
        { name: "qty", value: "2" },
        { name: "current", value: "v1" },
        { name: "original", value: "v1" },
        { name: "warningSafe", value: "TRUE" },
        { name: "deleteSafe", value: "TRUE" },
      ],
      what: "The model starts after a two-ticket booking where ticket one holds v1 in both tables. Coverage confirms that every state and snapshot has an observed SQLite fact.",
    },
    {
      code: [
        {
          path: "src/shared/db/questions/attendee-answers/hidden.ts",
          symbol: "countHiddenLineAnswers",
        },
        {
          path: "src/shared/db/questions/attendee-answers/at-booking.ts",
          symbol: "sealedLineAnswersPart",
        },
      ],
      rules: [
        "ObserveWarning",
        "MatchesState",
        "WarningAgrees",
        "HasText",
        "IsHidden",
      ],
      title: "Check the warning count and detail scopes",
      values: [
        {
          name: "booked state",
          value: "qty = 2, current = v1 -> hiddenCount = 0, inBooked = TRUE",
        },
        {
          name: "cleared hidden state",
          value:
            "qty = 1, current = none, original = v1 -> hiddenCount = 1, inHidden = TRUE",
        },
      ],
      what: "ObserveWarning checks the warning count, the booked answers on Overview and the hidden answers on the delete page against IsHidden. A cleared answer whose original remains still counts as hidden once qty drops to one.",
    },
    {
      code: [
        {
          path: "src/shared/db/questions/attendee-answers/hidden.ts",
          symbol: "deleteHiddenLineAnswers",
        },
      ],
      rules: ["ConfirmDelete", "DeleteAgrees", "Safety"],
      title: "Delete only when still hidden and unchanged",
      values: [
        {
          name: "matched hidden delete",
          value:
            "qty = 1, current = v1, snapshot = v1 -> deletedRows = 2, both cleared",
        },
        {
          name: "stale snapshot",
          value:
            "qty = 1, current = v2, snapshot = v1 -> deletedRows = 0, both kept",
        },
        {
          name: "re-booked ticket",
          value:
            "qty = 2, current = v1, snapshot = v1 -> deletedRows = 0, both kept",
        },
      ],
      what: "ConfirmDelete runs deleteHiddenLineAnswers for any captured snapshot. The batch removes both tables only when qty is one and current equals snapshot. Any other case changes nothing.",
    },
    {
      code: [
        {
          path: "scripts/verify-models/hidden-answers.ts",
          symbol: "observeHiddenAnswers",
        },
      ],
      rules: ["LowerQuantity", "RaiseQuantity", "EditBookedAnswer", "Next"],
      title: "Lower, raise, or edit the booked ticket",
      values: [
        {
          name: "LowerQuantity",
          value: "qty moves from 2 to 1; stored answers stay",
        },
        {
          name: "RaiseQuantity",
          value: "qty moves from 1 to 2; stored answers return",
        },
        {
          name: "EditBookedAnswer",
          value: "while qty = 2, current changes among none, v1, v2",
        },
      ],
      what: "Staff can lower the quantity to hide ticket one, raise it back to restore ticket one, or edit and clear the booked answer. Next permits any of these steps or a stutter pause.",
    },
  ],
  title:
    "Keeping hidden ticket answers safe across quantity changes and deletes",
};
/* jscpd:ignore-end */
