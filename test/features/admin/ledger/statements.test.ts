/** The account-statement loader's memo handling: an owner-key-encrypted memo
 * (an API-created adjustment description) decrypts for display, and a
 * PII-free plaintext memo (a refund reason code) stays as stored. */

import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { encrypt } from "#crypto/encryption.ts";
import { readableMemo } from "#features/admin/ledger/statements.ts";
import { setupTestEncryptionKey } from "#test-utils/env.ts";

describe("readableMemo", () => {
  beforeAll(setupTestEncryptionKey);

  it("decrypts an owner-key-encrypted memo for display", async () => {
    expect(await readableMemo(await encrypt("Delivery"))).toBe("Delivery");
  });

  it("leaves a plaintext memo (a PII-free reason code) untouched", async () => {
    expect(await readableMemo("provider refund")).toBe("provider refund");
  });

  it("leaves an empty or absent memo empty", async () => {
    expect(await readableMemo("")).toBe("");
    expect(await readableMemo(undefined)).toBe("");
  });
});
