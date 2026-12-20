import { t } from "#i18n";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { adminDestinationAllowed } from "#shared/admin-surface.ts";
import { formatCurrency, formatSignedCurrency } from "#shared/currency.ts";
import { sameAccount } from "#shared/ledger/account.ts";
import type { StatementLine } from "#shared/ledger/project.ts";
import type { AccountRef } from "#shared/ledger/types.ts";
import {
  accountStatementPath,
  ledgerEntryAddHref,
} from "#shared/ledger-links.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import {
  type AccountCell,
  humanDescription,
  ledgerEntryMemo,
  shownFigure,
  statementBalanceKey,
} from "#templates/admin/ledger/formatting.tsx";
import {
  accountCellFor,
  accountLabelText,
  amountCell,
  amountColumn,
  canAddLedgerEntry,
  LedgerColumnsTable,
  type LedgerNames,
  ledgerEditReturnUrl,
  timeColumn,
} from "#templates/admin/ledger.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";
import type { AdminSession } from "#types";

const counterparty = (line: StatementLine, account: AccountRef): AccountRef =>
  sameAccount(line.transfer.destination, account)
    ? line.transfer.source
    : line.transfer.destination;

/** One statement row's activity line: the human description, plus the
 * operator's own description when an owner-entered entry carries one (an
 * API-created adjustment). The loader decrypts the memo first. */
const statementActivity = (
  line: StatementLine,
  accountCell: AccountCell,
): JSX.Element => (
  <>
    {humanDescription(line.transfer, accountCell)}
    {ledgerEntryMemo(line.transfer)}
  </>
);

export type AccountLedgerData = {
  account: AccountRef;
  lines: StatementLine[];
  names: LedgerNames;
};

/** One account's running-balance statement. */
const AccountStatementTable = ({
  ledger: { account, lines, names },
  returnUrl,
  surface,
}: StatementProps): JSX.Element => {
  const accountCell = accountCellFor(names, surface);
  const editReturn = ledgerEditReturnUrl(surface, returnUrl);
  return LedgerColumnsTable({
    columns: [
      timeColumn((line: StatementLine) => line.transfer.occurredAt),
      {
        cell: (line) => statementActivity(line, accountCell),
        headerKey: "admin.ledger.col.activity",
      },
      {
        cell: (line) => accountCell(counterparty(line, account)),
        headerKey: "admin.ledger.col.counterparty",
      },
      amountColumn<StatementLine>("admin.ledger.col.delta", (line) =>
        amountCell(
          line.transfer,
          formatSignedCurrency(shownFigure(line.signed, account)),
          editReturn,
        ),
      ),
      amountColumn<StatementLine>("admin.ledger.col.balance", (line) =>
        formatCurrency(shownFigure(line.running, account)),
      ),
    ],
    rows: lines,
  });
};

const AccountStatementHeading = ({
  ledger: { account, lines, names },
}: {
  ledger: AccountLedgerData;
}): JSX.Element => {
  const balance = lines.at(-1)?.running ?? 0;
  return (
    <p class="ledger-balance">
      <strong>{accountLabelText(account, names)}</strong>{" "}
      {t(statementBalanceKey(account), {
        amount: formatSignedCurrency(shownFigure(balance, account), false),
      })}
    </p>
  );
};

type StatementProps = {
  embedded?: boolean;
  ledger: AccountLedgerData;
  returnUrl: string;
  surface: AdminSurfaceContext;
};

const AccountStatementActions = ({
  embedded,
  ledger: { account, names },
  returnUrl,
  surface,
}: StatementProps): JSX.Element | null => {
  const showAdd = canAddLedgerEntry(account, names, surface);
  const showFull =
    embedded && adminDestinationAllowed("ledgerAccount", surface);
  if (!showAdd && !showFull) return null;
  return (
    <p class="table-action-btns">
      {showAdd && (
        <ActionButton href={ledgerEntryAddHref(account, returnUrl)} icon="plus">
          {t("admin.ledger.add.link")}
        </ActionButton>
      )}
      {showFull && (
        <ActionButton href={accountStatementPath(account)}>
          {t("attendee_detail.view_full_ledger")}
        </ActionButton>
      )}
    </p>
  );
};

export const AccountStatementSection = (props: StatementProps): JSX.Element => (
  <PageBlock>
    <AccountStatementHeading ledger={props.ledger} />
    <AccountStatementActions {...props} />
    <AccountStatementTable {...props} />
  </PageBlock>
);

export const EmbeddedAccountStatementSection = (
  props: StatementProps,
): JSX.Element => (
  <PageBlock>
    <h2>{t("admin.ledger.statement_heading")}</h2>
    <AccountStatementSection {...props} embedded />
  </PageBlock>
);

export const adminAccountStatementPage = (
  account: AccountRef,
  lines: StatementLine[],
  names: LedgerNames,
  session: AdminSession,
): string =>
  renderAdminPageSpec({
    body: (
      <AccountStatementSection
        ledger={{ account, lines, names }}
        returnUrl={accountStatementPath(account)}
        surface={adminSurfaceContext(session.adminLevel)}
      />
    ),
    route: "ledger",
    session,
    title: t("admin.ledger.statement_heading"),
  });
