import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";

const readTest = () => Deno.readTextFile(".github/workflows/test.yml");

describe("test workflow concurrency", () => {
  it("groups runs by branch", async () => {
    expect(await readTest()).toMatch(
      /concurrency:\n {2}group: test-\$\{\{ github\.ref \}\}\n/,
    );
  });

  it("cancels an outdated pull request run but never a merge queue run", async () => {
    expect(await readTest()).toMatch(
      /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/,
    );
  });
});
