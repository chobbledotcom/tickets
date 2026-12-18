/** Seed service events and replay each cost against its original ledger key. */

import { mapSequential } from "#fp";
import { ensureRecords } from "#scripts/preview/records.ts";
import { planServiceEvents } from "#scripts/preview/servicing-plan.ts";
import { namedStep } from "#scripts/preview/steps.ts";
import {
  type AdminApiTransport,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { firstOf } from "#shared/required-value.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";

const events = ADMIN_API_RESOURCES["service-events"];
const costs = ADMIN_API_RESOURCES["service-costs"];

const recordCost = (
  transport: AdminApiTransport,
  body: ApiBody<typeof costs.createBodySchema>,
) =>
  namedStep(body.memo, async () => {
    const receipt = await adminApiWrite(
      transport,
      costs,
      "create",
      undefined,
      body,
    );
    if (receipt.kind === "saved") {
      throw new Error("The site returned a cost edit instead of a receipt.");
    }
    const action = receipt.kind === "recorded" ? "recorded" : "kept";
    return `Service cost ${body.memo} ${action}.`;
  });

export const ensureServicing = async ({
  listingIdByName,
  transport,
}: {
  listingIdByName: ReadonlyMap<string, number>;
  transport: AdminApiTransport;
}): Promise<string[]> => {
  const list = await adminApiList(transport, events);
  const plan = planServiceEvents(list["service-events"], listingIdByName);
  const groups = await mapSequential(async (item: (typeof plan)[number]) => {
    if (item.warning !== undefined) return [item.warning];
    const { event, lines, matches } = item;
    const ensured = await ensureRecords(
      "name",
      () => Promise.resolve(matches),
      [
        {
          create: async () => {
            const answer = await adminApiWrite(
              transport,
              events,
              "create",
              undefined,
              event,
            );
            return answer.event;
          },
          key: event.name,
          lines,
        },
      ],
    );
    const [found] = firstOf(ensured, `Missing service event ${event.name}`);
    const charges = item.costs(found.id);
    const reports = await mapSequential((body: (typeof charges)[number]) =>
      recordCost(transport, body),
    )(charges);
    return [found.line, ...reports];
  })(plan);
  return groups.flat();
};
