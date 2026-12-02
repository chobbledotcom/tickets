import { decryptWithOwnerKey } from "#crypto/hybrid.ts";
import type { OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { queryAll } from "#db/client.ts";
import type { SqlStatement } from "#db/sql.ts";
import { mapParallel, once } from "#fp";

export type OwnerKeyReader = () => Promise<CryptoKey>;

/** Decrypt one read's answer texts with the same owner key. A read with no
 * encrypted texts does not fetch the key. */
export const ownerAnswerText = (privateKey: OwnerKeyReader) => {
  const key = once(privateKey);
  return async (value: OwnerKeyEncrypted): Promise<string> =>
    decryptWithOwnerKey(value, await key());
};

/** Run one read, then build each answer with the read's shared text reader. */
export const readOwnerAnswers = async <Row, Answer>(
  statement: SqlStatement,
  privateKey: OwnerKeyReader,
  toAnswer: (
    row: Row,
    readFreeText: ReturnType<typeof ownerAnswerText>,
  ) => Promise<Answer>,
): Promise<Answer[]> => {
  const rows = await queryAll<Row>(statement);
  const readFreeText = ownerAnswerText(privateKey);
  return mapParallel((row: Row) => toAnswer(row, readFreeText))(rows);
};
