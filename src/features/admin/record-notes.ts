/**
 * The add-and-delete note routes every record kind with a notes section needs.
 * A record kind supplies how it loads its records and how its note URLs are
 * shaped. The four routes (add GET/POST, delete GET/POST) are the same for
 * every kind, so one factory serves attendees, groups, and listings alike.
 * The factory hands back the record page's banner wiring from the same
 * config.
 */

import { knownPart, type PagePart, projectPart } from "#db/fill-together.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import {
  createOwnerNote,
  deleteNotes,
  getNote,
  recordNotesPart,
} from "#db/notes/queries.ts";
import { type NoteEntity, noteTargets } from "#db/notes/target.ts";
import type { SystemNote } from "#db/notes/types.ts";
import type { PageCtx, SlotLoader } from "#features/admin/entity-pages.ts";
import {
  addNoteLinkProse,
  adminNoteDeletePage,
  adminNoteNewPage,
  NotesSection,
} from "#features/attendees/notes.tsx";
import type { AuthSession } from "#features/auth/index.ts";
import { applyFlash } from "#features/http/csrf.ts";
import { createEntityHandler } from "#features/http/entity.ts";
import {
  htmlResponse,
  notFoundResponse,
  orResponse,
  redirect,
} from "#features/http/response.ts";
import type { RouteHandlerFn } from "#features/http/router.ts";
import { getSearchParam } from "#features/http/url.ts";
import { t } from "#i18n";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminDestinationAt } from "#shared/admin-surface/index.ts";
import { readSubmittedMarkdown } from "#shared/forms/submitted-value.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { withReturnUrl } from "#shared/return-url-field.tsx";
import {
  getSessionPrivateKey,
  requireRequestPrivateKey,
} from "#shared/session/private-key.ts";
import { isOwnerRole, isStaffRole } from "#types";
import { resolveAuth } from "./confirmation.ts";

export interface RecordNoteRoutesConfig<Record extends { id: number }> {
  /** The kind of record the notes are about. */
  entityKind: NoteEntity;
  /** Load one record by id, or null when it does not exist. */
  loadRecord: (id: number, session: AuthSession) => Promise<Record | null>;
  /** The record's display name for the add-note heading. */
  nameOf: (record: Record) => string;
  /** One record's notes base path: `/admin/groups/7/note`. */
  noteBasePath: (id: number) => string;
  /** The add-note route this kind serves, as declared. Its audience is what
   * the shorthand resolves to, so the role is written once, in the admin
   * surface. */
  notePattern: string;
  /** The record's own page, where note actions return by default. */
  recordPagePath: (id: number) => string;
  /** The add-note route of this kind. The note pages mark its section. */
  route: AdminDestinationId;
}

/** A note-delete route: the record's id and the note's own id. */
type NoteDeleteHandler = (
  request: Request,
  id: number,
  noteId: number,
) => Promise<Response>;

/** The four note routes, id-first so a caller binds them to its own route
 * params. */
export interface RecordNoteHandlers {
  addGet: (request: Request, id: number) => Promise<Response>;
  addPost: (request: Request, id: number) => Promise<Response>;
  deleteGet: NoteDeleteHandler;
  deletePost: NoteDeleteHandler;
}

/** A handler that reads the record's id (and a note id for deletes) from the
 * route params. The id params (`:id`, `:attendeeId`, `:noteId`) are the ones
 * the router parses as numbers, so the casts below assert what the router
 * already guaranteed. */
const noteParamHandler =
  (
    idParam: string,
    run: (request: Request, id: number, noteId?: number) => Promise<Response>,
  ): RouteHandlerFn =>
  (request, params) =>
    run(
      request,
      params[idParam] as number,
      params.noteId as number | undefined,
    );

/** Bind the four note routes under a record kind's paths. `basePath` is the
 * record's path without the id (for example "/admin/groups"), `idParam` the
 * route param that names the record (for example "id"), and `routes` the
 * handlers to bind. The route-map shape is the one `defineRoutes` wants, so a
 * caller spreads the result into its route table. */
export const bindNoteRoutes = (
  basePath: string,
  idParam: string,
  routes: RecordNoteHandlers,
): Record<string, RouteHandlerFn> => {
  const noteBase = `${basePath}/:${idParam}/note`;
  return {
    [`GET ${noteBase}`]: noteParamHandler(idParam, (request, id) =>
      routes.addGet(request, id),
    ),
    [`GET ${noteBase}/:noteId/delete`]: noteParamHandler(
      idParam,
      (request, id, noteId) => routes.deleteGet(request, id, noteId as number),
    ),
    [`POST ${noteBase}`]: noteParamHandler(idParam, (request, id) =>
      routes.addPost(request, id),
    ),
    [`POST ${noteBase}/:noteId/delete`]: noteParamHandler(
      idParam,
      (request, id, noteId) => routes.deletePost(request, id, noteId as number),
    ),
  };
};

/** The page a note action returns to: the caller's `return_url`, or the
 * record's own page when none was supplied. Always non-empty, so the cancel
 * links and post-action redirects always lead somewhere sensible. */
const returnTo =
  (recordPagePath: (id: number) => string) =>
  (recordId: number, returnUrl: string): string =>
    returnUrl || recordPagePath(recordId);

/** One record kind's notes feature: the four note routes its route table
 * binds, and the page wiring its record page composes from the same config. */
export interface RecordNoteFeature<Record extends { id: number }> {
  page: {
    /** Stage 1 id-keyed notes banner part. Returns an empty banner with zero
     * SQL for sessions that cannot decrypt owner notes. */
    bannerPart: (
      id: number,
      ctx: PageCtx,
    ) => Promise<PagePart<() => JSX.Element | null>>;
    noteDeleteUrl: (note: SystemNote) => string;
    /** The staff note link for a page that holds the record. */
    noteLinkFor: <Loaded>(
      recordOf: (loaded: Loaded) => Record,
    ) => SlotLoader<Loaded>;
    /** One record's notes, decrypted, with image references resolved. Empty
     * for a session that cannot derive the owner key. */
    notesPartFor: (
      entity: Record,
      key: CryptoKey | null,
    ) => PagePart<SystemNote[]>;
  };
  routes: RecordNoteHandlers;
}

/** Staff batch note reads into Stage 1. Non-staff get an empty list with zero SQL. */
export const staffNotesPart = async (
  entityKind: NoteEntity,
  id: number,
  session: AuthSession,
): Promise<PagePart<{ isOwner: boolean; notes: SystemNote[] }>> => {
  if (!isStaffRole(session.adminLevel)) {
    return knownPart({ isOwner: false, notes: [] });
  }
  const key = await getSessionPrivateKey(session);
  const isOwner = isOwnerRole(session.adminLevel);
  return projectPart(recordNotesPart(entityKind, id, key), (notes) => ({
    isOwner,
    notes,
  }));
};

export const recordNoteFeature = <Record extends { id: number }>(
  config: RecordNoteRoutesConfig<Record>,
): RecordNoteFeature<Record> => {
  const { entityKind, loadRecord, nameOf, noteBasePath, route } = config;
  const { requireSession, withForm } = resolveAuth<AuthSession>(
    undefined,
    config.notePattern,
  );
  const targetOf = noteTargets.of(entityKind);
  const recordReturn = returnTo(config.recordPagePath);

  /** The record, or a 404 Response when it does not exist. Both add pages
   * need the record to exist, and the form needs its name. */
  const loadRecordOr404 = async (
    id: number,
    session: AuthSession,
  ): Promise<Record | Response> =>
    (await loadRecord(id, session)) ?? notFoundResponse();

  const withLoadedRecord = async (
    id: number,
    session: AuthSession,
    then: ResponseHandler<[record: Record]>,
  ): Promise<Response> => orResponse(await loadRecordOr404(id, session), then);

  /** Render the add-note form for a loaded record (initial GET or a re-render
   * after a rejected save). */
  const renderAddNote = (
    record: Record,
    session: AuthSession,
    returnUrl: string,
    error: string | undefined,
    status?: number,
  ): Response =>
    htmlResponse(
      adminNoteNewPage({
        error,
        noteAction: noteBasePath(record.id),
        recordName: nameOf(record),
        returnUrl: recordReturn(record.id, returnUrl),
        route,
        session,
      }),
      status,
    );

  const addGet: RecordNoteHandlers["addGet"] = (request, id) =>
    requireSession(request, (session) =>
      withLoadedRecord(id, session, (record) =>
        renderAddNote(
          record,
          session,
          getSearchParam(request, "return_url"),
          applyFlash(request).error,
        ),
      ),
    );

  const addPost: RecordNoteHandlers["addPost"] = (request, id) =>
    withForm(request, async (session, form) => {
      const note = readSubmittedMarkdown(form, "note");
      const returnUrl = form.getString("returnUrl");
      // Re-render in place on a blank note (preserving the return target)
      // rather than redirect — nothing to preserve, no PRG round-trip needed.
      if (!note) {
        return withLoadedRecord(id, session, (record) =>
          renderAddNote(
            record,
            session,
            returnUrl,
            t("notes.empty_error"),
            400,
          ),
        );
      }
      if (!(await createOwnerNote(targetOf(id), note))) {
        return notFoundResponse();
      }
      return redirect(recordReturn(id, returnUrl), t("notes.added"), true);
    });

  type NoteRouteParams = { id: number; noteId: number };
  const loadNote = async ({
    id,
    noteId,
  }: NoteRouteParams): Promise<SystemNote | null> =>
    getNote(targetOf(id), noteId, await requireRequestPrivateKey());
  const noteEntityHandler = createEntityHandler<NoteRouteParams, SystemNote>(
    loadNote,
  );
  const deletePattern = `${config.notePattern}/:noteId/delete`;
  const deleteAudience = adminDestinationAt(deletePattern).audience;
  const deleteAuth = resolveAuth<AuthSession>(undefined, deletePattern);
  const noteGetHandler = noteEntityHandler(deleteAuth.requireSession);

  const deleteGet: RecordNoteHandlers["deleteGet"] = (request, id, noteId) =>
    noteGetHandler(async (note, session, request, _params) => {
      await addPageImageUrls([note.note]);
      return htmlResponse(
        adminNoteDeletePage({
          error: applyFlash(request).error,
          note,
          noteAction: (note) =>
            `${noteBasePath(note.entityId)}/${note.id}/delete`,
          returnUrl: recordReturn(id, getSearchParam(request, "return_url")),
          route,
          session,
        }),
      );
    })(request, { id, noteId });

  const deletePost: RecordNoteHandlers["deletePost"] = (request, id, noteId) =>
    deleteAuth.withForm(request, async (_session, form) => {
      if (!(await deleteNotes(targetOf(id), [noteId]))) {
        return notFoundResponse();
      }
      return redirect(
        recordReturn(id, form.getString("returnUrl")),
        t("notes.deleted"),
        true,
      );
    });

  /** One note's are-you-sure delete URL, returning to the record page. */
  const noteDeleteUrl = (note: SystemNote): string =>
    withReturnUrl(
      `${config.noteBasePath(note.entityId)}/${note.id}/delete`,
      config.recordPagePath(note.entityId),
    );

  const notesPartFor = (entity: Record, key: CryptoKey | null) =>
    recordNotesPart(entityKind, entity.id, key);

  /** Whether the session can read owner-key-encrypted notes at all: the staff
   * floor. A content-only editor cannot decrypt them. */
  const staffSession = (ctx: PageCtx): boolean =>
    isStaffRole(ctx.session.adminLevel);

  /** The "Add a note" link beside the heading, returning to the record page.
   * Staff-only, like the notes it opens. Read-only mode hides it by the shared
   * link renderer. */
  const proseExtra: SlotLoader<Record> = (entity, ctx) => {
    if (!staffSession(ctx)) return Promise.resolve(null);
    return addNoteLinkProse(
      withReturnUrl(
        config.noteBasePath(entity.id),
        config.recordPagePath(entity.id),
      ),
    );
  };

  return {
    page: {
      bannerPart: async (id, ctx) => {
        if (!staffSession(ctx)) return knownPart(() => null);
        const deleteHref = deleteAudience.includes(ctx.session.adminLevel)
          ? noteDeleteUrl
          : undefined;
        return projectPart(
          await staffNotesPart(entityKind, id, ctx.session),
          ({ isOwner, notes }) =>
            () =>
              NotesSection({ deleteHref, isOwner, notes }),
        );
      },
      noteDeleteUrl,
      noteLinkFor: (recordOf) => (loaded, ctx) =>
        proseExtra(recordOf(loaded), ctx),
      notesPartFor,
    },
    routes: { addGet, addPost, deleteGet, deletePost },
  };
};
