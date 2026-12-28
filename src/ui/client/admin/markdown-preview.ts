// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * Markdown preview adds a "Preview" link under each markdown field. Clicking
 * it renders the current content through `/admin/markdown-preview` and shows
 * it in the shared admin modal.
 *
 * Rendering happens server-side so the preview matches the public page exactly
 * and is sanitised (raw HTML escaped, unsafe URLs stripped) before it reaches
 * the DOM. The request carries the page's CSRF token so it cannot be triggered
 * cross-site. The modal's words come from the inert `<template>` that the
 * admin shell renders.
 */

import {
  MARKDOWN_PREVIEW_TEMPLATE_ID,
  type PreviewCopy,
  type PreviewNote,
} from "#features/markdown-preview/copy.ts";
import { once } from "#fp";
import { attachBookingEmbeds } from "#src/ui/client/admin/booking-embeds.ts";
import { openAdminModal } from "#src/ui/client/admin/modal.ts";
import {
  cloneContent,
  createElement,
  csrfTokenFor,
  requiredChild,
} from "#src/ui/client/dom.ts";
import { createRequestGate } from "#src/ui/client/lifecycle.ts";

/** A failed request leaves the field's text intact. */
const fetchPreview = async (
  textarea: HTMLTextAreaElement,
): Promise<string | null> => {
  const body = new URLSearchParams({
    content: textarea.value,
    csrfToken: csrfTokenFor(textarea),
  }).toString();
  try {
    const response = await fetch("/admin/markdown-preview", {
      body,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      method: "POST",
    });
    return response.ok ? (await response.text()).trim() : null;
  } catch {
    return null;
  }
};

/**
 * The character counter (added earlier by initCharCounters) sits immediately
 * after the textarea. Returns it so it can be moved into the footer, opposite
 * the preview link.
 */
const counterAfter = (textarea: HTMLTextAreaElement): Element | null => {
  const next = textarea.nextElementSibling;
  return next?.classList.contains("char-counter") ? next : null;
};

export const initMarkdownPreview = (): void => {
  const textareas = document.querySelectorAll<HTMLTextAreaElement>(
    "textarea[data-markdown-preview]",
  );
  if (textareas.length === 0) return;

  const template = requiredChild<HTMLTemplateElement>(
    document,
    `template#${MARKDOWN_PREVIEW_TEMPLATE_ID}`,
  );
  const copyFor = (name: PreviewCopy): Element =>
    requiredChild(template.content, `[data-copy="${name}"]`);
  const open = copyFor("open");
  const heading = copyFor("title").textContent;
  const notes: Record<PreviewNote, Element> = {
    empty: copyFor("empty"),
    failed: copyFor("failed"),
    loading: copyFor("loading"),
  };

  for (const [index, textarea] of textareas.entries()) {
    // Capture the counter before inserting the footer, which otherwise becomes
    // the textarea's next sibling.
    const counter = counterAfter(textarea);

    const footer = createElement("div", { className: "md-editor-footer" });

    const link = cloneContent(open);
    const getContent = once(() =>
      createElement("div", { className: "md-preview-content prose" }),
    );
    const request = createRequestGate();
    link.addEventListener("click", async () => {
      const preview = openAdminModal(
        {
          collapsedTitle: heading,
          key: `markdown-preview:${index}`,
          title: heading,
        },
        getContent(),
      );
      preview.replaceChildren(cloneContent(notes.loading));
      const current = request.next();
      const html = await fetchPreview(textarea);
      if (!request.isCurrent(current)) return;
      if (html === null || html === "") {
        const note = html === null ? notes.failed : notes.empty;
        preview.replaceChildren(cloneContent(note));
      } else {
        preview.innerHTML = html;
        attachBookingEmbeds(preview);
      }
    });

    textarea.insertAdjacentElement("afterend", footer);
    footer.append(link);
    if (counter !== null) footer.append(counter);
  }
};
