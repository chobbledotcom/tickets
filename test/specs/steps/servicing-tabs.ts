import { openAdminPage, scenarioBrowser } from "#test/specs/support/browser.ts";
import { fillSelectedAndSend } from "#test/specs/support/form-controls.ts";
import {
  keepWhatTheyWereTold,
  requiredWorldValue,
  type TicketsWorld,
  whatTheyWereTold,
} from "#test/specs/support/world.ts";
import { selectForm } from "#test-utils/test-browser/pressing.ts";

export const eventPath = (world: TicketsWorld): string =>
  `/admin/servicing/${requiredWorldValue(world.servicingEventId, "service event id")}`;

export const heldListingId = (world: TicketsWorld): number =>
  requiredWorldValue(world.holdListingId, "hold listing id");

const FIRST_TAB = "First service event tab";

/** Both tabs share the session, but each sends the form that it first received. */
export const openSecondTab = async (world: TicketsWorld) => {
  const path = eventPath(world);
  const browser = await openAdminPage(world, path);
  keepWhatTheyWereTold(world, FIRST_TAB, browser.currentHtml);
  await browser.visit(path);
  return browser;
};

export const sendFirstTab = (
  world: TicketsWorld,
  button: string,
  fields: Record<string, string>,
): Promise<void> => {
  const first = selectForm(whatTheyWereTold(world, FIRST_TAB), button);
  return fillSelectedAndSend(scenarioBrowser(world), first, fields);
};
