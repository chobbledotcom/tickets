import type * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type {
  StockImageRowSchema,
  StockNoteRowSchema,
} from "#shared/admin-api-stock.ts";
import { customRouteDoc, type EndpointDoc } from "./endpoint-doc.ts";
import { ADMIN_API_IMAGE_CREATE_BODY } from "./images.ts";

export const STOCK_IMAGE_EXAMPLE = {
  alt_text: "Front view of the equipment",
  id: 12,
  name: "Equipment photo",
  thumb_url: "/image/0b6f3c1e-9a2d-4c8f-b5e7-3d1a8c2f4e60.webp",
  url: "/image/7c4e2a90-5b1d-4f3a-8e6c-9a2b7d5f1c38.webp",
} satisfies v.InferOutput<typeof StockImageRowSchema>;

export const STOCK_NOTE_EXAMPLE = {
  created: "2026-06-01T09:30:00.000Z",
  id: 5,
  note: "Checked straps before packing.",
} satisfies v.InferOutput<typeof StockNoteRowSchema>;

export const stockAttachmentDocs = (
  path: "stock-items" | "stock-locations",
  one: string,
): EndpointDoc[] => {
  const { custom } = ADMIN_API_RESOURCES[path];
  const doc = customRouteDoc(path);
  return [
    doc(custom.notes, `List notes on ${one}`, { notes: [STOCK_NOTE_EXAMPLE] }),
    doc(
      custom.saveNote,
      `Add a note to ${one}`,
      { note: { id: STOCK_NOTE_EXAMPLE.id, note: STOCK_NOTE_EXAMPLE.note } },
      { note: STOCK_NOTE_EXAMPLE.note },
    ),
    doc(
      custom.deleteNote,
      `Delete a note from ${one}`,
      { status: "ok" },
      { note_id: STOCK_NOTE_EXAMPLE.id },
    ),
    doc(custom.images, `List images linked to ${one}`, {
      images: [STOCK_IMAGE_EXAMPLE],
    }),
    doc(
      custom.saveImages,
      `Replace the ordered images linked to ${one}`,
      { image_ids: [STOCK_IMAGE_EXAMPLE.id] },
      { image_ids: [STOCK_IMAGE_EXAMPLE.id] },
    ),
    doc(
      custom.uploadImage,
      `Upload a new image and link it to ${one}`,
      { image: STOCK_IMAGE_EXAMPLE },
      ADMIN_API_IMAGE_CREATE_BODY,
    ),
  ];
};
