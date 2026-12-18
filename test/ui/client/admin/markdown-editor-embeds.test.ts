import { expect } from "@std/expect";
import { afterEach, describe, it } from "@std/testing/bdd";
import { initAdminModalShell } from "#src/ui/client/admin/modal.ts";
import { requireElement } from "#test-utils/happy-dom.ts";
import {
  cleanup,
  enhanced,
  expectPickerToolbarButton,
  toolbarButton,
} from "#test-utils/markdown-editor-dom.ts";

afterEach(async () => {
  await cleanup();
});

describe("the media embed dialog", () => {
  it("renders the embed button and hides it without the template", async () => {
    await expectPickerToolbarButton("embed", {
      ariaLabel: "Insert media embed",
      omitOption: "mediaEmbedPicker",
      text: "Embed",
    });
  });

  it("shows aspect ratio only for Other, validates errors, and inserts valid embeds", () => {
    const { window, textarea, handle } = enhanced("Intro");
    initAdminModalShell();

    const button = toolbarButton(window, "embed");
    button.click();
    const form = requireElement<HTMLElement>(window.document, ".md-embed-form");
    const submitButton = requireElement<HTMLButtonElement>(
      form,
      ".md-embed-submit",
    );
    const provider = requireElement<HTMLSelectElement>(
      form,
      'select[name="provider"]',
    );
    const aspectField = requireElement<HTMLElement>(
      form,
      ".md-embed-aspect-field",
    );
    const aspectInput = requireElement<HTMLInputElement>(
      form,
      'input[name="aspectRatio"]',
    );
    const urlInput = requireElement<HTMLInputElement>(
      form,
      'input[name="url"]',
    );
    const errorEl = requireElement<HTMLElement>(form, ".md-embed-note");

    const setValue = (
      field: HTMLInputElement | HTMLSelectElement,
      value: string,
    ): void => {
      Object.assign(field, { value });
    };

    const submitForm = () => submitButton.click();

    expect(aspectField.hidden).toBe(true);

    // Non-Enter keydown does not submit.
    form.dispatchEvent(
      new window.KeyboardEvent("keydown", { bubbles: true, key: "a" }),
    );
    expect(errorEl.hidden).toBe(true);

    // Invalid URL for YouTube shows inline error and keeps modal open.
    setValue(urlInput, "https://vimeo.com/123");
    submitForm();
    expect(errorEl.hidden).toBe(false);
    expect(errorEl.getAttribute("role")).toBe("alert");
    expect(errorEl.textContent).toBe("Enter a valid YouTube HTTPS URL");
    expect(window.document.querySelector("dialog.admin-modal")).not.toBeNull();

    // Valid YouTube watch URL normalizes and inserts [embed:...:16/9] via Enter.
    setValue(urlInput, "https://youtu.be/dQw4w9WgXcQ");
    form.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Enter",
      }),
    );
    expect(textarea.value).toContain(
      "[embed:https://www.youtube.com/embed/dQw4w9WgXcQ:16/9]",
    );
    expect(window.document.querySelector("dialog.admin-modal")).toBeNull();

    // Selecting "other" reveals aspect ratio and validates x/y.
    button.click();
    setValue(provider, "other");
    provider.dispatchEvent(new window.Event("change", { bubbles: true }));
    expect(aspectField.hidden).toBe(false);
    expect(aspectInput.required).toBe(true);

    setValue(urlInput, "https://example.org/embed/1");
    setValue(aspectInput, "bad");
    submitForm();
    expect(errorEl.hidden).toBe(false);
    expect(errorEl.textContent).toBe("Enter an aspect ratio like 16/9");

    setValue(aspectInput, "4/3");
    submitForm();
    expect(textarea.value).toContain("[embed:https://example.org/embed/1:4/3]");

    // Closing via the modal close button closes the dialog cleanly.
    button.click();
    requireElement<HTMLButtonElement>(
      window.document,
      ".admin-modal-close",
    ).click();
    expect(window.document.querySelector("dialog.admin-modal")).toBeNull();
    handle.view.destroy();

    // Clicking after destroy does nothing.
    button.click();
    expect(window.document.querySelector("dialog.admin-modal")).toBeNull();
  });

  it("renders a media embed card node view and updates cleanly", () => {
    const { window, handle } = enhanced(
      "[embed:https://www.youtube.com/embed/abc:16/9]",
    );
    const card = requireElement(window.document, ".md-media-embed");
    expect(card.textContent).toContain("www.youtube.com (16/9)");
    expect(card.textContent).toContain(
      "[embed:https://www.youtube.com/embed/abc:16/9]",
    );

    const updated = handle.view.state.schema.nodes.media_embed?.create({
      aspectRatio: "1/1",
      url: "https://bandcamp.com/EmbeddedPlayer/album=1/",
    });
    if (updated) {
      handle.view.dispatch(
        handle.view.state.tr.replaceRangeWith(0, 1, updated),
      );
    }
    expect(card.textContent).toContain("bandcamp.com (1/1)");
    handle.view.destroy();
  });
});
