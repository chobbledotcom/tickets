import { modelFrom } from "#scripts/verify-models/spec.ts";

/** Register source evidence and controls without eagerly loading the producer. */
export const modalLifecycleVerification = modelFrom(
  () => import("#scripts/verify-models/modal-lifecycle.ts"),
  {
    context: [
      "verification/ModelRules.tla",
      "scripts/verify-models/modal-lifecycle.ts",
      "scripts/verify-models/modal-lifecycle-matrix.ts",
      "scripts/verify-models/modal-lifecycle-registration.ts",
      "src/ui/client/admin/modal-state.ts",
      "src/ui/client/admin/modal-position.ts",
      "src/ui/client/admin/modal.ts",
    ],
    controls: [
      [
        "two windows sharing one stack rank",
        "initial",
        "duplicateRankModalData",
      ],
      [
        "minimise forgetting the expanded position",
        "step",
        "forgottenPositionModalData",
      ],
      [
        "close reversing the two surviving windows",
        "step",
        "reversedSurvivorsModalData",
      ],
    ],
    data: "modalLifecycleModelData",
    module: "ModalLifecycle",
  },
);
