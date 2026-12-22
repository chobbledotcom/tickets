import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { STRIPE_MOCK_VERSION } from "#scripts/stripe-mock/install.ts";
import { codeLines, workflowFiles, yamlFile } from "./workflow-yaml.ts";

const VERSION_NAME = "STRIPE_MOCK_VERSION";
const cacheKey = (version: string) => `key: stripe-mock-${version}-linux-amd64`;

const linesOf = (text: string) => codeLines(text).map((line) => line.trim());

describe("workflow stripe-mock version", () => {
  it("keys every workflow cache by the release the harness pins", () => {
    for (const { path, text } of workflowFiles()) {
      const lines = linesOf(text);
      if (!lines.includes("path: .bin")) continue;
      expect(lines, path).toContain(
        `${VERSION_NAME}: "${STRIPE_MOCK_VERSION}"`,
      );
      const keys = lines.filter((line) => line.startsWith("key: stripe-mock-"));
      expect(new Set(keys), path).toEqual(
        new Set([cacheKey(`\${{ env.${VERSION_NAME} }}`)]),
      );
    }
  });

  it("uses the pinned release in the guide video action", () => {
    const action = yamlFile(".github/actions/publish-guide-videos/action.yml");
    expect(linesOf(action.text)).toContain(cacheKey(STRIPE_MOCK_VERSION));
  });
});
