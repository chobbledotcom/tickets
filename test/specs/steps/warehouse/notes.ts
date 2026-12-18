import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import { jsonWrite } from "#src/ui/client/dom.ts";
import { keyNamed } from "#test/specs/support/api-keys.ts";
import { askedAsKey } from "#test/specs/support/api-request.ts";
import { scenarioBrowser } from "#test/specs/support/browser.ts";
import { openWarehouse } from "#test/specs/support/warehouse.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Then, When } from "#test-utils/cucumber.ts";

When(
  "the owner opens {string} from the warehouse {string} list",
  async function (this: TicketsWorld, name: string, list: string) {
    const browser = await openWarehouse(this);
    if (list === "locations") await browser.clickLink("Locations");
    await browser.clickLink(name);
  },
);

When(
  "the owner adds a warehouse note {string}",
  async function (this: TicketsWorld, note: string) {
    const browser = scenarioBrowser(this);
    await browser.clickLink("Add a note");
    await browser.submitForm({ note }, "Save note");
  },
);

const notesPath = (world: TicketsWorld): string => {
  const path = scenarioBrowser(world).currentUrl;
  const [, list, id] = requireValue(
    path.match(/^\/admin\/stock\/(items|locations)\/(\d+)/),
    "The page does not show a warehouse record",
  );
  return `/api/admin/stock-${list}/${id}/notes`;
};

Then(
  "Warehouse reads {string} on the same warehouse record",
  async function (this: TicketsWorld, note: string) {
    const reply = await askedAsKey(
      keyNamed(this, "Warehouse"),
      notesPath(this),
    );
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({
      notes: [expect.objectContaining({ note })],
    });
  },
);

When(
  "Warehouse adds a note {string} to the same warehouse record",
  async function (this: TicketsWorld, note: string) {
    const reply = await askedAsKey(
      keyNamed(this, "Warehouse"),
      notesPath(this),
      { ...jsonWrite({ note }), method: "POST" },
    );
    expect(reply.status).toBe(201);
  },
);

Then(
  "the owner's warehouse record shows {string}",
  async function (this: TicketsWorld, note: string) {
    const browser = scenarioBrowser(this);
    await browser.visit(browser.currentUrl);
    expect(browser.pageText).toContain(note);
  },
);
