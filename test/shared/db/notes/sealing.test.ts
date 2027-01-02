import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { decrypt } from "#crypto/encryption.ts";
import { decryptWithOwnerKey } from "#crypto/hybrid.ts";

import type { EnvKeyEncrypted, OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { openNote, openNotes, sealNote } from "#db/notes/sealing.ts";
import type { SystemNoteRow } from "#db/notes/types.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withTestSession } from "#test-utils/session.ts";

const row = <Type extends "owner" | "system">(
  type: Type,
  note: string,
  id = 1,
): SystemNoteRow =>
  ({
    created: "2026-07-28T10:00:00.000Z",
    entityId: 4,
    id,
    note,
    systemName: null,
    type,
  }) as SystemNoteRow;

describeWithEnv("db > notes > sealing", { db: true }, () => {
  describe("sealing a note", () => {
    it("seals a system note so the data key alone opens it", async () => {
      const sealed = await sealNote("system", "system secret");

      expect(sealed.startsWith("enc:")).toBe(true);
      assert(!sealed.includes("system secret"));
      expect(await decrypt(sealed as EnvKeyEncrypted)).toBe("system secret");
    });

    it("seals an owner note so only the owner key opens it", async () => {
      const sealed = await sealNote("owner", "owner secret");

      expect(sealed.startsWith("hyb:")).toBe(true);
      assert(!sealed.includes("owner secret"));
      expect(
        await decryptWithOwnerKey(
          sealed as OwnerKeyEncrypted,
          await getTestPrivateKey(),
        ),
      ).toBe("owner secret");
    });
  });

  describe("opening a note", () => {
    it("opens each kind the way it was sealed", async () => {
      const sealed = [
        row("system", await sealNote("system", "from the app"), 1),
        row("owner", await sealNote("owner", "from the operator"), 2),
      ];

      const opened = await withTestSession(() => openNotes(sealed));

      expect(opened.map((note) => note.note)).toEqual([
        "from the app",
        "from the operator",
      ]);
    });

    it("keeps everything about the note except its sealed text", async () => {
      const sealed = row("system", await sealNote("system", "kept"), 12);

      const opened = await withTestSession(() => openNote(sealed));

      expect(opened).toEqual({
        created: sealed.created,
        entityId: sealed.entityId,
        id: sealed.id,
        note: "kept",
        type: sealed.type,
      });
    });

    it("opens a batch in the order it was given", async () => {
      const sealed = await Promise.all(
        ["first", "second", "third"].map(async (text, index) =>
          row("system", await sealNote("system", text), index + 1),
        ),
      );

      const opened = await withTestSession(() => openNotes(sealed));

      expect(opened.map((note) => note.note)).toEqual([
        "first",
        "second",
        "third",
      ]);
    });

    it("opens nothing when given nothing", async () => {
      expect(await openNotes([])).toEqual([]);
    });
  });
});
