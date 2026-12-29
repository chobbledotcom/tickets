import type { ModelGuide } from "#scripts/model-guides/types.ts";

export const modelRules: ModelGuide = {
  badOutcome: "A good result hides an earlier failure.",
  cast: [{ meaning: "Whether a step met its rule.", term: "verdict" }],
  claim: "The helper keeps the result of each check across later steps.",
  limits: [
    "The caller supplies the law and the observation. This helper has no state of its own.",
  ],
  module: "ModelRules",
  safety: "Both the previous verdict and the current check must pass.",
  steps: [
    {
      code: [],
      rules: ["ChecksStillPass"],
      title: "A step fails",
      what: "A false result makes the verdict false, even if all earlier steps passed.",
    },
    {
      code: [],
      rules: ["ChecksStillPass"],
      title: "A later step passes",
      what: "The previous verdict is false, so the result stays false.",
    },
  ],
  title: "Keep failures visible",
};
