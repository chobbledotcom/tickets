// effects: pure
/// <reference lib="dom" />

const SCROLL_KEY = "admin-sidebar-scroll-top";

const withSidebarStorage = <T>(use: (storage: Storage) => T): T | null => {
  try {
    return use(sessionStorage);
  } catch (error) {
    // Normal navigation does not need browser storage.
    const unavailable =
      error instanceof DOMException &&
      (error.name === "SecurityError" || error.name === "QuotaExceededError");
    if (!unavailable) throw error;
    return null;
  }
};

export const initSidebarScroll = (): void => {
  const sidebar = document.getElementById("main-nav")?.parentElement;
  if (!sidebar) return;

  // The mobile wrapper uses display: contents, so it has no scroll box.
  if (sidebar.clientHeight > 0) {
    const top = Number(
      withSidebarStorage((storage) => storage.getItem(SCROLL_KEY)),
    );
    if (Number.isFinite(top) && top > 0) {
      sidebar.scrollTo({ behavior: "instant", top });
    }
  }

  globalThis.addEventListener("pagehide", () => {
    if (sidebar.clientHeight === 0) return;
    withSidebarStorage((storage) => {
      storage.setItem(SCROLL_KEY, String(sidebar.scrollTop));
    });
  });
};
