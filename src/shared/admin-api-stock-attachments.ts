// effects: pure
import * as v from "valibot";
import { CreateImageBodySchema } from "#shared/admin-api-images.ts";
import { PositiveWholeNumber } from "#shared/stock/primitives.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { stringFields } from "#shared/validation/string.ts";

/** One stock attachment image as the admin API answers with it. */
export const StockImageRowSchema = v.object({
  ...stringFields("alt_text", "name", "thumb_url", "url"),
  id: PositiveWholeNumber,
});

/** One newly created stock note as the admin API answers with it. */
const StockNoteCreatedRowSchema = v.object({
  id: PositiveWholeNumber,
  note: v.string(),
});

/** One stored stock note as the admin API lists it. */
export const StockNoteRowSchema = v.object({
  ...StockNoteCreatedRowSchema.entries,
  created: v.string(),
});

const stockAttachmentRoute = <
  const Method extends "DELETE" | "GET" | "POST" | "PUT",
  const Suffix extends string,
  const Destination extends
    `${"stockItem" | "stockLocation"}${"Note" | "NoteDelete" | "Images" | "ImagesUpload"}`,
  const RequiresStorage extends boolean,
  BodySchema extends v.GenericSchema,
  ResponseSchema extends v.GenericSchema,
>(
  method: Method,
  subpath: Suffix,
  destination: Destination,
  requiresStorage: RequiresStorage,
  bodySchema: BodySchema,
  responseSchema: ResponseSchema,
) => ({
  bodySchema,
  destination,
  method,
  requiresStorage,
  responseSchema,
  subpath,
});

/** Paths, authorisation, and wire schemas for both stock records. */
export const stockAttachmentRoutes = <const Param extends string>(
  id: Param,
  singular: "stockItem" | "stockLocation",
) => {
  const images = `:${id}/images` as const;
  const notes = `:${id}/notes` as const;
  const noFields = v.object({});
  const imageIdsSchema = v.object({
    image_ids: v.array(
      integerAtLeast(1, "image_ids must contain positive image IDs"),
      "image_ids must be an array",
    ),
  });
  const listRoute = <
    const Key extends "images" | "notes",
    const Section extends "Images" | "Note",
    const RequiresStorage extends boolean,
    RowSchema extends v.GenericSchema,
  >(
    key: Key,
    section: Section,
    requiresStorage: RequiresStorage,
    rowSchema: RowSchema,
  ) =>
    stockAttachmentRoute(
      "GET",
      `:${id}/${key}` as const,
      `${singular}${section}`,
      requiresStorage,
      noFields,
      v.object({ [key]: v.array(rowSchema) } as Record<
        Key,
        v.ArraySchema<RowSchema, undefined>
      >),
    );
  return {
    deleteNote: stockAttachmentRoute(
      "DELETE",
      notes,
      `${singular}NoteDelete`,
      false,
      v.object({
        note_id: integerAtLeast(1, "note_id must be a positive note ID"),
      }),
      v.object({ status: v.literal("ok") }),
    ),
    images: listRoute("images", "Images", true, StockImageRowSchema),
    notes: listRoute("notes", "Note", false, StockNoteRowSchema),
    saveImages: stockAttachmentRoute(
      "PUT",
      images,
      `${singular}Images`,
      true,
      imageIdsSchema,
      imageIdsSchema,
    ),
    saveNote: stockAttachmentRoute(
      "POST",
      notes,
      `${singular}Note`,
      false,
      v.object({
        note: v.string("note must be text"),
      }),
      v.object({ note: StockNoteCreatedRowSchema }),
    ),
    uploadImage: stockAttachmentRoute(
      "POST",
      images,
      `${singular}ImagesUpload`,
      true,
      CreateImageBodySchema,
      v.object({ image: StockImageRowSchema }),
    ),
  };
};
