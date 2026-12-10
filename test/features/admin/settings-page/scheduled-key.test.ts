import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  SCHEDULED_OWNER_ENV,
  TEST_SCHEDULED_KEY,
} from "#test-utils/scheduled.ts";
import { adminGet } from "#test-utils/session.ts";

describeWithEnv(
  "scheduled key owner settings",
  { db: true, env: SCHEDULED_OWNER_ENV },
  () => {
    it("does not display the scheduled maintenance key on settings pages", async () => {
      for (const path of [
        "/admin/settings",
        "/admin/settings/account",
        "/admin/settings/advanced",
      ]) {
        const response = await adminGet(path);
        expect(response.status, path).toBe(200);
        assert(!(await response.text()).includes(TEST_SCHEDULED_KEY), path);
      }
    });
  },
);
