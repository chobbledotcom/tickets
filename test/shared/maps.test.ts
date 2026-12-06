import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { appleMapsUrl, googleMapsUrl, mapLinks } from "#shared/maps.ts";
import { MapsLinks } from "#templates/components/maps-links.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";

it("googleMapsUrl encodes the query", () => {
  expect(googleMapsUrl("1 High St, Town")).toBe(
    "https://www.google.com/maps/search/?api=1&query=1%20High%20St%2C%20Town",
  );
});

it("appleMapsUrl encodes the query", () => {
  expect(appleMapsUrl("1 High St, Town")).toBe(
    "https://maps.apple.com/?q=1%20High%20St%2C%20Town",
  );
});

it("mapLinks returns Google then Apple for a non-blank query", () => {
  const links = mapLinks("Somewhere");
  expect(links.map((l) => l.provider)).toEqual(["Google", "Apple"]);
});

it("mapLinks returns nothing for a blank/whitespace query", () => {
  expect(mapLinks("")).toEqual([]);
  expect(mapLinks("   ")).toEqual([]);
});

it("MapsLinks renders both provider links for an address", () => {
  const html = String(MapsLinks({ query: "1 High St" }));
  expectIncludesAll(html, [
    "maps:",
    // Apple URL has no & to escape; assert it verbatim.
    `href="${appleMapsUrl("1 High St")}"`,
    // The Google URL's & is HTML-escaped to &amp; in the rendered href.
    'href="https://www.google.com/maps/search/?api=1&amp;query=1%20High%20St"',
    ">Google<",
    ">Apple<",
  ]);
});

it("MapsLinks renders nothing for a blank address", () => {
  expect(MapsLinks({ query: "" })).toBeNull();
});
