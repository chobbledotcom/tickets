import { isRowAccountType } from "#accounting/accounts.ts";
import {
  ENTRY_REVISION_FIELD,
  type EntryChange,
  entryRevision,
  getTransferById,
  isManualLedgerTransfer,
  MANUAL_ATTENDEE_CHARGE,
  type ManualLedgerEntryType,
  manualLedgerEntryChange,
  manualLedgerEntryOptionsFor,
  postManualLedgerEntry,
} from "#accounting/manual-entries.ts";
import { logActivity, logClaimedActivity } from "#db/activity-log.ts";
import { knownPart, readPage } from "#db/fill-together.ts";
import { settingsRead } from "#db/settings/read.ts";
import {
  hasLedgerName,
  ledgerNamesPart,
} from "#features/admin/ledger/names.ts";
import {
  pageHtml,
  pageTypeRefHtml,
} from "#features/admin/ledger/route-helpers.ts";
import { accountFromRoute } from "#features/admin/ledger/statements.ts";
import {
  addTaxedCharge,
  saveTaxedCharge,
  TAX_ORDER_FIELD,
  TAX_REVISION_FIELD,
  taxedChargeRefusalMessage,
} from "#features/admin/ledger/taxed-charges.ts";
import { applyFlash } from "#features/csrf.ts";
import type { IdParam } from "#features/entity.ts";
import {
  errorRedirect,
  notFoundResponse,
  redirect,
} from "#features/response.ts";
import { formGuardAt } from "#features/route-gates.ts";
import type { TypedRouteHandler } from "#features/router.ts";
import { t } from "#i18n";
import { formatCurrency, toMajorUnits } from "#shared/currency.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { AccountRef, Transfer } from "#shared/ledger/types.ts";
import {
  ledgerEntryAddHref,
  ledgerEntryEditHref,
} from "#shared/ledger-links.ts";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import {
  type TaxedCharge,
  type TaxedOrder,
  taxedChargeOrNull,
  taxedChargePart,
  taxedOrdersPart,
} from "#shared/tax/charges.ts";
import { utcToLocalInput } from "#shared/timezone.ts";
import { localDestinationOr } from "#shared/url-safety.ts";
import { verifyIdentifier } from "#shared/validation/confirmation.ts";
import {
  defineLedgerEntryAddForm,
  type LedgerEntryAddOption,
  ledgerEntryForm,
} from "#templates/admin/ledger/entry-form.ts";
import {
  adminLedgerEntryEditPage,
  adminLedgerEntryNewPage,
} from "#templates/admin/ledger/entry-pages.tsx";
import type { LedgerNames } from "#templates/admin/ledger.tsx";

const returnUrlFromRequest = (request: Request, fallback: string): string =>
  localDestinationOr(
    new URL(request.url).searchParams.get("return_url"),
    fallback,
  );

const returnUrlFromForm = (form: FormParams, fallback: string): string =>
  localDestinationOr(form.getString("returnUrl"), fallback);

/** The amount an entry's page shows and confirms. A taxed charge shows the
 * amount that its booking's tax counts. That can differ from its ledger leg. */
const shownAmount = (transfer: Transfer, charge: TaxedCharge | null): number =>
  charge === null ? transfer.amount : charge.gross;

const blankEntryValues = (options: LedgerEntryAddOption[]) => ({
  amount: "",
  entryType: requireValue(
    options[0],
    "Manual ledger entry options are non-empty",
  ).type,
  occurredAt: utcToLocalInput(nowIso(), settingsRead.timezone),
});

const addOptions = (account: AccountRef): LedgerEntryAddOption[] =>
  manualLedgerEntryOptionsFor(account).map((option) => ({
    ...option,
    hint: t(option.hintKey),
    label: t(option.labelKey),
  }));

const loadAddableAccount = async (
  type: string,
  ref: string,
): Promise<{
  account: AccountRef;
  names: LedgerNames;
  options: LedgerEntryAddOption[];
  taxOrders: TaxedOrder[];
} | null> => {
  const account = accountFromRoute(type, ref);
  if (!account || !isRowAccountType(account.type)) return null;
  const options = addOptions(account);
  if (options.length === 0) return null;
  const { names, taxOrders } = await readPage({
    names: ledgerNamesPart({ account }),
    taxOrders:
      account.type === "attendee"
        ? taxedOrdersPart(Number(account.id))
        : knownPart([]),
  });
  if (!hasLedgerName(account.type, account.id, names)) return null;
  return { account, names, options, taxOrders };
};

const accountStatementPath = (account: AccountRef): string =>
  `/admin/ledger/${account.type}/${account.id}`;

const getEditableTransferById = async (
  id: number,
): Promise<Transfer | null> => {
  const transfer = await getTransferById(id);
  return transfer && isManualLedgerTransfer(transfer) ? transfer : null;
};

type PostedTransfer = {
  transfer: Transfer;
  returnUrl: string;
  redirectUrl: string;
};

const editPostedTransfer = async (
  id: number,
  form: FormParams,
): Promise<PostedTransfer | null> => {
  const transfer = await getEditableTransferById(id);
  if (!transfer) return null;
  const returnUrl = returnUrlFromForm(form, "/admin/ledger");
  return {
    redirectUrl: ledgerEntryEditHref(id, returnUrl),
    returnUrl,
    transfer,
  };
};

type PostedTransferHandler = ResponseHandler<
  [posted: PostedTransfer, form: FormParams, charge: TaxedCharge | null]
>;

/** Load the record an entry GET page is about, then render the page with the
 * request's flash error and return URL. A missing record renders nothing
 * (null), which the owner page wrappers turn into a 404. Shared by the add
 * and edit pages so the load-flash-render shape stays one mechanism. */
const loadedEntryPage = async <Loaded>(
  request: Request,
  load: Promise<Loaded | null>,
  fallbackReturnUrl: (loaded: Loaded) => string,
  render: (
    loaded: Loaded,
    error: string | undefined,
    returnUrl: string,
  ) => string | Promise<string>,
): Promise<string | null> => {
  const loaded = await load;
  if (!loaded) return null;
  const flash = applyFlash(request);
  return render(
    loaded,
    flash.error,
    returnUrlFromRequest(request, fallbackReturnUrl(loaded)),
  );
};

const postedTransferRoute =
  (pattern: string, handler: PostedTransferHandler) =>
  (request: Request, params: IdParam): Promise<Response> =>
    formGuardAt(pattern)(request, async (_session, form) => {
      const posted = await editPostedTransfer(params.id, form);
      if (!posted) return notFoundResponse();
      const { transfer, redirectUrl } = posted;
      if (form.getString(ENTRY_REVISION_FIELD) !== entryRevision(transfer)) {
        return errorRedirect(redirectUrl, t("admin.ledger.edit.changed"));
      }
      const charge = await taxedChargeOrNull(transfer);
      if (
        charge !== null &&
        form.getOptionalInt(TAX_REVISION_FIELD) !== charge.record.state.revision
      ) {
        return errorRedirect(
          redirectUrl,
          t("admin.ledger.taxed_charge.changed"),
        );
      }
      return handler(posted, form, charge);
    });

export const handleLedgerEntryAddGet: TypedRouteHandler<"GET /admin/ledger/:type/:ref/add"> =
  pageTypeRefHtml("/admin/ledger/:type/:ref/add")(
    (request, session, { type, ref }) =>
      loadedEntryPage(
        request,
        loadAddableAccount(type, ref),
        (loaded) => accountStatementPath(loaded.account),
        (loaded, error, returnUrl) =>
          adminLedgerEntryNewPage({
            ...loaded,
            error,
            returnUrl,
            session,
            values: blankEntryValues(loaded.options),
          }),
      ),
  );

type AddableAccount = NonNullable<
  Awaited<ReturnType<typeof loadAddableAccount>>
>;

/** Post a new entry. A chosen tax order makes it a taxed charge. The answer
 * is null when it saved, or the message that says why it did not. */
const addEntry = async (
  loaded: AddableAccount,
  form: FormParams,
  values: {
    amount: number;
    entryType: ManualLedgerEntryType;
    occurredAt: string;
  },
  postedBy: string,
): Promise<string | null> => {
  const { amount, entryType, occurredAt } = values;
  if (form.getString(TAX_ORDER_FIELD) === "") {
    await postManualLedgerEntry({
      account: loaded.account,
      amount,
      occurredAt,
      postedBy,
      type: entryType,
    });
    return null;
  }
  if (entryType !== MANUAL_ATTENDEE_CHARGE) {
    return t("admin.ledger.add.tax_only_charge");
  }
  const refusal = await addTaxedCharge(
    loaded.taxOrders,
    form,
    amount,
    occurredAt,
    postedBy,
  );
  return refusal === null ? null : t("admin.ledger.taxed_charge.changed");
};

export const handleLedgerEntryAddPost: TypedRouteHandler<
  "POST /admin/ledger/:type/:ref/add"
> = (request, { type, ref }) =>
  formGuardAt("/admin/ledger/:type/:ref/add")(
    request,
    async (session, form) => {
      const loaded = await loadAddableAccount(type, ref);
      if (!loaded) return notFoundResponse();
      const returnUrl = returnUrlFromForm(
        form,
        accountStatementPath(loaded.account),
      );
      const redirectUrl = ledgerEntryAddHref(loaded.account, returnUrl);
      const parsed = defineLedgerEntryAddForm(loaded.options).validate(form);
      if (!parsed.valid) return errorRedirect(redirectUrl, parsed.error);
      const refusal = await addEntry(
        loaded,
        form,
        parsed.values,
        String(session.userId),
      );
      if (refusal !== null) return errorRedirect(redirectUrl, refusal);
      await logActivity("Manual ledger entry added");
      return redirect(returnUrl, t("admin.ledger.flash.added"), true);
    },
  );

export const handleLedgerEntryEditGet: TypedRouteHandler<
  "GET /admin/ledger/entries/:id/edit"
> = (request, { id }) =>
  pageHtml("/admin/ledger/entries/:id/edit", request, (session) =>
    loadedEntryPage(
      request,
      getEditableTransferById(id),
      () => "/admin/ledger",
      async (transfer, error, returnUrl) => {
        const { charge, names } = await readPage({
          charge: taxedChargePart(transfer),
          names: ledgerNamesPart({ transfers: [transfer] }),
        });
        const amount = shownAmount(transfer, charge);
        return adminLedgerEntryEditPage({
          amount,
          error,
          names,
          returnUrl,
          session,
          taxRevision: charge === null ? null : charge.record.state.revision,
          transfer,
          values: {
            amount: toMajorUnits(amount),
            occurredAt: utcToLocalInput(
              transfer.occurredAt,
              settingsRead.timezone,
            ),
          },
        });
      },
    ),
  );

const CHANGE_FLASH_KEYS = {
  deleted: "admin.ledger.flash.deleted",
  updated: "admin.ledger.flash.updated",
} as const;

const changeEntry = async (
  { transfer, redirectUrl, returnUrl }: PostedTransfer,
  charge: TaxedCharge | null,
  change: EntryChange,
): Promise<Response> => {
  const message = `Ledger entry #${transfer.id} ${change.verb}`;
  if (charge === null) {
    const statement = manualLedgerEntryChange(transfer, change);
    if (!(await logClaimedActivity(statement, { message }))) {
      // The entry can be gone, so do not link back to its edit page.
      return errorRedirect(returnUrl, t("admin.ledger.edit.changed"));
    }
  } else {
    const refusal = await saveTaxedCharge(charge, change, transfer, message);
    if (refusal !== null) {
      return errorRedirect(redirectUrl, taxedChargeRefusalMessage(refusal));
    }
  }
  return redirect(returnUrl, t(CHANGE_FLASH_KEYS[change.verb]), true);
};

const updatePostedTransfer: PostedTransferHandler = async (
  posted,
  form,
  charge,
) => {
  const parsed = ledgerEntryForm.validate(form);
  if (!parsed.valid) return errorRedirect(posted.redirectUrl, parsed.error);
  return changeEntry(posted, charge, {
    verb: "updated",
    ...parsed.values,
  });
};

/** A taxed charge is set to zero, so its place in the booking's tax stays.
 * Any other entry is removed. */
const deletePostedTransfer: PostedTransferHandler = async (
  posted,
  form,
  charge,
) => {
  if (
    !verifyIdentifier(
      formatCurrency(shownAmount(posted.transfer, charge)),
      form.getString("confirmIdentifier"),
    )
  ) {
    return errorRedirect(
      posted.redirectUrl,
      t("admin.ledger.delete.amount_mismatch"),
    );
  }
  return changeEntry(posted, charge, { verb: "deleted" });
};

export const handleLedgerEntryEditPost: TypedRouteHandler<"POST /admin/ledger/entries/:id/edit"> =
  postedTransferRoute("/admin/ledger/entries/:id/edit", updatePostedTransfer);

export const handleLedgerEntryDeletePost: TypedRouteHandler<"POST /admin/ledger/entries/:id/delete"> =
  postedTransferRoute("/admin/ledger/entries/:id/delete", deletePostedTransfer);
