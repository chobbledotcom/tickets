import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { range } from "#fp";
import { stateCell } from "#shared/fp-cells.ts";
import { initAdminModalShell } from "#src/ui/client/admin/modal.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { requireElement } from "#test-utils/happy-dom.ts";
import {
  cleanup,
  enhanced,
  toolbarButton,
} from "#test-utils/markdown-editor-dom.ts";

const fetchStub = stateCell<ReturnType<typeof stubFetch> | null>(null);

afterEach(async () => {
  fetchStub.get()?.restore();
  fetchStub.write(null);
  await cleanup();
});

const flush = async (): Promise<void> => {
  for (const _ of range(0, 6)) await Promise.resolve();
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });

const twoBookings = () =>
  jsonResponse({
    bookings: [
      { kind: "listing", name: "Summer Camp", slug: "summer-camp" },
      { kind: "group", name: "Weekend Pass", slug: "weekend-pass" },
    ],
  });

describe("the booking picker dialog", () => {
  it("renders the booking button in the toolbar and hides it without the template", async () => {
    const withTemplate = enhanced("hello");
    const visible = toolbarButton(withTemplate.window, "booking");
    expect(visible.textContent).toBe("Booking");
    expect(visible.getAttribute("aria-label")).toBe("Insert booking form");
    expect(visible.getAttribute("aria-haspopup")).toBe("dialog");
    expect(visible.hidden).toBe(false);
    withTemplate.handle.view.destroy();
    await cleanup();

    const withoutTemplate = enhanced("hello", { bookingPicker: false });
    const hidden = toolbarButton(withoutTemplate.window, "booking");
    expect(hidden.hidden).toBe(true);
    withoutTemplate.handle.view.destroy();
  });

  it("opens the picker, inserts the chosen booking shortcode, and closes", async () => {
    fetchStub.write(stubFetch(() => Promise.resolve(twoBookings())));
    const { window, textarea, handle } = enhanced("Intro");
    initAdminModalShell();

    const button = toolbarButton(window, "booking");
    button.click();
    // Clicking again while open raises the modal without re-fetching.
    button.click();
    await flush();

    const options =
      window.document.querySelectorAll<HTMLButtonElement>(".md-booking-option");
    expect(options.length).toBe(2);
    expect(options[0]?.textContent).toContain("Summer Camp");
    expect(options[0]?.textContent).toContain("[booking:summer-camp]");
    expect(options[1]?.textContent).toContain("Weekend Pass");

    options[0]?.click();
    expect(textarea.value).toContain("[booking:summer-camp]");
    expect(window.document.querySelector("dialog.admin-modal")).toBeNull();
    handle.view.destroy();
  });

  it("shows empty and load-failed notes cleanly", async () => {
    fetchStub.write(
      stubFetch(() => Promise.resolve(jsonResponse({ bookings: [] }))),
    );
    const emptyRun = enhanced("Intro");
    initAdminModalShell();
    toolbarButton(emptyRun.window, "booking").click();
    await flush();
    expect(
      requireElement(emptyRun.window.document, ".md-booking-note").textContent,
    ).toBe("No active listings or groups yet.");
    emptyRun.handle.view.destroy();
    await cleanup();
    fetchStub.get()?.restore();

    fetchStub.write(
      stubFetch(() => Promise.resolve(new Response("boom", { status: 500 }))),
    );
    const failedRun = enhanced("Intro");
    initAdminModalShell();
    toolbarButton(failedRun.window, "booking").click();
    await flush();
    expect(
      requireElement(failedRun.window.document, ".md-booking-note").textContent,
    ).toBe("Could not load booking options. Please try again.");
    failedRun.handle.view.destroy();
  });

  it("ignores late responses when closed early and ignores clicks after destroy", async () => {
    const deferred = Promise.withResolvers<Response>();
    fetchStub.write(stubFetch(() => deferred.promise));
    const { window, handle } = enhanced("Intro");
    initAdminModalShell();
    const button = toolbarButton(window, "booking");
    button.click();
    requireElement<HTMLButtonElement>(
      window.document,
      ".admin-modal-close",
    ).click();
    deferred.resolve(twoBookings());
    await flush();
    expect(window.document.querySelector(".md-booking-option")).toBeNull();

    handle.view.destroy();
    button.click();
    expect(window.document.querySelector("dialog.admin-modal")).toBeNull();
  });

  it("renders a visual booking card node view and resolves its name", async () => {
    fetchStub.write(stubFetch(() => Promise.resolve(twoBookings())));
    const { window, handle } = enhanced("[booking:summer-camp]");
    const card = requireElement(window.document, ".md-booking-embed");
    expect(card.getAttribute("data-booking-embed")).toBe("summer-camp");
    await flush();
    expect(card.textContent).toContain("Summer Camp");
    expect(card.textContent).toContain("[booking:summer-camp]");

    // Updating the node replaces the displayed slug/name cleanly.
    const pos = 0;
    const node = handle.view.state.schema.nodes.booking_embed?.create({
      slug: "weekend-pass",
    });
    if (node) {
      handle.view.dispatch(
        handle.view.state.tr.replaceRangeWith(pos, pos + 1, node),
      );
    }
    await flush();
    expect(card.textContent).toContain("Weekend Pass");
    handle.view.destroy();
  });

  it("keeps the slug fallback when the booking library fails for a node view", async () => {
    fetchStub.write(
      stubFetch(() => Promise.resolve(new Response("boom", { status: 500 }))),
    );
    const { window, handle } = enhanced("[booking:summer-camp]");
    const card = requireElement(window.document, ".md-booking-embed");
    await flush();
    expect(card.textContent).toBe("summer-camp[booking:summer-camp]");
    handle.view.destroy();
  });
});
