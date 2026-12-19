// effects: pure
import type { settings } from "#db/settings.ts";
import { sort } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { isBuilderEnabled } from "#shared/config.ts";
import { Flash } from "#shared/forms/flash.tsx";
import type { FieldValues } from "#shared/forms/values.ts";
import type { ChosenImage } from "#shared/images/picker.ts";
import { listingImagesEnabled } from "#shared/listing-image-field.ts";
import { unmetRequirementOrNull } from "#shared/listing-template-access.ts";
import {
  inferTemplate,
  LISTING_TEMPLATES,
  type ListingTemplate,
  listingTemplateOrNull,
  type TemplateRequirement,
} from "#shared/listing-templates.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  GuideVideoLink,
  Icon,
  type PickerIconName,
  SubmitButton,
} from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import type { ChildProps } from "#templates/components/child-props.ts";
import { ProseIntro } from "#templates/components/prose-intro.tsx";
import type { AdminSession, Category, Group, ListingWithCount } from "#types";
import {
  advancedSectionHasValues,
  listingFormState,
} from "./form-sections.tsx";
import {
  defaultsToFieldValues,
  listingFormClassAttr,
  listingToFieldValues,
} from "./form-values.tsx";

const CreateListingFormBody = ({ children }: ChildProps): JSX.Element => (
  <>
    {children}
    <SubmitButton icon="plus">
      {t("listings_table.create_listing")}
    </SubmitButton>
  </>
);

const createListingFormPage = ({
  beforeForm,
  children,
  defaults,
  session,
  template,
  title,
}: {
  beforeForm?: Child;
  children: Child;
  defaults: typeof settings.listingDefaults;
  session: AdminSession;
  template: ReturnType<typeof inferTemplate>;
  title: string;
}): string =>
  renderAdminPageSpec({
    body: (
      <>
        {beforeForm}
        <AdminPostForm
          action="/admin/listing"
          {...listingFormClassAttr(template, defaults)}
          enctype="multipart/form-data"
          layout="sections"
        >
          {children}
        </AdminPostForm>
      </>
    ),
    route: "listingNew",
    session,
    title,
  });

const createListingPageFromForm = (
  form: ReturnType<typeof listingFormState>,
  session: AdminSession,
  template: ReturnType<typeof inferTemplate>,
  title: string,
  children: Child,
  beforeForm?: Child,
): string =>
  createListingFormPage({
    ...(beforeForm ? { beforeForm } : {}),
    children,
    defaults: form.defaults,
    session,
    template,
    title,
  });

/** One picker card. A disabled card renders as a non-link div — the feature
 *  it needs is off, so the operator learns it exists but cannot open it. */
type PickerCard = {
  description: string;
  disabled?: boolean;
  href: string;
  icon: PickerIconName;
  label: string;
};

const byPickerPlace = sort<ListingTemplate>(
  (a, b) => a.pickerOrder - b.pickerOrder,
);

/** What a disabled card says in place of its description. */
const REQUIREMENT_HINTS: Record<TemplateRequirement, string> = {
  logistics: "listings_table.template_requires_logistics",
  subscriptions: "listings_table.template_requires_subscriptions",
};

const pickerCard = (
  href: string,
  labelKey: string,
  descriptionKey: string,
  icon: PickerIconName,
  disabled = false,
): PickerCard => ({
  description: t(descriptionKey),
  disabled,
  href,
  icon,
  label: t(labelKey),
});

const listingTypeCard = (card: PickerCard): Child => {
  const classes = ["icon-card", card.disabled ? "icon-card--disabled" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <a
      aria-disabled={card.disabled || undefined}
      class={classes}
      href={card.disabled ? undefined : card.href}
    >
      <span class="icon-card-icon">
        <Icon name={card.icon} />
      </span>
      <span class="icon-card-body">
        <strong>{card.label}</strong>
        <span>{card.description}</span>
      </span>
    </a>
  );
};

/** A card for a template whose feature is off stays in the picker, disabled,
 *  so the operator learns it exists and what to turn on. */
const templateCard = (tmpl: ListingTemplate): PickerCard => {
  const unmet = unmetRequirementOrNull(tmpl);
  return pickerCard(
    `/admin/listing/new?template=${tmpl.id}`,
    tmpl.label,
    unmet === null ? tmpl.description : REQUIREMENT_HINTS[unmet],
    tmpl.icon,
    unmet !== null,
  );
};

export const adminListingPickerPage = (
  session: AdminSession,
  error?: string,
): string => {
  const cards: PickerCard[] = [
    ...byPickerPlace([...LISTING_TEMPLATES]).map(templateCard),
    pickerCard(
      "/admin/listing/new?template=custom",
      "listings_table.listing_type_picker_custom",
      "listings_table.listing_type_picker_custom_description",
      "sliders-horizontal",
    ),
  ];
  return renderAdminPageSpec({
    body: (
      <>
        <ProseIntro
          heading={t("listings_table.listing_type_picker_heading")}
          headingTag="h1"
          intro={
            <>
              {t("listings_table.listing_type_picker_subheading")}{" "}
              {t("listings_table.listing_type_picker_import_prefix")}{" "}
              <a href="/admin/catalog/import">
                {t("listings_table.listing_type_picker_import_link")}
              </a>
            </>
          }
        />
        <div class="icon-card-grid">
          {cards.map((card) => listingTypeCard(card))}
        </div>
      </>
    ),
    ...(error === undefined ? {} : { flash: { error } }),
    route: "listingNew",
    session,
    title: t("listings_table.add_listing"),
  });
};

/** The physical product and custom templates collect pictures while the
 * listing is still new. The chosen images travel with the create and attach
 * in the same write. */
const newPageImages = (
  templateId: string | null | undefined,
  images: readonly ChosenImage[] | undefined,
): readonly ChosenImage[] | undefined =>
  listingImagesEnabled(templateId) ? (images ?? []) : undefined;

const NewListingHeading = ({
  guideVideoUrl,
}: {
  guideVideoUrl?: string | undefined;
}): JSX.Element => (
  <div class="guide-video-heading">
    <h1>{t("listings_table.add_listing")}</h1>
    {guideVideoUrl !== undefined && (
      <GuideVideoLink
        href={guideVideoUrl}
        label={t("listings_table.watch_guide_video")}
        title={t("listings_table.create_listing_guide")}
      />
    )}
  </div>
);

export const adminListingNewPage = (
  groups: Group[],
  session: AdminSession,
  opts?: {
    categories?: readonly Category[];
    customiseOpen?: boolean;
    error?: string;
    guideVideoUrl?: string;
    images?: readonly ChosenImage[];
    templateId?: string | null;
    values?: FieldValues;
    selectedCategoryIds?: readonly number[];
    selectedGroupIds?: number[];
  },
): string => {
  const {
    categories = [],
    error,
    guideVideoUrl,
    templateId,
    customiseOpen = false,
    images: submittedImages,
    values: submitted,
    selectedCategoryIds = [],
    selectedGroupIds = [],
  } = opts ?? {};
  const template = listingTemplateOrNull(templateId);
  const seeds = template?.seed ?? {};
  const form = listingFormState(
    session,
    groups,
    selectedGroupIds,
    template,
    {},
    categories,
    selectedCategoryIds,
  );
  // The switch starts on whenever the operator has a default, so every new
  // listing follows the defaults from its first save. On a template card,
  // unticking shows the template's own seed values.
  const useDefaultsChecked = submitted
    ? submitted.useDefaults === "1"
    : form.showUseDefaults;
  const newValues = submitted
    ? submitted
    : template
      ? seeds
      : { ...seeds, ...defaultsToFieldValues(form.defaults) };
  const images = newPageImages(templateId, submittedImages);
  return createListingPageFromForm(
    form,
    session,
    template,
    t("listings_table.add_listing"),
    <>
      <NewListingHeading guideVideoUrl={guideVideoUrl} />
      <Flash error={error} />
      {templateId && (
        <input name="templateId" type="hidden" value={templateId} />
      )}
      {!!submitted?.duplicatedFrom && (
        <input
          name="duplicatedFrom"
          type="hidden"
          value={String(submitted.duplicatedFrom)}
        />
      )}
      <CreateListingFormBody>
        {form.formSections({
          advancedOpen: !!error,
          customiseOpen,
          durationWarning: "",
          ...(images === undefined ? {} : { images }),
          useDefaultsChecked,
          values: newValues,
        })}
      </CreateListingFormBody>
    </>,
  );
};

export const adminDuplicateListingPage = (
  listing: ListingWithCount,
  groups: Group[],
  session: AdminSession,
  selectedGroupIds: number[] = [],
  selectedCategoryIds: readonly number[] = [],
  categories: readonly Category[] = [],
): string => {
  const values = { ...listingToFieldValues(listing), name: "" };
  const builderEnabled = isBuilderEnabled();
  const template = inferTemplate(listing);
  const form = listingFormState(
    session,
    groups,
    selectedGroupIds,
    template,
    { nameAutofocus: true },
    categories,
    selectedCategoryIds,
  );
  return createListingPageFromForm(
    form,
    session,
    template,
    t("listings_table.duplicate_listing_title", {
      name: listing.name,
    }),
    <>
      <input name="duplicatedFrom" type="hidden" value={String(listing.id)} />
      <CreateListingFormBody>
        {form.formSections({
          advancedOpen: advancedSectionHasValues(listing, builderEnabled),
          customiseOpen: false,
          dayPricesListing: listing,
          durationWarning: "",
          useDefaultsChecked: listing.useDefaults,
          values,
        })}
      </CreateListingFormBody>
    </>,
    <div class="prose">
      <h2>{t("listings_table.duplicate_listing")}</h2>
      <p>
        {t("listings_table.creating_new_listing_based_on", {
          name: listing.name,
        })}
      </p>
    </div>,
  );
};
