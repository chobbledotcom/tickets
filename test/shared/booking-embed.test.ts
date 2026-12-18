import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  bookingShortcode,
  parseBookingShortcode,
  renderBookingEmbedIframe,
} from "#shared/booking-embed.ts";
import { renderMarkdown, renderPageMarkdown } from "#shared/markdown.ts";
import { withRequestStore } from "#shared/request-context.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describe("booking embed shortcode", () => {
  it("formats and parses valid single-slug shortcodes", () => {
    expect(bookingShortcode("summer-camp")).toBe("[booking:summer-camp]");
    expect(parseBookingShortcode("[booking:summer-camp]")).toBe("summer-camp");
    expect(parseBookingShortcode("  [booking:event_2026]  ")).toBe(
      "event_2026",
    );
  });

  it("rejects invalid slugs, multi-slug strings, and surrounding text", () => {
    const invalid = [
      "",
      "[booking:]",
      "[booking:UPPER]",
      "[booking:../admin]",
      "[booking:a+b]",
      "[booking:a/b]",
      "[booking:a--b]",
      "[booking:a b]",
      "See [booking:summer-camp] here",
      "[booking:summer-camp] extra",
    ];
    expect(invalid.map(parseBookingShortcode)).toEqual(
      invalid.map(() => undefined),
    );
  });

  it("escapes the iframe title attribute", () => {
    expect(renderBookingEmbedIframe("summer-camp", 'Book "Now" & Save')).toBe(
      '<iframe class="booking-embed" data-booking-embed="summer-camp" loading="lazy" src="/ticket/summer-camp?iframe=true" title="Book &quot;Now&quot; &amp; Save"></iframe>\n',
    );
  });

  it("expands standalone shortcodes only in renderPageMarkdown", () => {
    const source = "Intro\n\n[booking:summer-camp]\n\nOutro";
    const pageHtml = renderPageMarkdown(source);
    expect(pageHtml).toContain("<p>Intro</p>");
    expect(pageHtml).toContain(
      '<iframe class="booking-embed" data-booking-embed="summer-camp" loading="lazy" src="/ticket/summer-camp?iframe=true" title="Booking form"></iframe>',
    );
    expect(pageHtml).toContain("<p>Outro</p>");

    const plainHtml = renderMarkdown(source);
    expect(plainHtml).not.toContain("<iframe");
    expect(plainHtml).toContain("<p>[booking:summer-camp]</p>");
  });

  it("keeps inline shortcodes, code blocks, and invalid shortcodes literal", () => {
    const source = [
      "See [booking:summer-camp] inline.",
      "",
      "```",
      "[booking:summer-camp]",
      "```",
      "",
      "[booking:../admin]",
    ].join("\n");
    const html = renderPageMarkdown(source);
    expect(html).not.toContain("<iframe");
    expect(html).toContain("See [booking:summer-camp] inline.");
    expect(html).toContain("[booking:../admin]");
  });

  it("suppresses booking embeds when already in iframe mode", async () => {
    const html = await withRequestContext(() => {
      withRequestStore((store) => {
        Object.assign(store, { iframe: true });
      });
      return renderPageMarkdown("[booking:summer-camp]");
    });
    expect(html).not.toContain("<iframe");
    expect(html).toContain("<p>[booking:summer-camp]</p>");
  });
});
