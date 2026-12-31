import { t } from "#i18n";
import {
  formatCurrency,
  formatSignedCurrency,
} from "#shared/currency/index.ts";
import { sameAccount } from "#shared/ledger/account.ts";
import { ledgerEntryAddHref } from "#shared/ledger/links.ts";
import type { StatementLine } from "#shared/ledger/project.ts";
import type { AccountRef } from "#shared/ledger/types.ts";
import { ActionButton } from "#templates/components/actions.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";
import type { SurfaceViewer } from "#templates/components/surface-link.tsx";
import type { AdminSession } from "#types";
import {
  type AccountCell,
  humanDescription,
  ledgerEntryMemo,
  shownFigure,
  statementBalanceKey,
} from "./formatting.tsx";
import {
  accountCellFor,
  accountLabelText,
  amountCell,
  amountColumn,
  canAddLedgerEntry,
  LedgerColumnsTable,
  type LedgerNames,
  ledgerEditReturnUrl,
  ledgerPage,
  timeColumn,
} from "./templates.tsx";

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
}: {
  ledger: AccountLedgerData;
  returnUrl: string;
  surface: SurfaceViewer;
}): JSX.Element => {
  const accountCell = accountCellFor(names, surface);
  const editReturnUrl = ledgerEditReturnUrl(surface, returnUrl);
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
          editReturnUrl,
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

const AccountStatementActions = ({
  account,
  names,
  fullLedgerHref,
  returnUrl,
  surface,
}: {
  account: AccountRef;
  names: LedgerNames;
  fullLedgerHref?: string | undefined;
  returnUrl: string;
  surface: SurfaceViewer;
}): JSX.Element | null => {
  const showAdd = canAddLedgerEntry(account, names, surface);
  if (!showAdd && !fullLedgerHref) return null;
  return (
    <p class="table-action-btns">
      {showAdd && (
        <ActionButton href={ledgerEntryAddHref(account, returnUrl)} icon="plus">
          {t("admin.ledger.add.link")}
        </ActionButton>
      )}
      {fullLedgerHref && (
        <ActionButton href={fullLedgerHref}>
          {t("attendee_detail.view_full_ledger")}
        </ActionButton>
      )}
    </p>
  );
};

/** Where a statement links back to: the page it returns to, and an optional
 * "see the full ledger" link. */
type StatementLinks = {
  returnUrl: string;
  fullLedgerHref?: string | undefined;
  surface: SurfaceViewer;
};

export const AccountStatementSection = ({
  ledger,
  returnUrl,
  fullLedgerHref,
  surface,
}: {
  ledger: AccountLedgerData;
} & StatementLinks): JSX.Element => (
  <PageBlock>
    <AccountStatementHeading ledger={ledger} />
    <AccountStatementActions
      account={ledger.account}
      fullLedgerHref={fullLedgerHref}
      names={ledger.names}
      returnUrl={returnUrl}
      surface={surface}
    />
    <AccountStatementTable
      ledger={ledger}
      returnUrl={returnUrl}
      surface={surface}
    />
  </PageBlock>
);

export const EmbeddedAccountStatementSection = ({
  id,
  ...statement
}: {
  id?: string;
  ledger: AccountLedgerData;
} & StatementLinks): JSX.Element => (
  <PageBlock id={id}>
    <h2>{t("admin.ledger.statement_heading")}</h2>
    <AccountStatementSection {...statement} />
  </PageBlock>
);

export const adminAccountStatementPage = (
  account: AccountRef,
  lines: StatementLine[],
  names: LedgerNames,
  session: AdminSession,
): string =>
  ledgerPage(session, t("admin.ledger.statement_heading"), (surface) => (
    <AccountStatementSection
      ledger={{ account, lines, names }}
      returnUrl={`/admin/ledger/${account.type}/${account.id}`}
      surface={surface}
    />
  ));
