import { Given } from "#test-utils/cucumber.ts";
import { requiredSpecRunsPath } from "./record-step.ts";

const branchResult = (label: string): string => {
  if (label === "first") return "first";
  return "second";
};

Given("branch {string} runs", async (label: string) => {
  const chosen = branchResult(label);
  const covDir = Deno.env.get("DENO_COVERAGE_DIR") ?? "unset";
  await Deno.writeTextFile(requiredSpecRunsPath(), `${chosen}:${covDir}\n`, {
    append: true,
  });
});
