/**
 * Tests for token_attempts rate limiting.
 *
 * Rule: 5 different invalid token hashes within TOKEN_WINDOW_MS trigger a
 * TOKEN_LOCKOUT_MS lockout. Re-trying the same invalid token doesn't count.
 * Successful lookups never invoke recordTokenFailure.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { hmacHash } from "#crypto/hashing.ts";
import { queryOne } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  clearTokenAttempts,
  readTokenAttemptState,
  recordTokenFailure,
} from "#features/tickets/token-attempts.ts";
import {
  MAX_TOKEN_404S,
  TOKEN_LOCKOUT_MS,
  TOKEN_WINDOW_MS,
} from "#shared/limits.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const makeTokens = (prefix: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${prefix}-${i}`);

const rawRow = async (ip: string): Promise<{ ip: string } | null> =>
  queryOne<{ ip: string }>(
    sql`SELECT ip FROM token_attempts WHERE ip = ${await hmacHash(ip)}`,
  );

describeWithEnv("db > token-attempts", { db: true }, () => {
  describe("readTokenAttemptState", () => {
    it("returns no attempts and not limited for new IP", async () => {
      expect(await readTokenAttemptState("10.0.0.1")).toEqual({
        hasAttempts: false,
        limited: false,
      });
    });

    it("returns true after MAX_TOKEN_404S distinct failures", async () => {
      const ip = "10.0.0.2";
      const locked = await recordTokenFailure(
        ip,
        makeTokens("tok-a", MAX_TOKEN_404S),
      );
      expect(locked).toBe(true);
      expect(await readTokenAttemptState(ip)).toEqual({
        hasAttempts: true,
        limited: true,
      });
    });

    it("resets expired lockout and returns false", async () => {
      const ip = "10.0.0.3";
      using time = new FakeTime(1_800_000_000_000);
      await recordTokenFailure(ip, makeTokens("tok-b", MAX_TOKEN_404S));
      expect((await readTokenAttemptState(ip)).limited).toBe(true);

      time.tick(TOKEN_LOCKOUT_MS + 1);
      expect(await readTokenAttemptState(ip)).toEqual({
        hasAttempts: false,
        limited: false,
      });
    });

    it("deletes the stored row when an expired lockout is checked", async () => {
      const ip = "10.0.0.11";
      using time = new FakeTime(1_800_000_000_000);
      await recordTokenFailure(ip, makeTokens("exp", MAX_TOKEN_404S));
      // While locked, the row persists.
      expect(await rawRow(ip)).not.toBeNull();

      time.tick(TOKEN_LOCKOUT_MS + 1);
      expect((await readTokenAttemptState(ip)).limited).toBe(false);

      // Checking an expired lockout must clear the row so the next attempt
      // starts fresh (and no fingerprint is left behind).
      expect(await rawRow(ip)).toBeNull();
    });
  });

  describe("recordTokenFailure", () => {
    it("does not lock below threshold", async () => {
      const ip = "10.0.0.4";
      const locked = await recordTokenFailure(
        ip,
        makeTokens("tok-c", MAX_TOKEN_404S - 1),
      );
      expect(locked).toBe(false);
      expect(await readTokenAttemptState(ip)).toEqual({
        hasAttempts: true,
        limited: false,
      });
    });

    it("repeat failures on the same token do not count toward the limit", async () => {
      const ip = "10.0.0.5";
      for (let i = 0; i < MAX_TOKEN_404S + 3; i++) {
        const locked = await recordTokenFailure(ip, ["same-token"]);
        expect(locked).toBe(false);
      }
      expect((await readTokenAttemptState(ip)).limited).toBe(false);
    });

    it("locks on the Nth distinct token across multiple calls", async () => {
      const ip = "10.0.0.6";
      for (let i = 0; i < MAX_TOKEN_404S - 1; i++) {
        const locked = await recordTokenFailure(ip, [`d-${i}`]);
        expect(locked).toBe(false);
      }
      const finalLocked = await recordTokenFailure(ip, ["d-final"]);
      expect(finalLocked).toBe(true);
    });

    it("ignores attempts older than TOKEN_WINDOW_MS", async () => {
      const ip = "10.0.0.7";
      using time = new FakeTime(1_800_000_000_000);
      for (let i = 0; i < MAX_TOKEN_404S - 1; i++) {
        await recordTokenFailure(ip, [`old-${i}`]);
      }

      time.tick(TOKEN_WINDOW_MS + 1);

      const locked = await recordTokenFailure(ip, ["fresh"]);
      expect(locked).toBe(false);
      expect((await readTokenAttemptState(ip)).limited).toBe(false);
    });

    it("empty token list is a no-op", async () => {
      const ip = "10.0.0.8";
      const locked = await recordTokenFailure(ip, []);
      expect(locked).toBe(false);
      expect((await readTokenAttemptState(ip)).limited).toBe(false);
    });

    it("a failure recorded while locked keeps the lockout", async () => {
      const ip = "10.0.0.13";
      await recordTokenFailure(ip, makeTokens("lock", MAX_TOKEN_404S));
      expect((await readTokenAttemptState(ip)).limited).toBe(true);

      // A straggler that queued behind the locking failure must not restart
      // the count against the cleared token set and drop the lock.
      expect(await recordTokenFailure(ip, ["straggler"])).toBe(true);
      expect((await readTokenAttemptState(ip)).limited).toBe(true);
    });

    it("concurrent failures each count their distinct token", async () => {
      const ip = "10.0.0.12";

      const results = await Promise.all(
        makeTokens("race", MAX_TOKEN_404S).map((token) =>
          recordTokenFailure(ip, [token]),
        ),
      );

      // Each failure merges its token inside the database, so the last one to
      // land sees all five distinct tokens and locks. A read-then-write
      // recorder loses concurrent tokens (all five read an empty set) and
      // never locks.
      expect(results.filter((locked) => locked)).toHaveLength(1);
      expect((await readTokenAttemptState(ip)).limited).toBe(true);
    });

    it("locks when a single request supplies MAX_TOKEN_404S distinct tokens", async () => {
      const ip = "10.0.0.9";
      const locked = await recordTokenFailure(
        ip,
        makeTokens("burst", MAX_TOKEN_404S),
      );
      expect(locked).toBe(true);
    });
  });

  describe("clearTokenAttempts", () => {
    it("removes tracked attempts for an IP", async () => {
      const ip = "10.0.0.10";
      await recordTokenFailure(ip, makeTokens("clr", MAX_TOKEN_404S));
      expect((await readTokenAttemptState(ip)).limited).toBe(true);

      await clearTokenAttempts(ip);
      expect(await readTokenAttemptState(ip)).toEqual({
        hasAttempts: false,
        limited: false,
      });
    });
  });
});
