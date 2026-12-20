/** Narrow Bunny Storage SDK surface used by storage operations. */

/** @unread-fields provider-input: ts-types binds StorageZone in storage.ts. */
interface StorageZone {
  readonly name: string;
}

export declare const regions: {
  readonly StorageRegion: {
    readonly Falkenstein: string;
  };
};

export declare const zone: {
  connect_with_accesskey(
    region: string,
    zoneName: string,
    accessKey: string,
  ): StorageZone;
};

export declare const file: {
  download(
    sz: StorageZone,
    path: string,
  ): Promise<{ stream: ReadableStream<Uint8Array> }>;
  remove(sz: StorageZone, path: string): Promise<boolean>;
  upload(
    sz: StorageZone,
    path: string,
    stream: ReadableStream<Uint8Array>,
    options?: { contentType?: string },
  ): Promise<void>;
};
