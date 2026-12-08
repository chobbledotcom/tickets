// effects: pure
import { t } from "#i18n";

export const CHOBBLE_TICKETS_COPY = { product: "Chobble Tickets" };

export const promotionLink = () => ({
  href: "https://tickets.chobble.com",
  label: t("common.powered_by_chobble_tickets", CHOBBLE_TICKETS_COPY),
});
