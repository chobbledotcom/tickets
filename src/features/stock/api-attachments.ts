import type * as v from "valibot";
import { logActivity } from "#db/activity-log.ts";
import { chooseItemImages } from "#db/image-selection.ts";
import { getImagesForItem } from "#db/images.ts";
import {
  createOwnerNote,
  deleteNotes,
  getNotesFor,
} from "#db/notes/queries.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { tables } from "#db/select/tables.ts";
import { stockRowExistsPrimary } from "#db/stock/revision-writes.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import type { AuthSession } from "#features/auth/index.ts";
import { jsonResponse } from "#features/http/response.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { uploadAndCreateImage } from "#features/images/record.ts";
import { imageUploadFromJson } from "#features/images/upload.ts";
import { t } from "#i18n";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { getImageProxyUrl } from "#shared/images/proxy-url.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import { markdownSource } from "#shared/markdown/source.ts";
import { answerParsed } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import { apiFailureResponse } from "#shared/rest/record-failure.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { Image } from "#types";
import { stockRowBodyRoute } from "./api-links.ts";
import type { StockImageRowSchema } from "./api-schema.ts";

const imageAnswer = (
  image: Image,
): v.InferOutput<typeof StockImageRowSchema> => ({
  alt_text: image.altText,
  id: image.id,
  name: image.name,
  thumb_url: getImageProxyUrl(image.filenameThumb),
  url: getImageProxyUrl(image.filename),
});

type AttachmentRouteSpec<
  BodySchema extends v.GenericSchema,
  ResponseSchema extends v.GenericSchema,
> = {
  readonly bodySchema: BodySchema;
  readonly requiresStorage: boolean;
  readonly responseSchema: ResponseSchema;
  readonly section: "Note" | "NoteDelete" | "Images" | "ImagesUpload";
};

export const stockAttachmentApi = (kind: StockTargetKind) => {
  const metadata = STOCK_SYSTEM.targets[kind];
  const { custom, label } = ADMIN_API_RESOURCES[metadata.apiPath];
  const exists = stockRowExistsPrimary(tables[metadata.table]);
  const missingTarget = () => apiFailureResponse(label, { kind: "not-found" });
  const ifExists = async (
    id: number,
    onExisting: () => Response | Promise<Response>,
  ) => ((await exists(id)) ? onExisting() : missingTarget());
  const command = <
    BodySchema extends v.GenericSchema,
    ResponseSchema extends v.GenericSchema,
  >(
    route: AttachmentRouteSpec<BodySchema, ResponseSchema>,
    run: (
      target: ItemLinkTarget & { kind: StockTargetKind },
      body: v.InferOutput<BodySchema>,
      ok: (payload: v.InferOutput<ResponseSchema>, status?: number) => Response,
      session: AuthSession,
    ) => Promise<Response>,
  ): RouteHandlerFn => {
    const ok = (payload: v.InferOutput<ResponseSchema>, status = 200) =>
      jsonResponse(payload, status);
    return stockRowBodyRoute(
      {
        exists,
        idParam: metadata.idParam,
        label,
        policy: recordJsonPolicy(`${metadata.singular}${route.section}`),
        schema: route.bodySchema,
      },
      (id, parsed, _params, session) => {
        if (route.requiresStorage && !isStorageEnabled()) {
          return ifExists(id, () =>
            apiErrorResponse(t("images.storage_off"), 400),
          );
        }
        return run({ id, kind }, parsed, ok, session);
      },
    );
  };
  return {
    deleteNote: command(custom.deleteNote, (target, { note_id }, ok) =>
      ifExists(target.id, async () =>
        (await deleteNotes(target, [note_id]))
          ? ok({ status: "ok" })
          : apiErrorResponse("Note not found", 404),
      ),
    ),
    images: command(custom.images, ({ kind, id }, _body, ok) =>
      ifExists(id, async () =>
        ok({
          images: (
            await runWithPrimaryReads(() => getImagesForItem(kind, id))
          ).map(imageAnswer),
        }),
      ),
    ),
    notes: command(custom.notes, (target, _body, ok) =>
      ifExists(target.id, async () => {
        const key = await requireRequestPrivateKey();
        const notes = await runWithPrimaryReads(() => getNotesFor(target, key));
        return ok({
          notes: notes.map(({ created, id, note }) => ({ created, id, note })),
        });
      }),
    ),
    saveImages: command(
      custom.saveImages,
      async (target, { image_ids }, ok, session) => {
        const result = await chooseItemImages(
          target,
          image_ids,
          session.adminLevel,
        );
        if (result.ok) {
          await logActivity(`Images updated for ${target.kind} #${target.id}`);
          return ok({ image_ids: result.value });
        }
        if (result.error === "notFound") return missingTarget();
        if (result.error === "unavailable") {
          return apiErrorResponse(t("images.item.unavailable"), 409);
        }
        return apiErrorResponse(t(result.error), 403);
      },
    ),
    saveNote: command(custom.saveNote, async (target, body, ok) => {
      const note = markdownSource(body.note);
      if (note === "") {
        return ifExists(target.id, () =>
          apiErrorResponse(t("notes.empty_error")),
        );
      }
      const id = await createOwnerNote(target, note);
      return id === null ? missingTarget() : ok({ note: { id, note } }, 201);
    }),
    uploadImage: command(custom.uploadImage, (target, body, ok) =>
      ifExists(target.id, () =>
        answerParsed(imageUploadFromJson(body), async ({ file, metadata }) => {
          const result = await uploadAndCreateImage(metadata, file, target);
          if (result.ok) return ok({ image: imageAnswer(result.value) }, 201);
          return result.error === "notFound"
            ? missingTarget()
            : apiErrorResponse(result.error);
        }),
      ),
    ),
  };
};
