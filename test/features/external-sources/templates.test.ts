import { assert, assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import {
  adminExternalSourcesPage,
  type ExternalSourceEntry,
} from "#features/external-sources/templates.tsx";
import type {
  ExternalSource,
  ExternalSourceLink,
} from "#features/external-sources/types.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { featureSetting, useSetting } from "#test-utils/settings.ts";

const mockSession = {
  adminLevel: "owner" as const,
  token: "test-token",
  userId: 1,
  wrappedDataKey: null,
};

const source: ExternalSource = {
  created: "2026-11-03T09:00:00.000Z",
  id: 1,
  name: "Village diary",
  urlPattern: "https://diary.example/events/{external_id}",
};

const link = (
  fields: Partial<ExternalSourceLink> = {},
): ExternalSourceLink => ({
  created: "2026-11-03T09:05:00.000Z",
  externalId: "EVT-1",
  externalIdIndex: null,
  id: 1,
  linkId: 7,
  linkType: "listing",
  sourceId: source.id,
  ...fields,
});

const pageOf = (entries: readonly ExternalSourceEntry[]): string =>
  adminExternalSourcesPage(mockSession, entries);

describeWithEnv("external sources page", { encryptionKey: true }, () => {
  useSetting(featureSetting("externalSources"));
  it("names the directory and marks its own menu entry", () => {
    const html = pageOf([{ links: [link()], source }]);
    assertStringIncludes(html, "External sources");
    assertStringIncludes(html, 'class="active" href="/admin/external-sources"');
  });

  it("shows each source's stored name, pattern, and added date", () => {
    const html = pageOf([{ links: [], source }]);
    assertStringIncludes(html, "<h2>Village diary</h2>");
    assertStringIncludes(
      html,
      "<code>https://diary.example/events/{external_id}</code>",
    );
    assertStringIncludes(html, source.created);
  });

  it("names the record a link belongs to and opens its own page", () => {
    const html = pageOf([{ links: [link()], source }]);
    assertStringIncludes(html, '<a href="/admin/listing/7">Listing 7</a>');
    assertStringIncludes(
      html,
      '<a href="https://diary.example/events/EVT-1">https://diary.example/events/EVT-1</a>',
    );
    assertStringIncludes(html, "EVT-1");
  });

  it("says a record has no external id yet", () => {
    const html = pageOf([{ links: [link({ externalId: null })], source }]);
    assertStringIncludes(html, "Not named yet");
    // The pattern itself still shows; only the filled address is absent.
    assert(!html.includes('href="https://diary.example/events/'));
  });

  it("opens attendee and group records on their own pages", () => {
    const html = pageOf([
      {
        links: [
          link({ id: 2, linkId: 3, linkType: "attendee" }),
          link({ id: 3, linkId: 4, linkType: "group" }),
          link({ id: 4, linkId: 5, linkType: "review" }),
        ],
        source,
      },
    ]);
    assertStringIncludes(html, '<a href="/admin/attendees/3">Customer 3</a>');
    assertStringIncludes(html, '<a href="/admin/groups/4">Group 4</a>');
    assertStringIncludes(
      html,
      '<a href="/admin/site/reviews/5/edit">Review 5</a>',
    );
  });

  it("hides review edit links in read-only mode while keeping view links", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = pageOf([
      {
        links: [link({ id: 4, linkId: 5, linkType: "review" }), link()],
        source,
      },
    ]);
    assertStringIncludes(html, "Review 5");
    assert(!html.includes('href="/admin/site/reviews/5/edit"'));
    assertStringIncludes(html, '<a href="/admin/listing/7">Listing 7</a>');
  });

  it("says when the directory holds no sources", () => {
    assertStringIncludes(pageOf([]), "No sources yet.");
  });

  it("says when one source holds no links", () => {
    assertStringIncludes(pageOf([{ links: [], source }]), "No links yet.");
  });

  it("links to the guide section that explains the directory", () => {
    expectIncludesAll(pageOf([{ links: [link()], source }]), [
      '<a class="guide-link" href="/admin/guide#external-sources">',
      "<span>External sources guide</span>",
    ]);
  });
});
