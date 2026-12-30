import { useLayoutEffect, useRef, type FocusEvent } from "react";

/**
 * When a refresh takes away the element that has focus, `next` gets it, so the place on the page
 * isn't lost (NFR-8, 0037). It never takes focus from somewhere the user has moved to, and never
 * scrolls, since the user may have.
 */
export function useKeepFocus(
  next: (row: HTMLElement | null) => HTMLElement | null,
) {
  const last = useRef<{ element: Element; row: HTMLElement | null } | null>(
    null,
  );
  useLayoutEffect(() => {
    const was = last.current;
    if (was === null || was.element.isConnected) return;
    last.current = null;
    const active = document.activeElement;
    if (active === null || active === document.body) {
      next(was.row)?.focus({ preventScroll: true });
    }
  });
  return {
    onFocus: (event: FocusEvent) => {
      last.current = {
        element: event.target,
        row: event.target.closest<HTMLElement>("[data-session-key]"),
      };
    },
    onBlur: (event: FocusEvent) => {
      // When the window loses focus, as when Resume opens a terminal, the button keeps its own.
      if (document.activeElement !== event.target) last.current = null;
    },
  };
}
