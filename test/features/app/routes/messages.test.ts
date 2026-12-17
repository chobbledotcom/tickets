// test-groups: run-alone - grouped route imports can mask the cold module
// evaluation this suite verifies.
import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestAttendeeDirect } from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withColdMessages } from "#test-utils/i18n.ts";
import { mockRequest } from "#test-utils/request.ts";
import { adminGet } from "#test-utils/session.ts";
import { enablePublicApi, enablePublicSite } from "#test-utils/settings.ts";

describeWithEnv("route message loading", { db: true }, () => {
  it("a static response leaves feature messages unloaded", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/robots.txt"));

      expect(response.status).toBe(200);
      expect(() => t("common.yes")).toThrow(
        'Missing translation for key "common.yes"',
      );
    }));

  it("a disabled public page rejects before loading public copy", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/"));

      expect(response.status).toBe(302);
      expect(() => t("common.yes")).toThrow(
        'Missing translation for key "common.yes"',
      );
    }));

  it("disabled news rejects before loading news copy", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/news"));

      expect(response.status).toBe(302);
      expect(() => t("news.none")).toThrow(
        'Missing translation for key "news.none"',
      );
    }));

  it("a disabled content page rejects before loading page copy", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/page/example"));

      expect(response.status).toBe(302);
      expect(() => t("site.pages.none")).toThrow(
        'Missing translation for key "site.pages.none"',
      );
    }));

  it("a disabled contact page rejects before loading contact copy", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/contact"));

      expect(response.status).toBe(302);
      expect(() => t("public.contact_email_label")).toThrow(
        'Missing translation for key "public.contact_email_label"',
      );
    }));

  it("an enabled public page loads public copy but not admin copy", () =>
    withColdMessages(async () => {
      await enablePublicSite();
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/"));

      expect(response.status).toBe(200);
      expect(t("common.yes")).toBe("Yes");
      expect(() => t("admin.dashboard.no_listings")).toThrow(
        'Missing translation for key "admin.dashboard.no_listings"',
      );
    }));

  it("a ticket page loads QR copy", async () => {
    const listing = await createTestListing();
    const { token } = await createTestAttendeeDirect(
      listing.id,
      "Cold Ticket",
      "cold-ticket@test.com",
    );

    await withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest(`/t/${token}`));

      expect(response.status).toBe(200);
      assertStringIncludes(await response.text(), 'alt="QR code"');
    });
  });

  it("an inherited admin segment leaves admin copy unloaded", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/admin/constructor"));

      expect(response.status).toBe(404);
      expect(() => t("admin.dashboard.no_listings")).toThrow(
        'Missing translation for key "admin.dashboard.no_listings"',
      );
    }));

  it("an unsigned admin request rejects before loading admin copy", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/admin/listings"));

      expect(response.status).toBe(302);
      expect(() => t("admin.footer.sql_queries")).toThrow(
        'Missing translation for key "admin.footer.sql_queries"',
      );
    }));

  it("the setup route loads setup copy", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/setup"));

      expect(response.status).toBe(302);
      expect(t("setup.title")).toBe("Setup");
    }));

  it("the scheduled route leaves builder copy unloaded", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(
        mockRequest("/scheduled", {
          headers: { "content-type": "application/x-www-form-urlencoded" },
          method: "POST",
        }),
      );

      expect(response.status).toBe(404);
      expect(() => t("builder.site_builder_title")).toThrow(
        'Missing translation for key "builder.site_builder_title"',
      );
    }));

  it("the admin API rejects before loading resource copy", () =>
    withColdMessages(async () => {
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/api/admin/groups"));

      expect(response.status).toBe(401);
      expect(() => t("groups.no_groups")).toThrow(
        'Missing translation for key "groups.no_groups"',
      );
      expect(() => t("holidays.col.start_date")).toThrow(
        'Missing translation for key "holidays.col.start_date"',
      );
    }));

  it("an unknown admin API route leaves public API copy unloaded", () =>
    withColdMessages(async () => {
      await enablePublicApi();

      const response = await adminGet("/api/admin/no-such-resource");

      expect(response.status).toBe(404);
      expect(() => t("payment.title")).toThrow(
        'Missing translation for key "payment.title"',
      );
    }));

  it("an admin segment leaves unrelated area copy unloaded", () =>
    withColdMessages(async () => {
      const response = await adminGet("/admin/listings");

      expect(response.status).toBe(200);
      expect(t("listings_table.add_listing")).toBe("Add Listing");
      expect(() => t("backup.page_title")).toThrow(
        'Missing translation for key "backup.page_title"',
      );
      expect(() => t("guide.title")).toThrow(
        'Missing translation for key "guide.title"',
      );
    }));

  it("the attendee segment loads its shared notes copy", () =>
    withColdMessages(async () => {
      const response = await adminGet("/admin/attendees");

      expect(response.status).toBe(200);
      expect(t("notes.add_link")).toBe("Add a note");
    }));

  it("the guide segment loads its own copy", () =>
    withColdMessages(async () => {
      const response = await adminGet("/admin/guide");

      expect(response.status).toBe(200);
      expect(t("guide.title")).toBe("Guide");
      expect(t("guide.table_reference.tag")).toBe("Tag");
      expect(t("listings_table.column.name.label")).toBe("Name");
      expect(t("admin.attendee_table.column.name.label")).toBe("Name");
    }));

  it("the formatting page loads only formatting guide copy", () =>
    withColdMessages(async () => {
      const response = await adminGet("/admin/formatting");

      expect(response.status).toBe(200);
      expect(t("guide.sections.text_formatting")).toBe("Text formatting");
      expect(() => t("guide.title")).toThrow(
        'Missing translation for key "guide.title"',
      );
    }));

  it("public feed routes load feed and noun copy on cold boot", () =>
    withColdMessages(async () => {
      await enablePublicSite();
      const { handleRequest } = await import("#routes");

      const response = await handleRequest(mockRequest("/feeds/listings.rss"));

      expect(response.status).toBe(200);
      assertStringIncludes(
        await response.text(),
        "<description>Listings from Listings</description>",
      );
      expect(t("terms.listings")).toBe("Listings");
      expect(() => t("admin.dashboard.no_listings")).toThrow(
        'Missing translation for key "admin.dashboard.no_listings"',
      );
    }));
});
