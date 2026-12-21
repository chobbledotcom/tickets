import {
  isRowAccountType,
  isSingletonAccountType,
  ROW_ACCOUNT_CONSTRUCTORS,
  SINGLETON_ACCOUNTS,
} from "#accounting/accounts.ts";
import { transfersByAccountPart } from "#accounting/queries.ts";
import { decrypt, ENCRYPTION_PREFIX } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import { projectPart, readPart } from "#db/fill-together.ts";
import {
  accountsOf,
  loadLedgerNamesForAccounts,
} from "#routes/admin/ledger/names.ts";
import { pageTypeRefHtml } from "#routes/admin/ledger/route-helpers.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import { statementFor } from "#shared/ledger/project.ts";
import type { AccountRef, Transfer } from "#shared/ledger/types.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  type AccountLedgerData,
  adminAccountStatementPage,
} from "#templates/admin/ledger/statement.tsx";
import type { LedgerNames } from "#templates/admin/ledger.tsx";

export const accountFromRoute = (
  type: string,
  ref: string,
): AccountRef | null => {
  if (isSingletonAccountType(type)) return SINGLETON_ACCOUNTS[type];
  if (!isRowAccountType(type)) return null;
  const id = parsePositiveInt(ref);
  return id === null ? null : ROW_ACCOUNT_CONSTRUCTORS[type](id);
};

/** A memo the statement can show the reader: plaintext stays as stored, and an
 * owner-key-encrypted memo (an operator-entered description) is decrypted for
 * display. The prefix check keeps a PII-free plaintext memo (a refund reason
 * code) from being parsed as ciphertext. A missing memo reads as empty. */
export const readableMemo = async (
  memo: string | undefined,
): Promise<string> => {
  if (memo === undefined || memo === "") return "";
  if (!memo.startsWith(ENCRYPTION_PREFIX)) return memo;
  return decrypt(memo as EnvKeyEncrypted<string>);
};

const accountLedger = async (
  account: AccountRef,
  transfers: Transfer[],
  known: Partial<LedgerNames> | undefined,
): Promise<AccountLedgerData> => {
  const readable = await Promise.all(
    transfers.map(async (transfer) => ({
      ...transfer,
      memo: await readableMemo(transfer.memo),
    })),
  );
  return {
    account,
    lines: statementFor(account)(readable),
    names: await loadLedgerNamesForAccounts(
      [account, ...accountsOf(transfers)],
      known,
    ),
  };
};

export const accountLedgerPart = (
  account: AccountRef,
  known?: Partial<LedgerNames>,
) =>
  projectPart(transfersByAccountPart(account), (transfers) =>
    accountLedger(account, transfers, known),
  );

export const handleAccountStatementGet: TypedRouteHandler<"GET /admin/ledger/:type/:ref"> =
  pageTypeRefHtml("/admin/ledger/:type/:ref")(
    async (_request, session, { type, ref }) => {
      const account = accountFromRoute(type, ref);
      if (!account) return null;
      const { lines, names } = await readPart(accountLedgerPart(account));
      return adminAccountStatementPage(account, lines, names, session);
    },
  );
