// effects: pure
/**
 * Inert `<template>` for the markdown editor's media embed modal form.
 * The admin shell renders it once on each admin page. The editor clones it
 * into the shared admin modal when the operator clicks Embed.
 */

import { t } from "#i18n";
import {
  MEDIA_EMBED_PICKER_ID,
  MEDIA_EMBED_PROVIDERS,
  MEDIA_EMBED_TITLE_COPY,
} from "#shared/media-embed.ts";

import { PickerTemplate } from "#templates/admin/image-picker.tsx";

export const MediaEmbedPickerTemplate = (): JSX.Element => (
  <PickerTemplate
    bodyClass="md-embed-form"
    heading={t("modal.embed.heading")}
    id={MEDIA_EMBED_PICKER_ID}
    titleCopy={MEDIA_EMBED_TITLE_COPY}
  >
    <label>
      {t("modal.embed.provider")}
      <select name="provider">
        {MEDIA_EMBED_PROVIDERS.map((provider, index) => (
          <option selected={index === 0} value={provider}>
            {t(`modal.embed.provider.${provider}`)}
          </option>
        ))}
      </select>
    </label>
    <label class="md-embed-aspect-field" hidden>
      {t("modal.embed.aspect_ratio")}
      <input
        name="aspectRatio"
        placeholder={t("modal.embed.aspect_ratio_placeholder")}
        type="text"
      />
    </label>
    <label>
      {t("modal.embed.url")}
      <input
        name="url"
        placeholder={t("modal.embed.url_placeholder")}
        required
        type="url"
      />
    </label>
    <p class="md-embed-note" hidden></p>
    <button class="md-embed-submit" type="button">
      {t("modal.embed.submit")}
    </button>
  </PickerTemplate>
);
