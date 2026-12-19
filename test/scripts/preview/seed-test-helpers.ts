import { expect } from "@std/expect";
import type { Owner } from "#scripts/preview/configure.ts";
import { seedSite } from "#scripts/preview/seed.ts";
import { createSiteClient } from "#scripts/preview/site-client.ts";
import { type FakeSeedOptions, fakeSeedSite } from "./fake-seed-site.ts";
import { seedLines } from "./seed-lines.ts";

const OWNER: Owner = { password: "pw", username: "owner" };
const PACE = {
  attempts: 1,
  delayMs: 0,
  sleep: () => Promise.resolve(),
};

export const CREATED_LINES = seedLines("created");
export const KEPT_LINES = seedLines("kept");

export const run = async (options: FakeSeedOptions = {}) => {
  const site = fakeSeedSite(options);
  const client = createSiteClient("https://site.example", site.send);
  const retry = () => seedSite(client, OWNER, PACE);
  return { result: await retry(), retry, site };
};

/** Check that a wait for the update lock ends with growing quiet gaps, then
 * the seed creates every record. */
export const expectWaitsThenSeeds = async (
  options: FakeSeedOptions,
  expectedWaits: number[] = [7],
) => {
  const site = fakeSeedSite(options);
  const waits: number[] = [];
  const pace = {
    attempts: expectedWaits.length + 1,
    delayMs: 7,
    sleep: (ms: number) => {
      // single-assignment-ignore: test log collects waits
      waits.push(ms);
      return Promise.resolve();
    },
  };

  expect(
    await seedSite(
      createSiteClient("https://site.example", site.send),
      OWNER,
      pace,
    ),
  ).toEqual({ ok: true, value: CREATED_LINES });
  expect(waits).toEqual(expectedWaits);
};
