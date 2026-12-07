import { Then, When } from "@cucumber/cucumber";
import { expect } from "@std/expect";
import {
  openAsNewcomer,
  organiserSendsTheFormAt,
} from "#test/specs/support/browser.ts";
import { footerHtml } from "#test/specs/support/site-pictures.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";

When(
  "the owner ticks Promote Chobble Tickets and saves it",
  function (this: TicketsWorld): Promise<void> {
    return organiserSendsTheFormAt(
      this,
      "/admin/settings",
      "/admin/settings/promote-chobble-tickets",
      { promoteChobbleTickets: "true" },
    );
  },
);

Then(
  "a visitor on the front page sees Powered by Chobble Tickets in the footer",
  async (): Promise<void> => {
    const browser = await openAsNewcomer("/");
    expect(footerHtml(browser.currentHtml)).toContain(
      'href="https://tickets.chobble.com" rel="noreferrer">Powered by Chobble Tickets</a>',
    );
  },
);
