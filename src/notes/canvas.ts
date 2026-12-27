import { newElementWith } from '@excalidraw/excalidraw';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState } from '@excalidraw/excalidraw/types';

function isShape(e: ExcalidrawElement) {
  return !e.isDeleted && (e.type === 'rectangle' || e.type === 'ellipse' || e.type === 'diamond');
}

// Excalidraw copies the arrow ends but can omit their reverse links, or leave
// links to the original arrows on a copied shape. Only the ends define a binding.
function reconcileArrows(elements: readonly ExcalidrawElement[], editing: boolean) {
  const arrows = new Map<string, Set<string>>();
  for (const e of elements) {
    if (e.isDeleted || e.type !== 'arrow') continue;
    for (const end of [e.startBinding, e.endBinding]) {
      if (!end) continue;
      const ids = arrows.get(end.elementId) ?? new Set<string>();
      ids.add(e.id);
      arrows.set(end.elementId, ids);
    }
  }
  return elements.map(e => {
    if (!isShape(e)) return e;
    const missing = arrows.get(e.id);
    const existing = e.boundElements ?? [];
    const boundElements = existing.filter(b => b.type !== 'arrow' || missing?.delete(b.id));
    if (!missing?.size && boundElements.length === existing.length) return e;
    missing?.forEach(id => boundElements.push({ type: 'arrow', id }));
    // Loading a legacy scene must not advance versions or trigger autosave.
    return editing ? newElementWith(e, { boundElements }) : { ...e, boundElements };
  });
}

export function initialElements(elements: readonly ExcalidrawElement[]) {
  return reconcileArrows(elements, false);
}

export function onDuplicate(elements: readonly ExcalidrawElement[]) {
  return reconcileArrows(elements, true);
}

function includeArrows(elements: readonly ExcalidrawElement[], ids: Set<string>, erasing: boolean) {
  const shapes = new Set<string>();
  for (const e of elements) {
    if (!isShape(e)) continue;
    // Deleting a frame releases its children. Erasing the frame also erases its contents.
    const deletingFrame = e.frameId && ids.has(e.frameId);
    if (deletingFrame ? erasing : ids.has(e.id)) shapes.add(e.id);
  }
  for (const e of elements) {
    if (e.isDeleted || e.type !== 'arrow') continue;
    if ((e.startBinding && shapes.has(e.startBinding.elementId)) ||
        (e.endBinding && shapes.has(e.endBinding.elementId))) ids.add(e.id);
  }
}

// Called by the two native delete paths before Excalidraw commits the history entry.
export const canvasOptions = {
  tools: { image: false },
  deleteSelection(elements: readonly ExcalidrawElement[], state: AppState) {
    const ids = new Set(Object.keys(state.selectedElementIds));
    includeArrows(elements, ids, false);
    return { ...state, selectedElementIds: Object.fromEntries(Array.from(ids, id => [id, true])) };
  },
  erase(elements: readonly ExcalidrawElement[], ids: Set<string>) {
    includeArrows(elements, ids, true);
  },
};