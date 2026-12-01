import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";

/** One dragged input height, shared by every composer and kept across reloads. */
const STORAGE_KEY = "toy-box:composer-input-height";

/**
 * The root property `ComposerInput` sizes itself by. Unset, the input grows with its text from
 * one to three lines; set, it holds that height, clamped in CSS to 70dvh. Writing it on the
 * root lets a drag resize every composer without rendering any of them.
 */
const HEIGHT_PROPERTY = "--composer-input-height";

/** The input's ceiling as a share of the viewport, matching its 70dvh clamp. */
const MAX_VIEWPORT_SHARE = 0.7;

/**
 * Read a dragged input height as the composer's height: at or below the default ceiling the
 * drag asks for the default (`null`), and anything taller is held, up to `max`.
 */
export function resolveComposerHeight(
  height: number,
  defaultMax: number,
  max: number,
): number | null {
  if (height <= defaultMax || max <= defaultMax) return null;
  return Math.round(Math.min(height, max));
}

function applyComposerHeight(height: number | null) {
  const { style } = document.documentElement;
  if (height === null) style.removeProperty(HEIGHT_PROPERTY);
  else style.setProperty(HEIGHT_PROPERTY, `${height}px`);
}

function readStoredHeight(): number | null {
  try {
    const height = Number(localStorage.getItem(STORAGE_KEY));
    return height > 0 ? height : null;
  } catch {
    return null;
  }
}

function storeHeight(height: number | null) {
  try {
    if (height === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(height));
  } catch {
    // The height is a nicety; storage that's full or unavailable only forgets it.
  }
}

/** Three lines plus padding: the height the input stops growing at by default. */
function defaultMaxHeight(input: HTMLElement) {
  const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(input);
  return parseFloat(lineHeight) * 3 + parseFloat(paddingTop) + parseFloat(paddingBottom);
}

type Drag = { pointer: number; height: number; defaultMax: number; resolved: number | null };

/**
 * The composer's top edge, dragged up to grow its input and down to shrink it back to the
 * default; a double click resets it. Like the pane handles, it is an invisible rule until
 * hovered or dragged, straddling the border so it takes no clicks from the tray or the input.
 * It must sit inside the input group, which it searches for the input it measures.
 */
export function ComposerResizeHandle() {
  const dragRef = useRef<Drag | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  useLayoutEffect(() => applyComposerHeight(readStoredHeight()), []);

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    const input =
      event.currentTarget.parentElement?.querySelector<HTMLElement>("[data-composer-input]");
    if (event.button !== 0 || !input) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const defaultMax = defaultMaxHeight(input);
    // A short draft still drags from the default ceiling, so the first pixel up grows it.
    const height = Math.max(input.getBoundingClientRect().height, defaultMax);
    dragRef.current = { pointer: event.clientY, height, defaultMax, resolved: readStoredHeight() };
    setIsDragging(true);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    drag.resolved = resolveComposerHeight(
      drag.height + (drag.pointer - event.clientY),
      drag.defaultMax,
      window.innerHeight * MAX_VIEWPORT_SHARE,
    );
    applyComposerHeight(drag.resolved);
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    storeHeight(drag.resolved);
    setIsDragging(false);
  }

  function reset() {
    applyComposerHeight(null);
    storeHeight(null);
  }

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize composer"
      title="Drag to resize, double-click to reset"
      data-dragging={isDragging || undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={reset}
      className="group/resize absolute inset-x-0 -top-1.5 z-10 flex h-2.5 cursor-ns-resize touch-none items-center justify-center select-none"
    >
      <span className="absolute inset-x-1.5 top-[5px] h-px bg-[image:var(--resize-accent-x)] opacity-0 transition-opacity group-hover/resize:opacity-100 group-data-[dragging]/resize:opacity-100" />
      <span className="relative h-1 w-8 rounded-full bg-accent opacity-0 transition-opacity group-hover/resize:opacity-100 group-data-[dragging]/resize:opacity-100 pointer-coarse:opacity-70" />
    </div>
  );
}
