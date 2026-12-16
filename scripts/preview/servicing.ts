/**
 * Seed the preview's example service events and service costs through the
 * admin servicing pages. A later run keeps each existing event by name and
 * skips each cost already listed in its recorded-costs section.
 */

import { mapSequential } from "#fp";
import { SERVICING_COST_FORM_ID } from "#routes/admin/servicing/draft.ts";
import {
  createdServicingIdOrNull,
  hasRecordedCost,
  PREVIEW_SERVICING_EVENTS,
  type PreviewServicingCost,
  type PreviewServicingEvent,
  SERVICING_LIST_PATH,
  SERVICING_NEW_PATH,
  servicingCostFields,
  servicingCreateFields,
  servicingEditPath,
  servicingIdsByName,
  servicingLine,
} from "#scripts/preview/servicing-plan.ts";
import type { Page, SiteClient } from "#scripts/preview/site-client.ts";

const FORM_ACCEPTED = 302;
const PAGE_OK = 200;

const requirePageOk = (page: Page, label: string): Page => {
  if (page.status !== PAGE_OK) {
    throw new Error(`${label} answered ${page.status}.`);
  }
  return page;
};

const ensureServicingEvent = async (
  client: SiteClient,
  existingIds: ReadonlyMap<string, number>,
  listingIdByName: ReadonlyMap<string, number>,
  spec: PreviewServicingEvent,
): Promise<{ readonly id: number; readonly line: string }> => {
  const existingId = existingIds.get(spec.name);
  if (existingId !== undefined) {
    return { id: existingId, line: servicingLine("event", spec.name, false) };
  }
  const created = await client.submit(
    SERVICING_NEW_PATH,
    servicingCreateFields(spec, listingIdByName),
  );
  const id = createdServicingIdOrNull(created);
  if (id === null) {
    throw new Error(
      `Creating service event ${spec.name} answered ${created.status}.`,
    );
  }
  return { id, line: servicingLine("event", spec.name, true) };
};

const ensureServicingCosts = async (
  client: SiteClient,
  listingIdByName: ReadonlyMap<string, number>,
  eventId: number,
  costs: readonly PreviewServicingCost[],
): Promise<string[]> => {
  const path = servicingEditPath(eventId);
  const readEventPage = async (): Promise<Page> =>
    requirePageOk(await client.get(path), `Reading service event ${eventId}`);
  const page = await readEventPage();
  return mapSequential(async (cost: PreviewServicingCost) => {
    if (hasRecordedCost(page.html, cost.memo)) {
      return servicingLine("cost", cost.memo, false);
    }
    const sent = await client.submitHtml(
      page.html,
      servicingCostFields(eventId, cost, listingIdByName),
      path,
      SERVICING_COST_FORM_ID,
    );
    if (sent.status !== FORM_ACCEPTED) {
      throw new Error(
        `Recording service cost ${cost.memo} answered ${sent.status}.`,
      );
    }
    const verified = await readEventPage();
    if (!hasRecordedCost(verified.html, cost.memo)) {
      throw new Error(`Recording service cost ${cost.memo} was refused.`);
    }
    return servicingLine("cost", cost.memo, true);
  })(costs);
};

/** Ensure every preview service event and its example costs exist. */
export const ensureServicing = async ({
  client,
  listingIdByName,
}: {
  client: SiteClient;
  listingIdByName: ReadonlyMap<string, number>;
}): Promise<string[]> => {
  const listPage = requirePageOk(
    await client.get(SERVICING_LIST_PATH),
    "Reading service events",
  );
  const existingIds = servicingIdsByName(listPage.html);
  const groups = await mapSequential(async (spec: PreviewServicingEvent) => {
    const ensured = await ensureServicingEvent(
      client,
      existingIds,
      listingIdByName,
      spec,
    );
    const costLines = await ensureServicingCosts(
      client,
      listingIdByName,
      ensured.id,
      spec.costs,
    );
    return [ensured.line, ...costLines];
  })(PREVIEW_SERVICING_EVENTS);
  return groups.flat();
};
