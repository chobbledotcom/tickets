import { expect } from "@std/expect";
import { requireValue } from "#shared/required-value.ts";
import type { App, Page } from "#test/blackbox/driver.ts";
import { recordRows } from "#test/blackbox/record-pages.ts";
import { addBooking } from "#test/blackbox/seed.ts";
import { followed, redirectOf } from "#test/blackbox/settings.ts";
import {
  addItem,
  itemBody,
  link,
  stockRoom,
} from "#test/blackbox/stock/items.ts";
import { type PageScope, pageRoot } from "#test-utils/test-browser/page.ts";
import {
  findLinkByText,
  pageRegion,
  pageText,
} from "#test-utils/test-browser/parsing.ts";
import {
  selectedEntries,
  selectForm,
} from "#test-utils/test-browser/pressing.ts";

export const unitBooking = async () => {
  const room = await stockRoom();
  const { api, listing } = room;
  const unit = await addItem(api, itemBody(room));
  await link(api, listing.id, unit, 1);
  const id = await addBooking(api, listing, { name: "Ali Khan" });
  return { ...room, id, unit };
};

export const RESULTS = "[data-stock-availability]";

export const stockRoot = (page: Parameters<typeof pageRoot>[0]) => {
  const root = pageRoot(page);
  expect(
    root.querySelector('.entity-tabs [aria-current="page"]')?.textContent,
  ).toBe("Stock");
  return root;
};

export const stockBooking = async (app: App, attendee: number, label = "") => {
  const base = `/admin/attendees/${attendee}/stock`;
  const root = stockRoot(await app.get(base));
  const sections = root.querySelectorAll("section[data-booking-id]");
  const section = requireValue(
    [...sections].find((part) => pageText(part).includes(label)),
    `No booking for ${label}`,
  );
  const booking = requireValue(section.getAttribute("data-booking-id"), label);
  return { base, booking, section };
};

const skuOf = (row: Element) =>
  (row.querySelector(".packing-sku") ?? row.children[1])?.textContent;

export const skus = (panel: Element) =>
  recordRows(panel)
    .filter(
      ({ row }) =>
        !row.closest(".packing-list") || row.querySelector(".packing-free"),
    )
    .map(({ row }) => skuOf(row));

export const checkLink = async (app: App, attendee: number, label = "") => {
  const { base, booking, section } = await stockBooking(app, attendee, label);
  const path = `${base}?booking=${booking}`;
  const panel = section.querySelector(RESULTS);
  if (panel) {
    expect(findLinkByText(panel, "Browse all stock")?.href).toBe(
      `${path}&all=1`,
    );
  } else {
    const button = pageRegion(
      section,
      ".stock-booking-heading a.btn",
      "Booking action",
    );
    expect(pageText(button)).toBe("Check availability");
    expect(button.getAttribute("href")).toBe(path);
  }
  return { base, booking, path };
};

const selectedPanel = (page: Page, path: string) => {
  expect(page.status).toBe(200);
  const root = stockRoot(page);
  expect(root.querySelectorAll(RESULTS)).toHaveLength(1);
  const booking = new URL(path, "http://localhost").searchParams.get("booking");
  const selector = `section[data-booking-id="${booking}"] ${RESULTS}`;
  return pageRegion(root, selector, "availability for the selected booking");
};

export const results = async (app: App, path: string) =>
  selectedPanel(await app.get(path), path);

const textAt = (row: Element, selector: string) => {
  const part = row.querySelector(selector);
  return part ? pageText(part) : "";
};

export const packingRows = (scope: PageScope) =>
  recordRows(scope)
    .filter(({ row }) => row.closest(".packing-list"))
    .map(({ row }) => ({
      actions: textAt(row, ".packing-actions"),
      extra: textAt(row, ".packing-extra span"),
      free: textAt(row, ".packing-free"),
      gap: textAt(row, ".packing-gap"),
      location: textAt(row, ".packing-location"),
      name: textAt(row, "a"),
      needed: textAt(row, '[data-label="Quantity needed"]'),
      out: textAt(row, '[data-label="Checked out"]'),
      reserved: textAt(row, '[data-label="Reserved"]'),
      sku: textAt(row, ".packing-sku"),
      status: textAt(row, ".packing-status"),
    }));

export const needRows = (scope: PageScope) => {
  const items = packingRows(scope)
    .filter(({ needed }) => Number(needed) > 0)
    .map(({ name, sku, needed, gap }) => [
      name,
      sku,
      needed,
      String(Number(needed) - Number(gap)),
      gap || "0",
    ]);
  const pools = Array.from(
    pageRoot(scope).querySelectorAll(".packing-pool"),
    (pool) => [
      textAt(pool, "a"),
      ...Array.from(pool.querySelectorAll("strong"), pageText),
    ],
  );
  return [...items, ...pools];
};

/** Separate the labels and buttons in the same cell. */
export const offerRows = (panel: Element) =>
  recordRows(panel).map(({ cells }) => cells.map(pageText));

export interface ReservationForm {
  fields: Record<string, string>;
  path: string;
}

export const stockAction = (scope: PageScope, sku: string, button: string) => {
  const matches = (name: string) =>
    name === button || (button === "Return" && name.startsWith("Return "));
  const match = recordRows(scope).flatMap(({ row }) =>
    skuOf(row) === sku
      ? Array.from(row.querySelectorAll("button")).filter((control) =>
          matches(pageText(control)),
        )
      : [],
  );
  const control = requireValue(match[0], `No ${button} for ${sku}`);
  return selectForm(
    requireValue(control.closest("td"), "Missing stock action"),
    pageText(control),
  );
};

const itemForm = (
  scope: PageScope,
  sku: string,
  button: string,
  path: string,
): ReservationForm => {
  const form = stockAction(scope, sku, button);
  expect([form.method, form.action]).toEqual(["post", path]);
  return { fields: Object.fromEntries(selectedEntries(form)), path };
};

export const savedStock = async (
  app: App,
  sent: Page,
  address: string,
  message: string,
) => {
  const to = new URL(redirectOf(sent), "http://localhost");
  const expected = new URL(address, "http://localhost");
  expect(to.pathname).toBe(expected.pathname);
  const view = [...to.searchParams].filter(
    ([key]) => key !== "form" && key !== "flash",
  );
  expect(view).toEqual([...expected.searchParams]);
  expect(to.searchParams.getAll("form")).toEqual([to.hash.slice(1)]);
  const page = await followed(app, sent);
  const panel = selectedPanel(page, address);
  const target = pageRegion(
    page,
    `[id="${to.hash.slice(1)}"]`,
    "Stock message",
  );
  expect(target.closest(RESULTS)).toBe(panel);
  expect(pageText(panel)).toContain(message);
  expect(pageText(page).split(message)).toHaveLength(2);
  return { page, panel };
};

export const pressStock = async (
  app: App,
  scope: PageScope,
  sku: string,
  button: "Reserve" | "Cancel reservation",
  address: string,
) => {
  const base = new URL(address, "http://localhost").pathname;
  const { fields } = itemForm(scope, sku, button, base);
  const [, ...view] = address.split("&");
  expect(fields.view).toBe(view.length ? view.join("&") : undefined);
  const message =
    button === "Reserve" ? "Stock reserved." : "Reservation cancelled.";
  return savedStock(app, await app.postRaw(base, fields), address, message);
};

export const reserveForm = async (
  app: App,
  attendee: number,
  sku: string,
  label = "",
  button = "Reserve",
) => {
  const { base, path } = await checkLink(app, attendee, label);
  const panel = await results(app, `${path}&sku=${encodeURIComponent(sku)}`);
  return itemForm(panel, sku, button, base);
};

export const cancelForm = async (
  app: App,
  attendee: number,
  sku: string,
  label = "",
) => {
  const { base, section } = await stockBooking(app, attendee, label);
  return itemForm(section, sku, "Cancel reservation", base);
};

const sendForm =
  (read: typeof reserveForm) =>
  async (app: App, attendee: number, sku: string, label = "") => {
    const { fields, path } = await read(app, attendee, sku, label);
    const location = redirectOf(await app.postRaw(path, fields));
    expect(new URL(location, "http://localhost").pathname).toBe(path);
  };

export const reserve = sendForm(reserveForm);
export const cancelReservation = sendForm(cancelForm);
