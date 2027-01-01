import { expect } from "@std/expect";
import { addDailyRig } from "#test/blackbox/bookings/edit-lines.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import { createdId } from "#test/blackbox/seed.ts";
import { formToken, toggleFeature } from "#test/blackbox/settings.ts";
import { makeVan } from "#test-utils/deliveries.ts";
import { createTestAgentSession } from "#test-utils/session.ts";
import {
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";
import { handoverForm } from "./handover.ts";
import { addItem, itemBody, stockRoom } from "./items.ts";

export const pressForm = async (
  app: App,
  path: string,
  buttonText: string,
  extra: Record<string, string> = {},
) => {
  const page = await app.get(path);
  const form = selectForm(page, buttonText);
  return app.postRaw(form.action, {
    ...Object.fromEntries(selectedEntries(form)),
    ...extra,
  });
};

export const expectUnchangedReservation = async (
  app: App,
  attendeeId: number,
  sku: string,
  before: Record<string, string>,
  label = "",
) => {
  const after = (await handoverForm(app, attendeeId, sku, undefined, label))
    .fields;
  expect(after.itemRevision).toBe(before.itemRevision);
  expect(after.revision).toBe(before.revision);
};

export const setupDeliveryRoom = async (
  listingName: string,
  vanNames: readonly [string, ...string[]],
) => {
  const room = await stockRoom();
  const { api, app } = room;
  await toggleFeature(app, await formToken(app), "logistics", true);
  const daily = await addDailyRig(api, listingName, { uses_logistics: true });
  const vans = await Promise.all(vanNames.map((name) => makeVan(name)));
  const drivers = await Promise.all(
    vans.map(async (van, index) =>
      createApp(
        inProcess,
        (
          await createTestAgentSession({
            agentIds: [van],
            token: `drv${index}${van}`,
            username: `driver${index}_${van}`,
          })
        ).cookie,
      ),
    ),
  );
  const assign = async (
    attendeeId: number,
    startAgentId: number,
    endAgentId = startAgentId,
    startTime = "09:00",
    endTime = "17:00",
  ) => {
    const path = `/admin/attendees/${attendeeId}/logistics`;
    const sent = await app.submitPage(await app.get(path), path, {
      logisticsEnd: String(endAgentId),
      logisticsEndTime: endTime,
      logisticsStart: String(startAgentId),
      logisticsStartTime: startTime,
    });
    expect(sent.status).toBe(302);
  };
  const book = (
    name: string,
    date: string,
    durationDays = 1,
    listingId = daily.id,
  ) =>
    createdId(api, "/api/admin/attendees", "attendee", {
      lines: [{ date, durationDays, listingId, quantity: 1 }],
      name,
    });
  const addUnit = (sku: string, extra: Record<string, unknown> = {}) =>
    addItem(api, itemBody(room, { name: sku, sku, ...extra }));
  return { ...room, addUnit, assign, book, daily, drivers, vans };
};
