import { isRowAccountType } from "#accounting/accounts.ts";
import {
  deleteManualLedgerEntry,
  getTransferById,
  isManualLedgerTransfer,
  MANUAL_ATTENDEE_CHARGE,
  type ManualLedgerEntryType,
  manualLedgerEntryOptionsFor,
  manualLedgerEntryUpdate,
  postManualLedgerEntry,
  updateManualLedgerEntry,
} from "#accounting/manual-entries.ts";
import { logActivity } from "#db/activity-log.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { SqlStatement } from "#db/sql.ts";
import { t } from "#i18n";
import {
  hasLedgerName,
  loadLedgerNames,
  loadLedgerNamesForAccounts,
} from "#routes/admin/ledger/names.ts";
import {
  pageHtml,
  pageTypeRefHtml,
} from "#routes/admin/ledger/route-helpers.ts";
import { accountFromRoute } from "#routes/admin/ledger/statements.ts";
import {
  addTaxedCharge,
  nothingRefused,
  saveTaxedCharge,
  TAX_ORDER_FIELD,
  taxedChargeRefusalMessage,
} from "#routes/admin/ledger/taxed-charges.ts";
import { applyFlash } from "#routes/csrf.ts";
import type { IdParam } from "#routes/entity.ts";
import { errorRedirect, notFoundResponse, redirect } from "#routes/response.ts";
import { formGuardAt } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { formatCurrency, toMajorUnits } from "#shared/currency.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  clearSavedFormData,
  savedFormValueOrNull,
} from "#shared/forms/saved-data.ts";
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
  type TaxedChargeRefusal,
  type TaxedOrder,
  taxedChargeOrNull,
  taxedOrders,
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

const entryValues = (
  transfer?: Transfer,
  charge: TaxedCharge | null = null,
) => ({
  amount:
    savedFormValueOrNull("amount") ??
    (transfer ? toMajorUnits(shownAmount(transfer, charge)) : ""),
  occurredAt:
    savedFormValueOrNull("occurredAt") ??
    utcToLocalInput(transfer?.occurredAt ?? nowIso(), settingsRead.timezone),
});

const newEntryValues = (options: LedgerEntryAddOption[]) => ({
  ...entryValues(),
  entryType:
    savedFormValueOrNull("entryType") ??
    requireValue(options[0], "Manual ledger entry options are non-empty").type,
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
  const names = await loadLedgerNamesForAccounts([account]);
  if (!hasLedgerName(account.type, account.id, names)) return null;
  // Only an attendee's booking orders hold stored tax that a charge can join.
  const taxOrders =
    account.type === "attendee" ? await taxedOrders(Number(account.id)) : [];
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
  [posted: PostedTransfer, form: FormParams]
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
      return posted ? handler(posted, form) : notFoundResponse();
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
            values: newEntryValues(loaded.options),
          }),
      ),
  );

type AddableAccount = NonNullable<
  Awaited<ReturnType<typeof loadAddableAccount>>
>;

/** Show the current amount with the current revision, never an old draft. */
const taxConflict = (url: string, refusal: TaxedChargeRefusal): Response => {
  clearSavedFormData();
  return redirect(url, taxedChargeRefusalMessage(refusal), false, {
    status: 409,
  });
};

/** A tax order makes the new entry a taxed charge. */
const addEntry = async (
  loaded: AddableAccount,
  form: FormParams,
  values: {
    amount: number;
    entryType: ManualLedgerEntryType;
    occurredAt: string;
  },
  postedBy: string,
  redirectUrl: string,
): Promise<Response | null> => {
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
    return errorRedirect(redirectUrl, t("admin.ledger.add.tax_only_charge"));
  }
  const refusal = await addTaxedCharge(
    loaded.taxOrders,
    form,
    amount,
    occurredAt,
    postedBy,
  );
  return refusal === null ? null : taxConflict(redirectUrl, refusal);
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
        redirectUrl,
      );
      if (refusal !== null) return refusal;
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
        const charge = await taxedChargeOrNull(transfer);
        return adminLedgerEntryEditPage({
          amount: shownAmount(transfer, charge),
          error,
          names: await loadLedgerNames([transfer]),
          returnUrl,
          session,
          taxRevision: charge === null ? null : charge.record.state.revision,
          transfer,
          values: entryValues(transfer, charge),
        });
      },
    ),
  );

/** One change to an entry: how an ordinary entry changes, and the amount and
 * extra writes that a taxed charge saves instead. */
type EntryChange = {
  plain: () => Promise<void>;
  taxedGross: number;
  taxedExtra: SqlStatement[];
};

const CHANGE_FLASH_KEYS = {
  deleted: "admin.ledger.flash.deleted",
  updated: "admin.ledger.flash.updated",
} as const;

/** Log the change only after the tax check and the write succeed. */
const changeEntry = async (
  posted: PostedTransfer,
  charge: TaxedCharge | null,
  form: FormParams,
  change: EntryChange,
  verb: keyof typeof CHANGE_FLASH_KEYS,
): Promise<Response> => {
  const refusal =
    charge === null
      ? await nothingRefused(change.plain())
      : await saveTaxedCharge(
          charge,
          change.taxedGross,
          form,
          change.taxedExtra,
        );
  if (refusal !== null) return taxConflict(posted.redirectUrl, refusal);
  await logActivity(`Ledger entry #${posted.transfer.id} ${verb}`);
  return redirect(posted.returnUrl, t(CHANGE_FLASH_KEYS[verb]), true);
};

const updatePostedTransfer: PostedTransferHandler = async (posted, form) => {
  const parsed = ledgerEntryForm.validate(form);
  if (!parsed.valid) return errorRedirect(posted.redirectUrl, parsed.error);
  const { amount, occurredAt } = parsed.values;
  return changeEntry(
    posted,
    await taxedChargeOrNull(posted.transfer),
    form,
    {
      plain: () => updateManualLedgerEntry(posted.transfer, amount, occurredAt),
      // The leg keeps its amount. A tax revision carries the difference.
      taxedExtra: [
        manualLedgerEntryUpdate(
          posted.transfer,
          posted.transfer.amount,
          occurredAt,
        ),
      ],
      taxedGross: amount,
    },
    "updated",
  );
};

/** A taxed charge is set to zero, so its place in the booking's tax stays.
 * Any other entry is removed. */
const deletePostedTransfer: PostedTransferHandler = async (posted, form) => {
  const charge = await taxedChargeOrNull(posted.transfer);
  if (
    !verifyIdentifier(
      formatCurrency(shownAmount(posted.transfer, charge)),
      form.getString("confirmIdentifier"),
    )
  ) {
    clearSavedFormData();
    return errorRedirect(
      posted.redirectUrl,
      t("admin.ledger.delete.amount_mismatch"),
    );
  }
  return changeEntry(
    posted,
    charge,
    form,
    {
      plain: () => deleteManualLedgerEntry(posted.transfer),
      taxedExtra: [],
      taxedGross: 0,
    },
    "deleted",
  );
};

export const handleLedgerEntryEditPost: TypedRouteHandler<"POST /admin/ledger/entries/:id/edit"> =
  postedTransferRoute("/admin/ledger/entries/:id/edit", updatePostedTransfer);

export const handleLedgerEntryDeletePost: TypedRouteHandler<"POST /admin/ledger/entries/:id/delete"> =
  postedTransferRoute("/admin/ledger/entries/:id/delete", deletePostedTransfer);
