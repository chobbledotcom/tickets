// effects: pure
/**
 * Admin guide — Tickets sections.
 */

import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { Raw } from "#jsx/jsx-runtime.ts";
import { sectionHeading } from "#templates/admin/guide/anchors.ts";
import {
  custom,
  type GuideHostConfig,
  type GuideSection,
} from "#templates/admin/guide/components.tsx";

type WalletKind = "apple" | "google";

/** Shared setup answer for Apple Wallet and Google Wallet, reading all copy
 * from `guide.wallet_setup.*`. */
const WalletSetup = ({
  configuredValue,
  kind,
}: {
  configuredValue?: string | null | undefined;
  kind: WalletKind;
}): JSX.Element => {
  const account = t(`guide.wallet_setup.${kind}_account`);
  const configuredLabel = t(`guide.wallet_setup.${kind}_configured_label`);
  const count = t(`guide.wallet_setup.${kind}_count`);
  const wallet = t(`guide.wallet_setup.${kind}_wallet`);
  return (
    <>
      {configuredValue && (
        <Raw
          html={t("guide.wallet_setup.host_configured", {
            configuredLabel,
            configuredValue: escapeHtml(configuredValue),
            wallet,
          })}
        />
      )}
      <p>{t(`guide.wallet_setup.${kind}_note`)}</p>
      <Raw
        html={t("guide.wallet_setup.steps_intro", { account, count, wallet })}
      />
      <ol>
        <Raw html={t(`guide.wallet_setup.${kind}_items`)} />
      </ol>
      <Raw html={t("guide.wallet_setup.required_note", { count, wallet })} />
    </>
  );
};

export const ticketsSections = (
  hostConfig?: GuideHostConfig,
): GuideSection[] => [
  {
    entries: [
      "how_checkin_works",
      "qr_code_purpose",
      "use_qr_scanner",
      "scanner_no_checkout",
      "qr_different_listing",
      "scanner_status_messages",
      "scanner_offline_mode",
      "what_if_someone_doesn_t_have_their",
      "how_do_i_filter_attendees_by_check",
    ],
    ...sectionHeading("checkin"),
  },
  /* jscpd:ignore-start -- static admin guide section data, not code */
  {
    entries: [
      "what_is_apple_wallet",
      custom(
        "setup_apple_wallet",
        <WalletSetup
          configuredValue={hostConfig?.hostAppleWalletPassTypeId}
          kind="apple"
        />,
      ),
      "wallet_passes_update",
    ],
    ...sectionHeading("apple-wallet"),
  },
  {
    entries: [
      "what_is_google_wallet_integration",
      custom(
        "setup_google_wallet",
        <WalletSetup
          configuredValue={hostConfig?.hostGoogleWalletIssuerId}
          kind="google"
        />,
      ),
      "do_google_wallet_passes_update_automatically",
    ],
    ...sectionHeading("google-wallet"),
  },
  /* jscpd:ignore-end */
];
