// test-groups: run-alone
import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  clickDelegate,
  cloneContent,
  createButton,
  createElement,
  createHiddenInput,
  createThumbnail,
  csrfTokenFor,
  enhanceAll,
  forEachMatch,
  labeledButton,
  metaCsrfToken,
  NetworkError,
  navigateTo,
  postJson,
  requiredAttribute,
  requiredById,
  requiredChild,
  setButtonBusy,
  setDomProps,
  setValue,
  setValueAndNotify,
  textElement,
  UnreadableAnswerError,
} from "#src/ui/client/dom.ts";
import { stubFetch, stubJsonPostFetch } from "#test-utils/fetch-stub.ts";
import {
  createDomInstaller,
  createGlobalStash,
} from "#test-utils/happy-dom.ts";

describe("client dom helpers", () => {
  const dom = createDomInstaller(["Element", "Event"]);
  afterEach(() => dom.cleanup());

  const eventWithTarget = (target: EventTarget): Event => {
    const event = new Event("click", { cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    return event;
  };

  it("createButton, labeledButton, and createHiddenInput make their elements", () => {
    dom.installDom("");
    const button = createButton("cart-add");
    const plain = labeledButton("Remove");
    const styled = labeledButton("Close", "close");
    const input = createHiddenInput("csrfToken", "page-token");
    expect([button.tagName, button.type, button.className]).toEqual([
      "BUTTON",
      "button",
      "cart-add",
    ]);
    expect([
      plain.type,
      plain.className,
      plain.textContent,
      styled.className,
      styled.textContent,
    ]).toEqual(["button", "", "Remove", "close", "Close"]);
    expect([input.tagName, input.type, input.name, input.value]).toEqual([
      "INPUT",
      "hidden",
      "csrfToken",
      "page-token",
    ]);
  });

  it("setButtonBusy toggles disabled and aria-busy together", () => {
    dom.installDom("");
    const button = createButton("save");
    setButtonBusy(button, true);
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    setButtonBusy(button, false);
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-busy")).toBeNull();
  });

  it("createThumbnail makes a picture with its source, hint, and no alt text", () => {
    dom.installDom("");
    const lazy = createThumbnail("/image/one.webp", "lazy");
    expect(lazy.tagName).toBe("IMG");
    expect(lazy.getAttribute("alt")).toBe("");
    expect(lazy.loading).toBe("lazy");
    expect(lazy.getAttribute("src")).toBe("/image/one.webp");
    expect(createThumbnail("/image/two.webp", "eager").loading).toBe("eager");
  });

  it("cloneContent copies the whole subtree into a new node", () => {
    dom.installDom('<div id="source"><span>inner</span></div>');
    const source = requiredChild<HTMLElement>(document, "#source");
    const copy = cloneContent(source);
    expect(copy).not.toBe(source);
    expect(requiredChild(copy, "span").textContent).toBe("inner");
  });

  it("clickDelegate wires the match and ignores other targets", () => {
    dom.installDom('<button data-delegate="yes">Open</button><p>Outside</p>');
    using add = spy(document, "addEventListener");
    const handler = spy(() => {});
    clickDelegate<HTMLElement>("[data-delegate]", handler)();
    const listener = add.calls[0]!.args[1] as (event: Event) => void;

    const button = requiredChild<HTMLButtonElement>(document, "button");
    const match = eventWithTarget(button);
    listener(match);
    expect(handler.calls.length).toBe(1);
    expect(match.defaultPrevented).toBe(true);

    listener(eventWithTarget(requiredChild(document, "p")));
    expect(handler.calls.length).toBe(1);

    listener(eventWithTarget(document));
    expect(handler.calls.length).toBe(1);
  });

  it("postJson posts the body with the CSRF header and reads the JSON answer", async () => {
    using _fetch = stubJsonPostFetch(
      "/admin/scan",
      "csrf-token",
      { token: "abc" },
      { status: "checked_in" },
    );

    expect(
      await postJson("/admin/scan", "csrf-token", { token: "abc" }),
    ).toEqual({ status: "checked_in" });
  });

  it("postJson refuses an answer that is not JSON", async () => {
    using _fetch = stubFetch(
      () =>
        new Response("<h1>Busy</h1>", {
          headers: { "content-type": "text/html" },
          status: 503,
        }),
    );

    await expect(
      postJson("/admin/scan", "csrf-token", { token: "abc" }),
    ).rejects.toThrow(
      new UnreadableAnswerError(
        "The request to /admin/scan answered 503 without JSON",
      ),
    );
  });

  it("postJson wraps a rejected fetch in NetworkError", async () => {
    using _fetch = stubFetch(() => Promise.reject(new TypeError("offline")));

    await expect(
      postJson("/admin/scan", "csrf-token", { token: "abc" }),
    ).rejects.toThrow(
      new NetworkError("The request to /admin/scan never reached the server"),
    );
  });

  it("requiredChild answers the one element the selector names", () => {
    dom.installDom(
      '<form><input id="name-box" name="name" value="Harbour"></form>',
    );
    const form = requiredChild<HTMLFormElement>(document, "form");
    expect(requiredChild<HTMLInputElement>(form, "input").value).toBe(
      "Harbour",
    );
    expect(requiredById<HTMLInputElement>("name-box").value).toBe("Harbour");
  });

  it("requiredChild names the selector that matched nothing", () => {
    dom.installDom("<form></form>");
    expect(() => requiredChild(document, "dialog")).toThrow(
      "Missing element: dialog",
    );
  });

  it("requiredAttribute answers the attribute's text, even when empty", () => {
    dom.installDom(
      '<div data-scan-path="/admin/listing/9/scan" data-empty=""></div>',
    );
    const div = requiredChild(document, "div");
    expect(requiredAttribute(div, "data-scan-path")).toBe(
      "/admin/listing/9/scan",
    );
    expect(requiredAttribute(div, "data-empty")).toBe("");
  });

  it("requiredAttribute names the attribute the element lacks", () => {
    dom.installDom("<div></div>");
    expect(() =>
      requiredAttribute(requiredChild(document, "div"), "data-scan-path"),
    ).toThrow("Missing attribute: data-scan-path");
  });

  it("csrfTokenFor reads the token from the element's form", () => {
    dom.installDom(
      '<form><input name="csrfToken" value="page-token"><textarea></textarea></form>',
    );
    const textarea = requiredChild<HTMLTextAreaElement>(document, "textarea");
    expect(csrfTokenFor(textarea)).toBe("page-token");
  });

  it("csrfTokenFor answers empty without a form or a token field", () => {
    dom.installDom("<p>Loose</p><form></form>");
    expect(csrfTokenFor(requiredChild(document, "p"))).toBe("");
    expect(csrfTokenFor(requiredChild(document, "form"))).toBe("");
  });

  it("metaCsrfToken reads the page meta tag content", () => {
    dom.installDom('<meta name="csrf-token" content="meta-secret">');
    expect(metaCsrfToken()).toBe("meta-secret");
  });

  it("textElement and setValueAndNotify set text, class, value, and bubbling events", () => {
    dom.installDom('<form><input value="old"></form>');
    const plain = textElement("span", "Hello");
    const styled = textElement("p", "Notice", "notice");
    expect([plain.tagName, plain.textContent, plain.className]).toEqual([
      "SPAN",
      "Hello",
      "",
    ]);
    expect([styled.tagName, styled.textContent, styled.className]).toEqual([
      "P",
      "Notice",
      "notice",
    ]);

    const form = requiredChild<HTMLFormElement>(document, "form");
    const input = requiredChild<HTMLInputElement>(form, "input");
    const seen: string[] = [];
    form.addEventListener("input", () => seen.push(`input:${input.value}`));
    form.addEventListener("change", () => seen.push(`change:${input.value}`));
    setValueAndNotify(input, "typed");
    setValueAndNotify(input, "committed", "change");
    expect(seen).toEqual(["input:typed", "change:committed"]);
  });

  it("forEachMatch and enhanceAll run fn for every matching element, and no others", () => {
    dom.installDom(
      '<a class="x" href="/1"></a><a class="x" href="/2"></a>' +
        '<a class="y" href="/3"></a>',
    );
    const hrefs: string[] = [];
    forEachMatch<HTMLAnchorElement>("a.x", (link) =>
      hrefs.push(link.getAttribute("href") ?? ""),
    );
    expect(hrefs).toEqual(["/1", "/2"]);

    const enhanced: string[] = [];
    enhanceAll<HTMLAnchorElement>("a.y", (link) =>
      enhanced.push(link.getAttribute("href") ?? ""),
    )();
    expect(enhanced).toEqual(["/3"]);
  });

  it("createElement, setDomProps, setValue, and navigateTo update DOM targets", () => {
    dom.installDom('<input value="old">');
    const details = createElement("details", { open: true, title: "Info" });
    expect([details.open, details.title]).toEqual([true, "Info"]);
    setDomProps(details, { open: false });
    expect(details.open).toBe(false);

    const input = requiredChild<HTMLInputElement>(document, "input");
    setValue(input, "new");
    expect(input.value).toBe("new");

    const stash = createGlobalStash();
    const visited: string[] = [];
    try {
      stash.set("location", {
        set href(url: string) {
          visited.push(url);
        },
      });
      navigateTo("/next");
      expect(visited).toEqual(["/next"]);
    } finally {
      stash.restore();
    }
  });
});
