import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import {
  ATTACHMENT_ERROR_MESSAGES,
  deleteFile,
  generateAttachmentFilename,
  MAX_ATTACHMENT_SIZE,
  validateAttachment,
} from "#shared/storage/index.ts";
import { setDeleteOverride } from "#shared/test-overrides.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  withLocalStorageEnabled,
  withStorageDisabled,
} from "#test-utils/mocks.ts";
import { STORAGE_TEST_ENV } from "./fixtures.ts";

describeWithEnv("attachment storage", STORAGE_TEST_ENV, () => {
  describe("validation and filenames", () => {
    it("accepts files through the attachment size limit", () => {
      expect(validateAttachment(new Uint8Array(1024))).toEqual({ valid: true });
      expect(validateAttachment(new Uint8Array(MAX_ATTACHMENT_SIZE))).toEqual({
        valid: true,
      });
    });

    it("rejects files over the attachment size limit", () => {
      expect(
        validateAttachment(new Uint8Array(MAX_ATTACHMENT_SIZE + 1)),
      ).toEqual({ error: "too_large", valid: false });
    });

    it("provides the exact size error", () => {
      expect(ATTACHMENT_ERROR_MESSAGES.too_large).toBe(
        "Attachment exceeds the 25MB size limit",
      );
    });

    it("generates a UUID-prefixed readable filename", () => {
      const filename = generateAttachmentFilename("report.pdf");
      expect(v.is(v.pipe(v.string(), v.uuid()), filename.slice(0, 36))).toBe(
        true,
      );
      expect(filename.slice(36)).toBe("-report.pdf");
    });

    it("sanitizes special characters", () => {
      expect(generateAttachmentFilename("my file (1).pdf")).toMatch(
        /-my_file__1_\.pdf$/,
      );
    });

    it("strips forward and backslash paths", () => {
      expect(generateAttachmentFilename("/path/to/file.txt")).toMatch(
        /-file\.txt$/,
      );
      expect(generateAttachmentFilename("C:\\Users\\docs\\file.txt")).toMatch(
        /-file\.txt$/,
      );
    });

    it("uses file when no basename remains", () => {
      expect(generateAttachmentFilename("/")).toMatch(/-file$/);
    });

    it("generates unique names for the same input", () => {
      expect(generateAttachmentFilename("doc.pdf")).not.toBe(
        generateAttachmentFilename("doc.pdf"),
      );
    });

    it("preserves compound extensions", () => {
      expect(generateAttachmentFilename("archive.tar.gz")).toMatch(
        /\.tar\.gz$/,
      );
    });
  });

  describe("deleteFile", () => {
    it("throws when storage is not configured", async () => {
      await withStorageDisabled(async () => {
        await expect(deleteFile("test.jpg")).rejects.toThrow(
          "Storage is not configured",
        );
      });
    });

    it("throws an override before touching storage", async () => {
      await withLocalStorageEnabled(async () => {
        setDeleteOverride(new Error("forced delete failure"));
        try {
          await expect(deleteFile("any-file.jpg")).rejects.toThrow(
            "forced delete failure",
          );
        } finally {
          setDeleteOverride(null);
        }
      });
    });
  });
});
