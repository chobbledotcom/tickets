import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { unwrapKeyWithToken } from "#crypto/keys.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { enableQueryLog } from "#db/query-log.ts";
import { getQueryLog } from "#db/query-log-read.ts";
import {
  apiKeysForUserPart,
  createApiKey,
  deleteApiKey,
  findApiKeyForUser,
  readApiKeyAuth,
  touchApiKeyLastUsed,
} from "#features/api-keys/db.ts";
import { withSubrequestAllowance } from "#shared/subrequest-budget.ts";
import { setTouchOverride } from "#shared/test-overrides.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { startDuringWrite } from "#test-utils/db-fault.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { createTestApiKeyFull } from "#test-utils/session.ts";
import { withVirtualBackoff } from "#test-utils/virtual-time.ts";

/** Two keys of user 1, made in order. The second key's token comes from
 * `token`. */
const twoKeys = async (
  firstName: string,
  secondName: string,
  token: () => string = generateSecureToken,
): Promise<{ id: number; second: { apiKey: string; id: number } }> => {
  const { dataKey, id } = await createTestApiKeyFull(firstName);
  return { id, second: await createApiKey(1, secondName, dataKey, token) };
};

const deleteCases = [
  { deleted: true, kept: [], name: "deletes the key of its own user", user: 1 },
  {
    deleted: false,
    kept: ["Kept"],
    name: "refuses to delete another user's key",
    user: 999,
  },
];

describeWithEnv("db > api keys", { db: true }, () => {
  describe("creating and finding a key", () => {
    it("hands back the token once and finds the key by it", async () => {
      const { id, second } = await twoKeys(
        "Test Key",
        "Second",
        () => "fixed-token",
      );

      expect(second).toEqual({ apiKey: "fixed-token", id: id + 1 });
      const auth = await readApiKeyAuth("api-keys-test", "fixed-token");
      expect(auth.limited).toBe(false);
      expect(auth.apiKey).toEqual({
        adminLevel: expect.any(String),
        id: id + 1,
        userId: 1,
        wrappedDataKey: expect.any(String),
      });
    });

    it("wraps the data key under the token, and only that token", async () => {
      const { apiKey } = await createTestApiKeyFull();
      const { apiKey: found } = await readApiKeyAuth("api-keys-test", apiKey);
      if (found === null) throw new Error("the key was not stored");

      const unwrapped = await unwrapKeyWithToken(found.wrappedDataKey, apiKey);
      expect(unwrapped.type).toBe("secret");
      await expect(
        unwrapKeyWithToken(found.wrappedDataKey, "wrong-token"),
      ).rejects.toThrow();
    });

    it("answers null for a token no key carries", async () => {
      expect(
        await readApiKeyAuth("api-keys-test", "nonexistent-token"),
      ).toEqual({ apiKey: null, limited: false });
    });
  });

  describe("listing a user's keys", () => {
    it("lists each key with its decrypted name, oldest first", async () => {
      const { id } = await twoKeys("Key A", "Key B");

      const keys = await readTestPart(apiKeysForUserPart(1));
      expect(
        keys.map(({ id, lastUsed, name }) => ({ id, lastUsed, name })),
      ).toEqual([
        { id, lastUsed: "", name: "Key A" },
        { id: id + 1, lastUsed: "", name: "Key B" },
      ]);
      expect(keys.map((key) => Number.isNaN(Date.parse(key.created)))).toEqual([
        false,
        false,
      ]);
    });

    it("lists nothing for a user with no keys", async () => {
      expect(await readTestPart(apiKeysForUserPart(999))).toEqual([]);
    });

    it("finds one key by id only for its own user", async () => {
      const { id } = await createTestApiKeyFull("Lookup Key");

      expect(await findApiKeyForUser(id, 1)).toEqual({
        id,
        name: "Lookup Key",
      });
      expect(await findApiKeyForUser(id, 999)).toBeNull();
      expect(await findApiKeyForUser(999_999, 1)).toBeNull();
    });

    it("selects only the fields each display read returns", async () => {
      const { id } = await createTestApiKeyFull("Narrow read");

      await withRequestContext(async () => {
        enableQueryLog();
        await readTestPart(apiKeysForUserPart(1));
        await findApiKeyForUser(id, 1);
        expect(getQueryLog().map((entry) => entry.sql)).toEqual([
          "SELECT apiKey.id AS id, apiKey.name AS name, apiKey.created AS created, apiKey.last_used AS lastUsed FROM api_keys AS apiKey WHERE apiKey.user_id = ?1 ORDER BY apiKey.id",
          "SELECT apiKey.id AS id, apiKey.name AS name FROM api_keys AS apiKey WHERE apiKey.id = ?1 AND apiKey.user_id = ?1 LIMIT ?1",
        ]);
      });
    });
  });

  describe("deleting a key", () => {
    for (const { deleted, kept, name, user } of deleteCases) {
      it(name, async () => {
        const { id } = await createTestApiKeyFull("Kept");

        expect(await deleteApiKey(id, user)).toBe(deleted);
        expect(
          (await readTestPart(apiKeysForUserPart(1))).map((key) => key.name),
        ).toEqual(kept);
      });
    }
  });

  describe("stamping last use", () => {
    it("stamps last_used on the touched row only", async () => {
      const { id, second: other } = await twoKeys("Touch Test", "Untouched");

      await touchApiKeyLastUsed(id);

      const after = await readTestPart(apiKeysForUserPart(1));
      const touched = after.find((key) => key.id === id);
      expect(Number.isNaN(Date.parse(touched?.lastUsed ?? ""))).toBe(false);
      expect(after.find((key) => key.id === other.id)?.lastUsed).toBe("");
    });

    it("stamps once when another request already holds the write lock", async () => {
      const { id } = await createTestApiKeyFull("Concurrent use");
      const timestamp = await withVirtualBackoff(async () => {
        const expected = new Date().toISOString();
        await startDuringWrite(() =>
          withSubrequestAllowance({ database: 1, external: 0, total: 1 }, () =>
            touchApiKeyLastUsed(id),
          ),
        );
        return expected;
      });
      expect(
        (await readTestPart(apiKeysForUserPart(1))).find((key) => key.id === id)
          ?.lastUsed,
      ).toBe(timestamp);
    });

    it("throws the test-override error to its caller", async () => {
      // The request layer swallows the failure, so this function must throw.
      setTouchOverride(new Error("touch failed"));
      try {
        await expect(touchApiKeyLastUsed(1)).rejects.toThrow("touch failed");
      } finally {
        setTouchOverride(null);
      }
    });
  });
});
