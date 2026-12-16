// effects: pure
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
/** Non-modal admin windows. The pure lifecycle owns order and positions, and
 * the pure focus rule owns what is dim. This module owns native dialogs,
 * focus, pointer capture, and page events. One thing has the focus: a window
 * or the page. A press or focus outside the windows moves the focus to the
 * page and closes nothing. */

import * as v from "valibot";
import { requiredMapValue } from "#fp";
import {
  ADMIN_MODAL_TEMPLATE_ID,
  type ModalSettings,
  modalSettingsSchema,
} from "#shared/admin-modal.ts";
import { type RecordCell, recordCell } from "#shared/fp-cells.ts";
import { mapMapValues } from "#shared/fp-records.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  dimmingFor,
  EMPTY_SCREEN,
  type ModalScreen,
  type ScreenEvent,
  transitionScreen,
} from "#src/ui/client/admin/modal-focus.ts";
import {
  centredPosition,
  type ModalSize,
  type Point,
} from "#src/ui/client/admin/modal-position.ts";
import type { ModalState } from "#src/ui/client/admin/modal-state.ts";
import {
  cloneContent,
  requiredChild,
  setDomProps,
} from "#src/ui/client/dom.ts";
import "#src/ui/client/window-globals.ts";

// The stylesheet uses the same query.
const FULL_SCREEN_QUERY = "(max-width: 768px), (pointer: coarse)";
// The stylesheet's page dim sits at one below this number.
const Z_INDEX_BASE = 1000;

/** What a window asks of its opener. A window that is already open keeps the
 * hooks it opened with.
 *
 *  - `canClose` is asked when the close control or Escape closes the window.
 *    A false answer keeps it open. A close from code does not ask.
 *  - `onClose` runs once after the window is gone, however it closed. */
export type ModalHooks = {
  canClose?: () => boolean;
  /** Extra class on the dialog, for one modal's own size rules. */
  dialogClass?: string;
  onClose?: () => void;
};

const ALWAYS_CLOSABLE = (): boolean => true;
const NOTHING_TO_DO = (): void => undefined;

type Drag = {
  offset: Point;
  pointerId: number;
  size: ModalSize;
};

type ShellState = {
  drag: Drag | null;
  dragMoved: boolean;
  rendered: ModalState | null;
};

type Shell = {
  bar: HTMLElement;
  canClose: () => boolean;
  content: HTMLElement;
  controls: HTMLElement;
  dialog: HTMLDialogElement;
  observer: ResizeObserver;
  onClose: () => void;
  settings: ModalSettings;
  state: RecordCell<ShellState>;
  title: HTMLElement;
};

type AdminModalLifecycleState = {
  allowLeave: boolean;
  screen: ModalScreen;
  shellCount: number;
  shells: ReadonlyMap<string, Shell>;
};

/** The state that every window shares: the stack, the focus, and the shells.
 * It lives on the window, because the admin bundle and the markdown editor
 * bundle each carry a copy of this module. */
export type AdminModalLifecycle = RecordCell<AdminModalLifecycleState>;

const getLifecycle = (): AdminModalLifecycle => {
  // single-assignment-ignore: lazily initializes shared cross-bundle modal state
  window.adminModalLifecycle ??= recordCell<AdminModalLifecycleState>({
    allowLeave: false,
    screen: EMPTY_SCREEN,
    shellCount: 0,
    shells: new Map(),
  });
  return window.adminModalLifecycle;
};

const viewportSize = (): ModalSize => ({
  height: window.innerHeight,
  width: window.innerWidth,
});

const measure = (dialog: HTMLDialogElement): ModalSize =>
  dialog.getBoundingClientRect();

const stateFor = (shell: Shell): ModalState => {
  const { windows } = getLifecycle().get().screen;
  return requireValue(
    windows.find((state) => state.key === shell.settings.key),
    "The modal state is absent.",
  );
};

/** Dims the page when a window has the focus, and every window but the one
 * that has it. The attribute is absent while no window is open. */
const renderDimming = (): void => {
  const { screen, shells } = getLifecycle().get();
  const dimming = dimmingFor(screen);
  for (const [key, { dialog }] of shells) {
    dialog.classList.toggle("is-dim", dimming.windows.has(key));
  }
  const { dataset } = document.documentElement;
  if (screen.windows.length === 0) {
    delete dataset.adminModalPageDim;
    return;
  }
  const value = String(dimming.page);
  if (dataset.adminModalPageDim !== value) dataset.adminModalPageDim = value;
};

const apply = (event: ScreenEvent): void => {
  const lifecycle = getLifecycle();
  const { screen, shells } = lifecycle.get();
  const next = transitionScreen(screen, event);
  if (next === screen) return;
  lifecycle.patch({ screen: next });
  renderDimming();
  for (const [index, state] of next.windows.entries()) {
    const shell = requiredMapValue(shells, state.key);
    const { dialog } = shell;
    const { rendered } = shell.state.get();
    const zIndex = String(Z_INDEX_BASE + index);
    if (dialog.style.zIndex !== zIndex) dialog.style.zIndex = zIndex;
    if (rendered?.point !== state.point) {
      dialog.style.setProperty("--admin-modal-left", `${state.point.left}px`);
      dialog.style.setProperty("--admin-modal-top", `${state.point.top}px`);
    }
    if (
      rendered === null ||
      (rendered.expandedPoint === null) !== (state.expandedPoint === null)
    ) {
      const collapsed = state.expandedPoint !== null;
      dialog.classList.toggle("is-collapsed", collapsed);
      shell.title.textContent = collapsed
        ? shell.settings.collapsedTitle
        : shell.settings.title;
    }
    shell.state.patch({ rendered: state });
  }
};

// One listener serves every bundle's windows. It asks the shared state, so a
// copy of this module that opened no window still answers for them.
const warnBeforeLeave = (event: BeforeUnloadEvent): void => {
  const { allowLeave, shells } = getLifecycle().get();
  if (allowLeave || shells.size === 0) return;
  event.preventDefault();
  event.returnValue = "";
};

/** Lets the page leave without the unsaved-window warning, for a modal form
 *  that submits by navigating. */
export const allowAdminModalLeave = (): void => {
  getLifecycle().patch({ allowLeave: true });
};

const updateShells = (
  lifecycle: AdminModalLifecycle,
  transform: (entries: [string, Shell][]) => [string, Shell][],
): void => {
  lifecycle.patch((current) => ({
    shells: new Map(transform([...current.shells])),
  }));
};

const removeShell = (shell: Shell): void => {
  const lifecycle = getLifecycle();
  const { key } = shell.settings;
  // A native close event can arrive after the same key opens a new window.
  if (lifecycle.get().shells.get(key) !== shell) return;
  shell.observer.disconnect();
  updateShells(lifecycle, (entries) =>
    entries.filter(([entryKey]) => entryKey !== key),
  );
  shell.dialog.remove();
  apply({ key, type: "close" });
  shell.onClose();
};

const closeShell = (shell: Shell): void => {
  // Close before removal so the browser can return focus to the opener.
  shell.dialog.close();
  removeShell(shell);
};

const requestClose = (shell: Shell): void => {
  if (shell.canClose()) closeShell(shell);
};

/** Gives the focus to one window and raises it. */
const focusWindow = (shell: Shell): void =>
  apply({ key: shell.settings.key, type: "raise" });

const restore = (shell: Shell): void => {
  // Measure the expanded layout before the lifecycle clamps its saved point.
  shell.dialog.classList.remove("is-collapsed");
  apply({
    key: shell.settings.key,
    size: measure(shell.dialog),
    type: "restore",
    viewport: viewportSize(),
  });
};

const toggleCollapsed = (shell: Shell): void => {
  if (stateFor(shell).expandedPoint !== null) restore(shell);
  else apply({ key: shell.settings.key, type: "minimise" });
};

const beganOnBar = (shell: Shell, event: Event): boolean => {
  const path = event.composedPath();
  return path.includes(shell.bar) && !path.includes(shell.controls);
};

const restoreOnBarClick = (shell: Shell, event: MouseEvent): void => {
  if (shell.state.get().dragMoved) {
    shell.state.patch({ dragMoved: false });
    return;
  }
  if (beganOnBar(shell, event) && stateFor(shell).expandedPoint !== null) {
    restore(shell);
  }
};

type DragHandler = (shell: Shell, event: PointerEvent) => void;

const startDrag: DragHandler = (shell, event) => {
  if (shell.state.get().drag !== null || event.button !== 0) return;
  shell.state.patch({ dragMoved: false });
  if (
    window.matchMedia(FULL_SCREEN_QUERY).matches ||
    !beganOnBar(shell, event)
  ) {
    return;
  }
  const { point } = stateFor(shell);
  shell.state.patch({
    drag: {
      offset: {
        left: event.clientX - point.left,
        top: event.clientY - point.top,
      },
      pointerId: event.pointerId,
      size: measure(shell.dialog),
    },
  });
  shell.dialog.classList.add("is-dragging");
  shell.bar.setPointerCapture(event.pointerId);
};

const activeDrag = (shell: Shell, event: PointerEvent): Drag | null => {
  const { drag } = shell.state.get();
  return drag !== null && event.pointerId === drag.pointerId ? drag : null;
};

const dragMove: DragHandler = (shell, event) => {
  const drag = activeDrag(shell, event);
  if (drag === null) return;
  const before = stateFor(shell).point;
  apply({
    key: shell.settings.key,
    point: {
      left: event.clientX - drag.offset.left,
      top: event.clientY - drag.offset.top,
    },
    size: drag.size,
    type: "move",
    viewport: viewportSize(),
  });
  const after = stateFor(shell).point;
  if (before.left !== after.left || before.top !== after.top) {
    shell.state.patch({ dragMoved: true });
  }
};

const clearDrag = (shell: Shell): void => {
  shell.state.patch({ drag: null });
  shell.dialog.classList.remove("is-dragging");
};

const endDrag: DragHandler = (shell, event) => {
  if (activeDrag(shell, event) === null) return;
  shell.bar.releasePointerCapture(event.pointerId);
  clearDrag(shell);
};

const clampOpenShells = (): void => {
  const { shells } = getLifecycle().get();
  const sizes = mapMapValues(shells, (shell) => measure(shell.dialog));
  for (const [key, shell] of shells) {
    const { drag } = shell.state.get();
    if (drag !== null) {
      shell.state.patch({
        drag: { ...drag, size: requiredMapValue(sizes, key) },
      });
    }
  }
  apply({ sizes, type: "resize", viewport: viewportSize() });
};

const wireEvents = (shell: Shell): void => {
  const { dialog, bar } = shell;
  requiredChild(dialog, ".admin-modal-close").addEventListener("click", () =>
    requestClose(shell),
  );
  requiredChild(dialog, ".admin-modal-minimise").addEventListener("click", () =>
    toggleCollapsed(shell),
  );
  dialog.addEventListener("pointerdown", (event) => {
    focusWindow(shell);
    startDrag(shell, event);
  });
  dialog.addEventListener("pointermove", (event) => dragMove(shell, event));
  dialog.addEventListener("pointerup", (event) => endDrag(shell, event));
  dialog.addEventListener("pointercancel", (event) => endDrag(shell, event));
  bar.addEventListener("lostpointercapture", (event) => {
    if (shell.state.get().drag?.pointerId === event.pointerId) clearDrag(shell);
  });
  dialog.addEventListener("click", (event) => restoreOnBarClick(shell, event));
  dialog.addEventListener("focusin", () => focusWindow(shell));
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") requestClose(shell);
  });
  dialog.addEventListener("close", () => removeShell(shell));
};

const createShell = (
  settings: ModalSettings,
  content: HTMLElement,
  {
    canClose,
    dialogClass,
    onClose,
  }: {
    canClose: () => boolean;
    dialogClass?: string | undefined;
    onClose: () => void;
  },
): Shell => {
  const template = requiredChild<HTMLTemplateElement>(
    document,
    `template#${ADMIN_MODAL_TEMPLATE_ID}`,
  );
  const dialog = requiredChild<HTMLDialogElement>(
    cloneContent(template.content),
    "dialog",
  );
  dialog.dataset.modalKey = settings.key;
  const title = requiredChild<HTMLElement>(dialog, ".admin-modal-title");
  if (dialogClass !== undefined) dialog.classList.add(dialogClass);
  const { shellCount } = getLifecycle().patch((current) => ({
    shellCount: current.shellCount + 1,
  }));
  setDomProps(title, { id: `${ADMIN_MODAL_TEMPLATE_ID}-title-${shellCount}` });
  title.textContent = settings.title;
  dialog.setAttribute("aria-labelledby", title.id);
  requiredChild(dialog, ".admin-modal-body").append(content);
  const shell: Shell = {
    bar: requiredChild(dialog, ".admin-modal-bar"),
    canClose,
    content,
    controls: requiredChild(dialog, ".admin-modal-controls"),
    dialog,
    observer: new window.ResizeObserver(clampOpenShells),
    onClose,
    settings,
    state: recordCell<ShellState>({
      drag: null,
      dragMoved: false,
      rendered: null,
    }),
    title,
  };
  wireEvents(shell);
  document.body.append(dialog);
  return shell;
};

/** Whether the window with this key is open now. */
export const isAdminModalOpen = (key: string): boolean =>
  getLifecycle().get().shells.get(key)?.dialog.open === true;

/** Closes the window with this key without asking `canClose`. A key that is
 * not open is a window that already closed, so it does nothing. */
export const closeAdminModal = (key: string): void => {
  const shell = getLifecycle().get().shells.get(key);
  if (shell !== undefined) closeShell(shell);
};

export const openAdminModal = (
  settings: unknown,
  content: HTMLElement,
  {
    canClose = ALWAYS_CLOSABLE,
    dialogClass,
    onClose = NOTHING_TO_DO,
  }: ModalHooks = {},
): HTMLElement => {
  const lifecycle = getLifecycle();
  lifecycle.patch({ allowLeave: false });
  const parsed = v.parse(modalSettingsSchema, settings);
  const existing = lifecycle.get().shells.get(parsed.key);
  if (existing !== undefined) {
    if (existing.dialog.open) {
      focusWindow(existing);
      existing.dialog.focus();
      return existing.content;
    }
    removeShell(existing);
  }
  const shell = createShell(parsed, content, {
    canClose,
    dialogClass,
    onClose,
  });
  updateShells(lifecycle, (entries) => [...entries, [parsed.key, shell]]);
  shell.dialog.show();
  apply({
    key: parsed.key,
    point: centredPosition(measure(shell.dialog), viewportSize()),
    type: "open",
  });
  // Fetched content and images can change the window size after it opens.
  shell.observer.observe(shell.dialog);
  shell.dialog.focus();
  return shell.content;
};

const focusPageOutsideWindows = (event: Event): void => {
  const path = event.composedPath();
  const inWindow = [...getLifecycle().get().shells.values()].some(
    ({ dialog }) => path.includes(dialog),
  );
  if (!inWindow) apply({ type: "focus-page" });
};

export const initAdminModalShell = (): void => {
  window.addEventListener("resize", clampOpenShells);
  window.addEventListener("beforeunload", warnBeforeLeave);
  // A press on the page gives the page the focus and nothing more. The
  // capture phase sees it even when a page control stops its own events.
  document.addEventListener("pointerdown", focusPageOutsideWindows, true);
  document.addEventListener("focusin", focusPageOutsideWindows);
};
