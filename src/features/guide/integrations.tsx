/**
 * Admin guide — Integrations sections.
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import {
  API_AVAILABILITY_EXAMPLE_JSON,
  API_BOOK_FREE_EXAMPLE_JSON,
  API_BOOK_PAID_EXAMPLE_JSON,
  API_BOOK_REQUEST_JSON,
  API_LIST_EXAMPLE_JSON,
  API_SINGLE_EXAMPLE_JSON,
} from "#shared/admin-api-example/public-listing.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { CodeBlock, ExampleCode } from "#templates/components/code-block.tsx";
import { sectionHeading } from "./anchors.ts";
import {
  custom,
  faqSection,
  faqWith,
  type GuideSection,
  PricedJsonExample,
} from "./components.tsx";

const apiExample = (code: string, noteKey: string): JSX.Element => (
  <>
    <CodeBlock code={code} />
    <p>
      <Raw html={t(noteKey)} />
    </p>
  </>
);

export const integrationsSections = (): GuideSection[] => {
  const domain = escapeHtml(getEffectiveDomain());
  return [
    {
      entries: ["listing_feeds", faqWith("connect_to_mobilizon", { domain })],
      titleKey: "feeds_and_mobilizon",
    },
    faqSection("sms", [
      "what_is_sms_gateway",
      "sms_data_privacy",
      "sms_setup",
      "sms_replies",
    ]),
    {
      entries: [
        "what_is_public_api",
        faqWith("available_endpoints", { domain }),
        custom(
          "list_listings_api",
          <PricedJsonExample
            json={`GET /api/listings\n\nResponse:\n${API_LIST_EXAMPLE_JSON}`}
          >
            <Raw html={t("guide.api.list_note")} />
          </PricedJsonExample>,
        ),
        custom(
          "get_single_listing_api",
          apiExample(
            `GET /api/listings/summer-workshop\n\nResponse:\n${API_SINGLE_EXAMPLE_JSON}`,
            "guide.api.single_note",
          ),
        ),
        custom(
          "check_availability_api",
          apiExample(
            `GET /api/listings/summer-workshop/availability?quantity=2\n\nResponse:\n${API_AVAILABILITY_EXAMPLE_JSON}`,
            "guide.api.availability_note",
          ),
        ),
        custom(
          "create_booking_api",
          <>
            {apiExample(
              `POST /api/listings/summer-workshop/book\nContent-Type: application/json\n\n${API_BOOK_REQUEST_JSON}`,
              "guide.api.booking_fields",
            )}
            <ExampleCode
              code={API_BOOK_FREE_EXAMPLE_JSON}
              label={t("guide.api.booking_free_label")}
            />
            <ExampleCode
              code={API_BOOK_PAID_EXAMPLE_JSON}
              label={t("guide.api.booking_paid_label")}
            />
            <p>
              <Raw html={t("guide.api.booking_errors")} />
            </p>
          </>,
        ),
        "api_data_exposure",
        "where_can_i_find_the_full_api",
      ],
      ...sectionHeading("api"),
    },
    {
      entries: [
        "what_is_the_admin_api",
        "how_do_i_create_an_api_key",
        "how_do_i_authenticate",
        "what_admin_endpoints_are_available",
        "how_do_i_read_groups_and_members",
        "how_do_i_revoke_an_api_key",
        "what_happens_to_api_keys_if_their",
      ],
      ...sectionHeading("admin-api"),
    },
  ];
};
