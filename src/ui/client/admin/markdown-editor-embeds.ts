// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/**
 * The media embed modal form and node view for the markdown editor toolbar.
 *
 * The server renders `<template id="md-media-embed-picker">` on each admin
 * page. Clicking Embed opens that form in the shared admin modal, validates
 * the URL and aspect ratio with Valibot, and inserts a `media_embed` node.
 */

import type { Node } from "prosemirror-model";
import type { EditorView, NodeView } from "prosemirror-view";
import * as v from "valibot";
import { makeCounter } from "#shared/counter.ts";
import {
  MEDIA_EMBED_PICKER_ID,
  MEDIA_EMBED_PROVIDERS,
  MEDIA_EMBED_TITLE_COPY,
  type MediaEmbedProvider,
  mediaEmbedShortcode,
  validateMediaEmbed,
} from "#shared/media-embed.ts";
import {
  createPickerToolbarItem,
  insertBlockAtom,
  type PickerToolbarItem,
} from "#src/ui/client/admin/markdown-editor-toolbar.ts";
import { closeAdminModal, openAdminModal } from "#src/ui/client/admin/modal.ts";
import {
  cloneContent,
  createElement,
  onEnterKey,
  requiredChild,
  setValue,
} from "#src/ui/client/dom.ts";
import { templateById } from "./image-picker-template.ts";
import { markdownNodes } from "./markdown-editor-setup.ts";

const pickerCount = makeCounter(1);

interface EmbedFormParts {
  aspectField: HTMLElement;
  aspectInput: HTMLInputElement;
  error: HTMLElement;
  form: HTMLElement;
  heading: string;
  key: string;
  providerSelect: HTMLSelectElement;
  submitButton: HTMLButtonElement;
  urlInput: HTMLInputElement;
}

const cloneEmbedForm = (template: HTMLTemplateElement): EmbedFormParts => {
  const form = cloneContent(
    requiredChild<HTMLElement>(template.content, ".md-embed-form"),
  );
  return {
    aspectField: requiredChild<HTMLElement>(form, ".md-embed-aspect-field"),
    aspectInput: requiredChild<HTMLInputElement>(
      form,
      'input[name="aspectRatio"]',
    ),
    error: requiredChild<HTMLElement>(form, ".md-embed-note"),
    form,
    heading: requiredChild<HTMLElement>(
      template.content,
      `[data-copy="${MEDIA_EMBED_TITLE_COPY}"]`,
    ).textContent,
    key: `media-embed-picker:${pickerCount.next()}`,
    providerSelect: requiredChild<HTMLSelectElement>(
      form,
      'select[name="provider"]',
    ),
    submitButton: requiredChild<HTMLButtonElement>(form, ".md-embed-submit"),
    urlInput: requiredChild<HTMLInputElement>(form, 'input[name="url"]'),
  };
};

const ProviderSchema = v.picklist(MEDIA_EMBED_PROVIDERS);

const selectedProvider = (select: HTMLSelectElement): MediaEmbedProvider =>
  v.parse(ProviderSchema, select.value);

const syncAspectField = (parts: EmbedFormParts): void => {
  const isOther = selectedProvider(parts.providerSelect) === "other";
  parts.aspectField.hidden = !isOther;
  parts.aspectInput.required = isOther;
};

const showEmbedError = (parts: EmbedFormParts, message: string): void => {
  parts.error.setAttribute("role", "alert");
  parts.error.textContent = message;
  parts.error.hidden = false;
};

const clearEmbedError = (parts: EmbedFormParts): void => {
  parts.error.removeAttribute("role");
  parts.error.textContent = "";
  parts.error.hidden = true;
};

const submitEmbed = (parts: EmbedFormParts, editor: () => EditorView): void => {
  const result = validateMediaEmbed({
    aspectRatio: parts.aspectInput.value,
    provider: selectedProvider(parts.providerSelect),
    url: parts.urlInput.value,
  });
  if (!result.ok) {
    showEmbedError(parts, result.error);
    return;
  }
  clearEmbedError(parts);
  if (!editor().isDestroyed) {
    insertBlockAtom(editor(), markdownNodes.media_embed, {
      aspectRatio: result.aspectRatio,
      url: result.url,
    });
  }
  setValue(parts.urlInput, "");
  setValue(parts.aspectInput, "");
  closeAdminModal(parts.key);
};

const wireEmbedForm = (
  parts: EmbedFormParts,
  editor: () => EditorView,
  button: HTMLButtonElement,
): void => {
  parts.providerSelect.addEventListener("change", () => {
    syncAspectField(parts);
    clearEmbedError(parts);
  });

  parts.submitButton.addEventListener("click", () =>
    submitEmbed(parts, editor),
  );
  onEnterKey(parts.form, () => submitEmbed(parts, editor));

  button.addEventListener("click", () => {
    if (editor().isDestroyed) return;
    syncAspectField(parts);
    clearEmbedError(parts);
    openAdminModal(
      {
        collapsedTitle: parts.heading,
        key: parts.key,
        title: parts.heading,
      },
      parts.form,
    );
  });
};

const renderMediaEmbedCard = (dom: HTMLElement, node: Node): void => {
  const url = String(node.attrs.url);
  const aspectRatio = String(node.attrs.aspectRatio);
  dom.setAttribute("data-media-embed-url", url);
  dom.setAttribute("data-media-aspect-ratio", aspectRatio);
  const host = new URL(url).hostname;
  const label = createElement("strong", {
    textContent: `${host} (${aspectRatio})`,
  });
  const code = createElement("code", {
    textContent: mediaEmbedShortcode({ aspectRatio, url }),
  });
  dom.replaceChildren(label, code);
};

const mediaEmbedNodeView = (node: Node): NodeView => {
  const dom = createElement("div", {
    className: "md-media-embed",
    contentEditable: "false",
  });
  renderMediaEmbedCard(dom, node);
  return {
    dom,
    update: (next) => {
      renderMediaEmbedCard(dom, next);
      return true;
    },
  };
};

/** Build the toolbar's media embed control: button, modal form, and node view. */
export const createMediaEmbedToolbarItem = (): PickerToolbarItem =>
  createPickerToolbarItem({
    className: "md-toolbar-button md-toolbar-embed",
    label: "Insert media embed",
    nodeViews: { media_embed: mediaEmbedNodeView },
    template: templateById(MEDIA_EMBED_PICKER_ID),
    text: "Embed",
    wire: (template, editor, button) =>
      wireEmbedForm(cloneEmbedForm(template), editor, button),
  });
