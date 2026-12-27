import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { AppState } from '@excalidraw/excalidraw/types';

function includeArrows(elements: readonly ExcalidrawElement[], ids: Set<string>, erasing: boolean) {
  const shapes = new Set<string>();
  for (const e of elements) {
    if (e.isDeleted || (e.type !== 'rectangle' && e.type !== 'ellipse' && e.type !== 'diamond')) continue;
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