// effects: pure
import * as v from "valibot";
import { parseOrNull } from "#shared/validation/parse.ts";

const Action = v.optional(
  v.picklist(["unsubscribe", "resubscribe", "forget"]),
  "unsubscribe",
);

export type UnsubscribeAction = v.InferOutput<typeof Action>;

/** Older forms omit action. A submitted action must name one choice. */
export const unsubscribeActionOrNull = (
  form: URLSearchParams,
): UnsubscribeAction | null => {
  const actions = form.getAll("action");
  return actions.length > 1 ? null : parseOrNull(Action, actions[0]);
};
