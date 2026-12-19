import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import {
  initFormSubmitDisable,
  initNavigationLoading,
} from "#src/ui/client/admin/form-submit-disable.ts";
import { NAV_LOADING_DELAY_MS } from "#src/ui/client/admin/loading-rules.ts";
import {
  createDomInstaller,
  createGlobalStash,
  fireEvent,
  requireElement,
} from "#test-utils/happy-dom.ts";

const dom = createDomInstaller();
const stash = createGlobalStash();
const FORM =
  '<form method="POST"><input name="name" value="Updated"><button type="submit">Save</button></form>';

const page = (html = FORM) => {
  const window = dom.installDom(html);
  const frames: FrameRequestCallback[] = [];
  stash.set("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  return {
    flush: () => {
      for (const callback of frames.splice(0)) callback(0);
    },
    submit: (selector = "form") => {
      const event = new window.Event("submit", {
        bubbles: true,
        cancelable: true,
      });
      fireEvent(requireElement(document, selector), event);
      return event;
    },
    window,
  };
};

const controls = (): { name: boolean; save: boolean } => ({
  name: requireElement<HTMLInputElement>(document, "input").disabled,
  save: requireElement<HTMLButtonElement>(document, "button").disabled,
});

const expectOnlyFirstSubmit = ({ flush, submit }: ReturnType<typeof page>) => {
  expect(submit().defaultPrevented).toBe(false);
  expect(submit().defaultPrevented).toBe(true);
  expect(controls()).toEqual({ name: false, save: false });
  flush();
  expect(controls()).toEqual({ name: true, save: true });
};

describe("form submit protection", () => {
  afterEach(async () => {
    await dom.cleanup();
    stash.restore();
  });

  for (const added of ["before", "after"] as const) {
    it(`locks a form added ${added} initialisation after its native submit`, () => {
      const browser = page(added === "before" ? FORM : "");
      initFormSubmitDisable();
      if (added === "after") document.body.innerHTML = FORM;
      expectOnlyFirstSubmit(browser);
      expect(requireElement<HTMLInputElement>(document, "input").value).toBe(
        "Updated",
      );
    });
  }

  for (const html of [
    '<form method="GET"><input><button type="submit">Search</button></form>',
  ]) {
    it(`leaves the form's own behaviour intact for ${html}`, () => {
      const { flush, submit } = page(html);
      initFormSubmitDisable();
      expect(submit().defaultPrevented).toBe(false);
      expect(submit().defaultPrevented).toBe(false);
      flush();
      expect(controls()).toEqual({ name: false, save: false });
    });
  }

  it("accepts another POST form while the first waits for a frame", () => {
    const { submit } = page(FORM + FORM);
    initFormSubmitDisable();
    expect(submit().defaultPrevented).toBe(false);
    expect(submit("form:last-of-type").defaultPrevented).toBe(false);
    expect(submit().defaultPrevented).toBe(true);
  });

  for (const cancelledAt of ["form", "document"] as const) {
    it(`keeps controls usable when the submit is cancelled at the ${cancelledAt}`, () => {
      const browser = page();
      initFormSubmitDisable();
      const form = requireElement<HTMLFormElement>(document, "form");
      const target = cancelledAt === "form" ? form : document;
      target.addEventListener("submit", (event) => event.preventDefault(), {
        once: true,
      });
      expect(browser.submit().defaultPrevented).toBe(true);
      browser.flush();
      expect(controls()).toEqual({ name: false, save: false });
      expectOnlyFirstSubmit(browser);
    });
  }

  it("allows a retry before the cancelled attempt reaches its frame", () => {
    const { flush, submit } = page();
    initFormSubmitDisable();
    document.addEventListener("submit", (event) => event.preventDefault(), {
      once: true,
    });
    expect(submit().defaultPrevented).toBe(true);
    expect(submit().defaultPrevented).toBe(false);
    flush();
    expect(controls()).toEqual({ name: true, save: true });
  });

  it("leaves controls usable when a non-form emits a submit event", () => {
    const { flush, window } = page();
    initFormSubmitDisable();
    const submit = new window.Event("submit", {
      bubbles: true,
      cancelable: true,
    });
    fireEvent(document, submit);
    flush();
    expect(submit.defaultPrevented).toBe(false);
    expect(controls()).toEqual({ name: false, save: false });
  });

  it("unlocks POST controls only after a back or forward restore", () => {
    const { flush, submit, window } = page(
      `${FORM}<form method="GET"><input disabled></form>`,
    );
    initFormSubmitDisable();
    expect(submit().defaultPrevented).toBe(false);
    flush();
    fireEvent(
      window,
      Object.assign(new window.Event("pageshow"), { persisted: false }),
    );
    expect(controls()).toEqual({ name: true, save: true });
    expect(submit().defaultPrevented).toBe(true);
    fireEvent(
      window,
      Object.assign(new window.Event("pageshow"), { persisted: true }),
    );
    expect(controls()).toEqual({ name: false, save: false });
    expect(submit().defaultPrevented).toBe(false);
    expect(
      requireElement<HTMLInputElement>(document, 'form[method="GET"] input')
        .disabled,
    ).toBe(true);
  });

  it("ignores a pending frame after the browser restores the page", () => {
    const { flush, submit, window } = page();
    initFormSubmitDisable();
    expect(submit().defaultPrevented).toBe(false);
    fireEvent(
      window,
      Object.assign(new window.Event("pageshow"), { persisted: true }),
    );
    flush();
    expect(controls()).toEqual({ name: false, save: false });
    expect(submit().defaultPrevented).toBe(false);
  });

  it("marks the clicked submitter and form aria-busy on POST, and clears both on bfcache restore", () => {
    const html =
      '<form method="POST"><button id="save" type="submit">Save</button><button id="save-new" type="submit">Save and add</button></form>';
    const { flush, window } = page(html);
    initFormSubmitDisable();
    const form = requireElement<HTMLFormElement>(document, "form");
    const save = requireElement<HTMLButtonElement>(document, "#save");
    const saveNew = requireElement<HTMLButtonElement>(document, "#save-new");
    const submit = Object.assign(
      new window.Event("submit", { bubbles: true, cancelable: true }),
      { submitter: saveNew },
    );

    fireEvent(form, submit);
    flush();

    expect(form.getAttribute("aria-busy")).toBe("true");
    expect(save.getAttribute("aria-busy")).toBeNull();
    expect(saveNew.getAttribute("aria-busy")).toBe("true");

    fireEvent(
      window,
      Object.assign(new window.Event("pageshow"), { persisted: true }),
    );

    expect(form.getAttribute("aria-busy")).toBeNull();
    expect(saveNew.getAttribute("aria-busy")).toBeNull();
  });

  it("falls back to the first enabled submit button when submitter is absent", () => {
    submitFlushedForm(
      '<form method="POST"><button id="plain" type="button">Cancel</button><button id="off" type="submit" disabled>Off</button><button id="primary">Save</button></form>',
    );

    expect(
      requireElement(document, "#plain").getAttribute("aria-busy"),
    ).toBeNull();
    expect(
      requireElement(document, "#off").getAttribute("aria-busy"),
    ).toBeNull();
    expect(requireElement(document, "#primary").getAttribute("aria-busy")).toBe(
      "true",
    );
  });

  const submitFlushedForm = (html: string): HTMLFormElement => {
    const { flush, window } = page(html);
    initFormSubmitDisable();
    const form = requireElement<HTMLFormElement>(document, "form");
    fireEvent(
      form,
      new window.Event("submit", { bubbles: true, cancelable: true }),
    );
    flush();
    return form;
  };

  it("still marks a POST form busy when it holds no submit button", () => {
    const form = submitFlushedForm(
      '<form method="POST"><input name="x"></form>',
    );

    expect(form.getAttribute("aria-busy")).toBe("true");
  });

  it("leaves aria-busy unset when submit is cancelled or on a GET form", () => {
    const form = submitFlushedForm(
      '<form method="GET"><button type="submit">Filter</button></form>',
    );

    expect(form.getAttribute("aria-busy")).toBeNull();
    expect(
      requireElement(document, "button").getAttribute("aria-busy"),
    ).toBeNull();
  });

  it("blocks a rapid duplicate POST submit before requestAnimationFrame fires and unlocks on bfcache return", () => {
    const { flush, window } = page();
    initFormSubmitDisable();
    const form = requireElement<HTMLFormElement>(document, "form");
    const first = new window.Event("submit", {
      bubbles: true,
      cancelable: true,
    });
    const second = new window.Event("submit", {
      bubbles: true,
      cancelable: true,
    });
    fireEvent(form, first);
    fireEvent(form, second);

    expect(first.defaultPrevented).toBe(false);
    expect(second.defaultPrevented).toBe(true);

    flush();
    fireEvent(
      window,
      Object.assign(new window.Event("pageshow"), { persisted: true }),
    );
    expect(form.getAttribute("aria-busy")).toBeNull();
    const third = new window.Event("submit", {
      bubbles: true,
      cancelable: true,
    });
    fireEvent(form, third);
    expect(third.defaultPrevented).toBe(false);
  });
});

describe("delayed page navigation loading indicator", () => {
  afterEach(async () => {
    await dom.cleanup();
    stash.restore();
  });

  const navPage = (html: string) => {
    const { flush, window } = page(html);
    const scheduled = new Map<number, { fn: () => void; delay: number }>();
    // single-assignment-ignore: fake timer queue in test harness
    let nextId = 1;
    // single-assignment-ignore: installs fake setTimeout global for test
    stash.set("setTimeout", (fn: () => void, delay: number) => {
      const id = nextId;
      nextId = id + 1;
      // single-assignment-ignore: fake timer registry records pending callbacks
      scheduled.set(id, { delay, fn });
      return id;
    });
    // single-assignment-ignore: installs fake clearTimeout global for test
    stash.set("clearTimeout", (id: number) => {
      // single-assignment-ignore: fake timer registry removes cancelled callback
      scheduled.delete(id);
    });
    const runTimers = () => {
      for (const [id, entry] of [...scheduled.entries()]) {
        // single-assignment-ignore: fake timer registry drains fired callback
        scheduled.delete(id);
        entry.fn();
      }
    };
    const click = (target: Element, init: { ctrlKey?: boolean } = {}) => {
      fireEvent(
        target,
        new window.MouseEvent("click", {
          bubbles: true,
          button: 0,
          cancelable: true,
          ...init,
        }),
      );
    };
    return { click, flush, runTimers, scheduled, window };
  };

  it("waits for the delay before showing the top bar on a navigating link click", () => {
    const { click, flush, runTimers, scheduled } = navPage(
      '<a href="/admin/attendees"><span>Attendees</span></a>',
    );
    initNavigationLoading();

    click(requireElement(document, "span"));
    flush();

    expect(
      document.documentElement.getAttribute("data-nav-loading"),
    ).toBeNull();
    expect([...scheduled.values()].map((entry) => entry.delay)).toEqual([
      NAV_LOADING_DELAY_MS,
    ]);

    runTimers();
    expect(document.documentElement.getAttribute("data-nav-loading")).toBe(
      "true",
    );
  });

  it("triggers the delayed top bar on a navigating GET form submit", () => {
    const { flush, runTimers, window } = navPage(
      '<form><button type="submit">Search</button></form>',
    );
    initNavigationLoading();
    fireEvent(
      requireElement(document, "form"),
      new window.Event("submit", { bubbles: true, cancelable: true }),
    );
    flush();
    runTimers();

    expect(document.documentElement.getAttribute("data-nav-loading")).toBe(
      "true",
    );
  });

  it("ignores non-navigating submits and non-element targets", () => {
    const { flush, runTimers, scheduled, window } = navPage(
      '<form id="post" method="POST"><button type="submit">Go</button></form>' +
        '<form id="blank-get" method="GET" target="_blank"><button type="submit">Pop</button></form>' +
        '<form id="stopped" method="GET"><button type="submit">Stop</button></form>',
    );
    initNavigationLoading();
    requireElement(document, "#stopped").addEventListener("submit", (event) =>
      event.preventDefault(),
    );

    fireEvent(
      document,
      new window.MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    fireEvent(
      document,
      new window.Event("submit", { bubbles: true, cancelable: true }),
    );
    for (const id of ["#post", "#blank-get", "#stopped"]) {
      fireEvent(
        requireElement(document, id),
        new window.Event("submit", { bubbles: true, cancelable: true }),
      );
    }
    flush();
    runTimers();

    expect(scheduled.size).toBe(0);
    expect(
      document.documentElement.getAttribute("data-nav-loading"),
    ).toBeNull();
  });

  for (const clearEvent of ["pagehide", "pageshow", "escape"] as const) {
    it(`clears pending and active loading state on ${clearEvent}`, () => {
      const { click, flush, runTimers, scheduled, window } = navPage(
        '<a href="/admin/attendees">Attendees</a>',
      );
      initNavigationLoading();
      const link = requireElement(document, "a");
      const dismiss = () => {
        if (clearEvent === "escape") {
          fireEvent(
            document,
            new window.KeyboardEvent("keydown", { key: "Escape" }),
          );
          return;
        }
        fireEvent(window, new window.Event(clearEvent));
      };

      click(link);
      flush();
      expect(scheduled.size).toBe(1);
      dismiss();
      expect(scheduled.size).toBe(0);
      expect(
        document.documentElement.getAttribute("data-nav-loading"),
      ).toBeNull();

      click(link);
      flush();
      runTimers();
      expect(document.documentElement.getAttribute("data-nav-loading")).toBe(
        "true",
      );
      dismiss();
      expect(
        document.documentElement.getAttribute("data-nav-loading"),
      ).toBeNull();
    });
  }

  it("replaces an earlier pending timer when a second navigating link is clicked", () => {
    const { click, flush, scheduled } = navPage(
      '<a id="a" href="/admin/a">A</a><a id="b" href="/admin/b">B</a>',
    );
    initNavigationLoading();
    for (const id of ["#a", "#b"]) {
      click(requireElement(document, id));
      flush();
    }
    expect(scheduled.size).toBe(1);
  });

  it("ignores prevented clicks, modified clicks, downloads, anchors, and non-Escape keys", () => {
    const { click, flush, runTimers, scheduled, window } = navPage(
      '<a id="prevented" href="/admin/x">X</a>' +
        '<a id="csv" href="/admin/listings/csv">CSV</a>' +
        '<a id="dl" href="/admin/file" download>DL</a>' +
        '<a id="hash" href="#top">Top</a>' +
        '<a id="blank" href="/admin/new" target="_blank">New</a>' +
        '<p id="plain">Text</p>',
    );
    initNavigationLoading();
    requireElement(document, "#prevented").addEventListener("click", (event) =>
      event.preventDefault(),
    );

    for (const selector of [
      "#prevented",
      "#csv",
      "#dl",
      "#hash",
      "#blank",
      "#plain",
    ]) {
      click(requireElement(document, selector));
    }
    click(requireElement(document, "#prevented"), { ctrlKey: true });
    flush();
    runTimers();

    expect(scheduled.size).toBe(0);
    expect(
      document.documentElement.getAttribute("data-nav-loading"),
    ).toBeNull();

    document.documentElement.setAttribute("data-nav-loading", "true");
    fireEvent(document, new window.KeyboardEvent("keydown", { key: "Enter" }));
    expect(document.documentElement.getAttribute("data-nav-loading")).toBe(
      "true",
    );
  });
});
