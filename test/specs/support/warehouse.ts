import { adminBrowser } from "#test/specs/support/browser.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";

export const openWarehouse = async (
  world: TicketsWorld,
  ...links: string[]
) => {
  const browser = await adminBrowser(world);
  await browser.clickLink("Warehouse");
  for (const link of links) await browser.clickLink(link);
  return browser;
};
