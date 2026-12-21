import { expect } from "@std/expect";
import { beforeEach, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { getDb } from "#db/client.ts";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectSeeOther } from "#test-utils/assertions.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import { createTestDb, describeWithEnv, resetDb } from "#test-utils/db.ts";
import { mockRequest, mockSetupFormRequest } from "#test-utils/request.ts";

describeWithEnv("server (setup concurrency)", { db: true }, () => {
  beforeEach(async () => {
    resetDb();
    await createTestDb();
  });

  it("concurrent setup posts only let one owner commit", async () => {
    let attempts = 0;
    let releaseAttempts!: () => void;
    const bothAttemptsStarted = new Promise<void>((resolve) => {
      releaseAttempts = resolve;
    });
    const originalComplete = settings.setup.complete;
    using _completeStub = stub(
      settings.setup,
      "complete",
      async (...args: Parameters<typeof originalComplete>) => {
        attempts++;
        if (attempts === 2) releaseAttempts();
        await bothAttemptsStarted;
        await originalComplete(...args);
      },
    );

    const getToken = async (): Promise<string> => {
      const response = await handleRequest(mockRequest("/setup/"));
      const token = extractCsrfToken(await response.text());
      if (!token) throw new Error("Setup page did not include a CSRF token");
      return token;
    };

    const [firstToken, secondToken] = await Promise.all([
      getToken(),
      getToken(),
    ]);
    const postSetup = (
      username: string,
      csrfToken: string,
    ): Promise<Response> =>
      handleRequest(
        mockSetupFormRequest(
          {
            adminPassword: "mypassword123",
            adminPasswordConfirm: "mypassword123",
            adminUsername: username,
            country: "GB",
          },
          csrfToken,
        ),
      );

    const responses = await Promise.all([
      postSetup("firstadmin", firstToken),
      postSetup("secondadmin", secondToken),
    ]);

    const [winner, loser] = responses.toSorted((a, b) => a.status - b.status);
    expectSeeOther(winner!, "/setup/complete");
    await expectFormError(loser!, "already set up", 409);
    const count = await getDb().execute(
      sql`SELECT COUNT(*) AS n FROM users AS user`,
    );
    expect(Number(count.rows[0]!.n)).toBe(1);
    const setupDone = await getDb().execute(
      sql`SELECT value FROM settings AS setting WHERE key = ${CONFIG_KEYS.SETUP_COMPLETE}`,
    );
    expect(setupDone.rows.map((row) => row.value)).toEqual(["true"]);
  });
});
