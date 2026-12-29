// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Admin page behaviors - bundled by build-static-assets.ts for strict CSP.
 *
 * Thin entry point: each behavior lives in its own module under ./admin/
 * and is wired up here. Modules are scoped to one concern and guard
 * themselves against missing DOM elements so they are safe to run on
 * every admin page. */

import { setupPanel } from "./admin/address-lookup.ts";
import { initAttendeeCheckins } from "./admin/attendee-checkins.ts";
import { initAttendeeDates } from "./admin/attendee-dates.ts";
import { initAttendeeTotal } from "./admin/attendee-total.ts";
import { initAvailabilityChecker } from "./admin/availability-checker.ts";
import { initBookingEmbeds } from "./admin/booking-embeds.ts";
import { initCharCounters } from "./admin/char-counter.ts";
import { initCheckoutPopup } from "./admin/checkout-popup.ts";
import { initChildCompat } from "./admin/child-compat.ts";
import { initChildRequired } from "./admin/child-required.ts";
import { initClosesAtAutofill } from "./admin/closes-at-autofill.ts";
import { initQuestionVisibility } from "./admin/custom-question-visibility.ts";
import { initDesktopWindowLinks } from "./admin/desktop-window-links.ts";
import { initDuplicatePreview } from "./admin/duplicate-preview.ts";
import { initDurationWarning } from "./admin/duration-warning.ts";
import { initEmailSender } from "./admin/email-sender.ts";
import { initFillDefaultTemplate } from "./admin/fill-default-template.ts";
import {
  initFormSubmitDisable,
  initNavigationLoading,
} from "./admin/form-submit-disable.ts";
import { initGuideVideoLinks } from "./admin/guide-video.ts";
import { initHoldPreview } from "./admin/hold-preview.ts";
import { initIframeScrollIntoView } from "./admin/iframe-scroll-into-view.ts";
import { initImageLibrary } from "./admin/image-library.ts";
import { initListingImages } from "./admin/listing-images.ts";
import { initLogisticsMapLoader } from "./admin/logistics-map-loader.ts";
import { initLogoutDataClear } from "./admin/logout-data-clear.ts";
import { initMarkdownEditorLoader } from "./admin/markdown-editor-loader.ts";
import { initMarkdownPreview } from "./admin/markdown-preview.ts";
import { initAdminModalShell } from "./admin/modal.ts";
import { initMultiBookingBuilder } from "./admin/multi-booking.ts";
import { initNavSelect } from "./admin/nav-select.ts";
import { initOrderGallery } from "./admin/order-gallery.ts";
import { initPairedControls } from "./admin/paired-controls.ts";
import { initPaymentResultNotifier } from "./admin/payment-result.ts";
import { initPaymentTestButtons } from "./admin/payment-test-buttons.ts";
import { initPrintTriggers } from "./admin/print-trigger.ts";
import { initQrRefresh } from "./admin/qr-refresh.ts";
import { initRenewalDefaults } from "./admin/renewal-defaults.ts";
import { initRunningTotal } from "./admin/running-total.ts";
import { initSchemaAtlas } from "./admin/schema-atlas.ts";
import { initSelectOnClick } from "./admin/select-on-click.ts";
import { initShareButtons } from "./admin/share-button.ts";
import { initSidebarScroll } from "./admin/sidebar-scroll.ts";
import { initSortable } from "./admin/sortable.ts";
import { initTicketQuantityRequired } from "./admin/ticket-quantity-required.ts";
import { forEachMatch } from "./dom.ts";

/* jscpd:ignore-start -- static admin client initializer list, not code */
const ADMIN_INITS: readonly (() => void)[] = [
  initSelectOnClick,
  initPrintTriggers,
  initDesktopWindowLinks,
  initShareButtons,
  initNavSelect,
  initSidebarScroll,
  initAvailabilityChecker,
  initAttendeeDates,
  initAttendeeTotal,
  initMultiBookingBuilder,
  initFillDefaultTemplate,
  initClosesAtAutofill,
  initIframeScrollIntoView,
  initBookingEmbeds,
  initCheckoutPopup,
  initPaymentResultNotifier,
  initPaymentTestButtons,
  initQrRefresh,
  initRunningTotal,
  initRenewalDefaults,
  initCharCounters,
  initAdminModalShell,
  initAttendeeCheckins,
  initGuideVideoLinks,
  initHoldPreview,
  initMarkdownPreview,
  // After the preview module so the injected editor's toggle can join the
  // preview's footer strip once its bundle loads.
  initMarkdownEditorLoader,
  initLogisticsMapLoader,
  initFormSubmitDisable,
  initNavigationLoading,
  initLogoutDataClear,
  initQuestionVisibility,
  initChildRequired,
  initChildCompat,
  initOrderGallery,
  initListingImages,
  initDuplicatePreview,
  initDurationWarning,
  initEmailSender,
  initPairedControls,
  initTicketQuantityRequired,
  () => forEachMatch<HTMLElement>("[data-address-lookup]", setupPanel),
  initSchemaAtlas,
  initImageLibrary,
  initSortable,
];
/* jscpd:ignore-end */

for (const init of ADMIN_INITS) init();
