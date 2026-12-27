// effects: pure

import { t } from "#i18n";
import type { Missing, Refused } from "#shared/rest/record-contract.ts";
import { CostReplayMismatchError, isServiceCostRefusal } from "./cost-rules.ts";
import { costRefusalMessage } from "./draft.ts";
import { ServicingInputError, ServicingNotFoundError } from "./errors.ts";
import { StaleServicingEditError } from "./rules.ts";

/** Only a known refusal can expose its message to the caller. */
export const serviceWriteFailure = (error: unknown): Missing | Refused => {
  if (error instanceof ServicingNotFoundError) return { kind: "not-found" };
  if (error instanceof StaleServicingEditError) {
    return {
      kind: "refused",
      message: t("servicing.error.event_changed"),
      status: 409,
    };
  }
  if (error instanceof ServicingInputError) {
    return { kind: "refused", message: error.message };
  }
  if (!isServiceCostRefusal(error)) throw error;
  return {
    kind: "refused",
    message: costRefusalMessage(error),
    status: error instanceof CostReplayMismatchError ? 409 : 400,
  };
};
