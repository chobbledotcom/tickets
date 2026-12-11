import type * as v from "valibot";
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
import { t } from "#i18n";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import {
  type StockImageRowSchema,
  type StockNoteCreatedRowSchema,
  type StockNoteRowSchema,
  stockAttachmentRoutes,
} from "#shared/admin-api-stock.ts";
import { getImageProxyUrl } from "#shared/image-proxy-url.ts";
import type { ItemLinkTarget } from "#shared/item-links/target.ts";
import { markdownSource } from "#shared/markdown-source.ts";
import { uploadAndCreateImage } from "#shared/records/images.ts";
import { answerParsed, parseApiBody } from "#shared/rest/crud-parsers.ts";
import { recordJsonPolicy } from "#shared/rest/record-api.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { StockTargetKind } from "#shared/stock/targets.ts";
import { isStorageEnabled } from "#shared/storage/config.ts";
import type { Image } from "#types";
import { imageUploadFromJson } from "./image-upload.ts";

const imageAnswer = (
  image: Image,
): v.InferOutput<typeof StockImageRowSchema> => ({
  alt_text: image.altText,
  id: image.id,
  name: image.name,
  thumb_url: getImageProxyUrl(image.filenameThumb),
  url: getImageProxyUrl(image.filename),
});

type AttachmentCommand<Schema extends v.GenericSchema> = (
  target: ItemLinkTarget & { kind: StockTargetKind },
  body: v.InferOutput<Schema>,
) => Promise<Response>;

export const stockAttachmentApi = (kind: StockTargetKind) => {
  const metadata = STOCK_SYSTEM.targets[kind];
  const routes = stockAttachmentRoutes(metadata.idParam);
  const exists = stockRowExistsPrimary(tables[metadata.table]);
  const missingTarget = () =>
    apiErrorResponse(
      `${ADMIN_API_RESOURCES[metadata.apiPath].label} not found`,
      404,
    );
  const ifExists = async (
    id: number,
    onExisting: () => Response | Promise<Response>,
  ) => ((await exists(id)) ? onExisting() : missingTarget());
  const command =
    <Schema extends v.GenericSchema>(
      {
        section,
        bodySchema,
      }: {
        section: "Note" | "NoteDelete" | "Images" | "ImagesUpload";
        bodySchema: Schema;
      },
      run: AttachmentCommand<Schema>,
    ): RouteHandlerFn =>
    (request, params) =>
      withAuth(
        request,
        recordJsonPolicy(`${metadata.singular}${section}`),
        async (_session, body) => {
          const id = params[metadata.idParam] as number;
          const parsed = parseApiBody(bodySchema, body);
          if (!parsed.ok) {
            return ifExists(id, () => apiErrorResponse(parsed.error));
          }
          if (section.startsWith("Images") && !isStorageEnabled()) {
            return ifExists(id, () =>
              apiErrorResponse(t("images.storage_off"), 400),
            );
          }
          return run({ id, kind }, parsed.value);
        },
      );
  return {
    deleteNote: command(routes.deleteNote, (target, { note_id }) =>
      ifExists(target.id, async () =>
        (await deleteNotes(target, [note_id]))
          ? jsonResponse({ status: "ok" })
          : apiErrorResponse("Note not found", 404),
      ),
    ),
    images: command(routes.images, ({ kind, id }) =>
      ifExists(id, async () =>
        jsonResponse({
          images: (
            await runWithPrimaryReads(() => getImagesForItem(kind, id))
          ).map(imageAnswer),
        }),
      ),
    ),
    notes: command(routes.notes, (target) =>
      ifExists(target.id, async () => {
        const notes = await getNotesFor(
          target,
          await requireRequestPrivateKey(),
        );
        return jsonResponse({
          notes: notes.map(
            ({
              created,
              id,
              note,
            }): v.InferOutput<typeof StockNoteRowSchema> => ({
              created,
              id,
              note,
            }),
          ),
        });
      }),
    ),
    saveImages: command(routes.saveImages, async (target, { image_ids }) => {
      const result = await chooseItemImages(target, image_ids);
      if (result.ok) return jsonResponse({ image_ids: result.value });
      return result.error === "notFound"
        ? missingTarget()
        : apiErrorResponse(t("images.item.unavailable"), 409);
    }),
    saveNote: command(routes.saveNote, async (target, body) => {
      const note = markdownSource(body.note);
      if (note === "") {
        return ifExists(target.id, () =>
          apiErrorResponse(t("notes.empty_error")),
        );
      }
      const id = await createOwnerNote(target, note);
      return id === null
        ? missingTarget()
        : jsonResponse(
            {
              note: {
                id,
                note,
              } satisfies v.InferOutput<typeof StockNoteCreatedRowSchema>,
            },
            201,
          );
    }),
    uploadImage: command(routes.uploadImage, (target, body) =>
      ifExists(target.id, () =>
        answerParsed(imageUploadFromJson(body), async ({ file, metadata }) => {
          const result = await uploadAndCreateImage(metadata, file, target);
          if (result.ok)
            return jsonResponse({ image: imageAnswer(result.value) }, 201);
          return result.error === "notFound"
            ? missingTarget()
            : apiErrorResponse(result.error);
        }),
      ),
    ),
  };
};
