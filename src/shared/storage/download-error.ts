// effects: pure
import { namedError } from "#shared/named-error.ts";

export class StorageDownloadError extends namedError("StorageDownloadError") {
  constructor(cause: unknown) {
    super("Storage download failed", { cause });
  }
}
