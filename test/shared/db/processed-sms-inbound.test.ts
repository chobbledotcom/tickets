import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { queryOne } from "#db/client.ts";
import { sql } from "#db/sql.ts";
import {
  claimProcessedSmsInbound,
  pruneProcessedSmsInboundBefore,
} from "#features/sms/processed-inbound.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const claim = (id: string) =>
  claimProcessedSmsInbound(id, { message: "SMS received: hello" });

const storedCount = async (): Promise<number> => {
  const row = await queryOne<{ total: number }>(
    sql`SELECT COUNT(*) AS total FROM processed_sms_inbound`,
  );
  return Number(row?.total ?? 0);
};

describeWithEnv("db > processed sms inbound", { db: true }, () => {
  it("claims a webhook id once and refuses its replay", async () => {
    expect(await claim("wh_once")).toBe(true);
    expect(await claim("wh_once")).toBe(false);
    expect(await storedCount()).toBe(1);
  });

  it("treats an empty webhook id as processed without storing it", async () => {
    expect(await claim("")).toBe(true);
    expect(await storedCount()).toBe(0);
  });

  it("prunes only rows older than the cutoff", async () => {
    await claim("wh_recent");
    // Fixed bounds either side of any possible stamp, so the assertion never
    // depends on the process clock a neighbouring grouped test may control.
    await pruneProcessedSmsInboundBefore("1970-01-01T00:00:00.000Z");
    expect(await storedCount()).toBe(1);

    await pruneProcessedSmsInboundBefore("9999-12-31T23:59:59.999Z");
    expect(await storedCount()).toBe(0);
  });
});
