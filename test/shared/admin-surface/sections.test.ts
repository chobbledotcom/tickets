/**
 * Rules the navigation must keep. Every link here names a route declared in
 * `areas.ts`, so these checks are what stop the sidebar pointing at something
 * the routing layer does not serve.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  ADMIN_SURFACE,
  adminDestination,
  adminPattern,
} from "#shared/admin-surface/index.ts";
import {
  ADMIN_SECTIONS,
  type AdminNavEntry,
  SETTINGS_FOOTER_LINKS,
  SETTINGS_NAV_ENTRIES,
} from "#shared/admin-surface/sections.ts";
import {
  SETTINGS_PAGE_KEYS,
  settingsDestinationId,
} from "#shared/settings/pages.ts";

const entriesOf = (entry: AdminNavEntry): AdminNavEntry[] => [
  entry,
  ...entry.children.flatMap(entriesOf),
];

/** Every route a section owns. */
const routeEntriesOf = (section: AdminNavEntry): AdminNavEntry[] => {
  const [landing, ...children] = section.children;
  const landingEntries =
    landing === undefined || landing.id === section.id
      ? []
      : entriesOf(landing);
  return [section, ...landingEntries, ...children.flatMap(entriesOf)];
};

const navEntries = [
  ...ADMIN_SECTIONS.flatMap(entriesOf),
  ...SETTINGS_FOOTER_LINKS,
];

/* jscpd:ignore-start -- a list of strings, not code */
const SECTION_ORDER = [
  "home",
  "doors",
  "listings",
  "categories",
  "calendar",
  "servicing",
  "attendees",
  "invoices",
  "subscriptions",
  "users",
  "groups",
  "images",
  "modifiers",
  "ledger",
  "stockItems",
  "site",
  "builtSites",
  "settings",
  "guide",
];
/* jscpd:ignore-end */

describe("the admin sections table", () => {
  it("keeps the complete top-level section order", () => {
    expect(ADMIN_SECTIONS.map((section) => section.id)).toEqual(SECTION_ORDER);
  });

  it("keeps each section's sub-navigation in its declared order", () => {
    const users = ADMIN_SECTIONS.find((section) => section.id === "users")!;
    expect(users.children.map((entry) => entry.id)).toEqual([
      "userNew",
      "sessions",
      "apiKeys",
    ]);
  });

  it("names a real route in every link", () => {
    const missing = navEntries
      .filter((entry) => ADMIN_SURFACE.destinations[entry.id] === undefined)
      .map((entry) => entry.id);
    expect(missing).toEqual([]);
  });

  it("points every add, invite, and import link at a write form", () => {
    // Read-only mode hides a link by its route's intent, so a create link
    // pointing at a view route would stay clickable with writing switched off.
    const createLabels = new Set([
      "nav.sub.add",
      "nav.sub.invite",
      "nav.sub.import",
    ]);
    const readable = navEntries
      .filter((entry) => createLabels.has(entry.labelKey))
      .filter((entry) => adminDestination(entry.id).intent !== "write-form")
      .map((entry) => entry.id);
    expect(readable).toEqual([]);
  });

  it("links to each route from one section only", () => {
    const seen = new Set<string>();
    const twice: string[] = [];
    for (const section of ADMIN_SECTIONS) {
      for (const { id } of routeEntriesOf(section)) {
        if (seen.has(id)) twice.push(id);
        seen.add(id);
      }
    }
    expect(twice).toEqual([]);
  });
});

/** Every English catalog entry across all files. */
const englishCatalog: Record<string, string> = Object.assign(
  {},
  ...Array.from(Deno.readDirSync("src/locales/en"))
    .filter((entry) => entry.name.endsWith(".json"))
    .map((entry) =>
      JSON.parse(Deno.readTextFileSync(`src/locales/en/${entry.name}`)),
    ),
);
const catalogKeys = new Set(Object.keys(englishCatalog));

describe("the words the navigation shows", () => {
  it("names a real message for every link", () => {
    const missing = navEntries
      .filter((entry) => !catalogKeys.has(entry.labelKey))
      .map((entry) => `${entry.id}: ${entry.labelKey}`);
    expect(missing).toEqual([]);
  });

  it("orders settings children alphabetically with Advanced last", () => {
    const settings = ADMIN_SECTIONS.find(
      (section) => section.id === "settings",
    )!;
    const last = settings.children.at(-1);
    expect(last?.id).toBe("settingsAdvanced");
    const labels = settings.children
      .slice(0, -1)
      .map((entry) => englishCatalog[entry.labelKey]!);
    const sorted = [...labels].sort((a, b) => a.localeCompare(b, "en"));
    expect(labels).toEqual(sorted);
  });

  it("names a real summary message for every settings index entry", () => {
    const missing = SETTINGS_NAV_ENTRIES.filter(
      (entry) => !catalogKeys.has(entry.summaryKey),
    ).map((entry) => entry.id);
    expect(missing).toEqual([]);
  });

  it("includes every flat settings page in the settings section", () => {
    const ids = new Set(SETTINGS_NAV_ENTRIES.map((entry) => entry.id));
    const missing = SETTINGS_PAGE_KEYS.map(settingsDestinationId).filter(
      (id) => !ids.has(id),
    );
    expect(missing).toEqual([]);
  });
});

describe("the sections that own a record page", () => {
  const withDetail = ADMIN_SECTIONS.filter(
    (section) => section.detail !== undefined,
  );

  it("cover listings and groups", () => {
    expect(withDetail.map((section) => section.id)).toEqual([
      "listings",
      "groups",
      "builtSites",
    ]);
  });

  it("name the route one record opens at", () => {
    expect(withDetail.map((section) => adminPattern(section.detail!))).toEqual([
      "/admin/listing/:id",
      "/admin/groups/:id",
      "/admin/built-sites/:id",
    ]);
  });

  it("point that route at one record", () => {
    const wrong = withDetail
      .filter(({ detail }) => !adminPattern(detail!).includes(":id"))
      .map((section) => section.id);
    expect(wrong).toEqual([]);
  });

  it("open the record page to everyone the list is open to", () => {
    // A list that links to a record page must not link its readers somewhere
    // they are refused, and a record page opens on the first tab its viewer
    // can see, so the two audiences match.
    const narrower = withDetail.filter(({ detail, id }) =>
      adminDestination(id).audience.some(
        (level) => !adminDestination(detail!).audience.includes(level),
      ),
    );
    expect(narrower.map((section) => section.id)).toEqual([]);
  });
});
