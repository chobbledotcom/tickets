// effects: pure
import { namedError } from "#shared/named-error.ts";

export class StorageDownloadError extends namedError("StorageDownloadError") {
  constructor(override readonly cause: unknown) {
    super("Storage download failed");
  }
}
