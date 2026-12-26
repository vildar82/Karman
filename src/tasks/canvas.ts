import { useEffect, useState } from 'react';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';

type CanvasItem = { id: string; type: string; isDeleted?: boolean; containerId?: string | null;
  originalText?: string; text?: string };

export function selectedFragment(elements: readonly CanvasItem[], selected: Record<string, boolean>) {
  const active = elements.filter(e => !e.isDeleted);
  const labels = active.filter(e =>
    e.type === 'text' && (selected[e.id] || (e.containerId && selected[e.containerId])));
  const title = labels.map(e => e.originalText || e.text).join(' ')
    .replace(/\s+/g, ' ').trim().slice(0, 200);
  const element = labels[0]?.id ?? active.find(e => selected[e.id])?.id;
  return { element, title };
}

export function useCanvasTasks(elements: readonly ExcalidrawElement[], anchor?: string) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI>();
  const [missing, setMissing] = useState(false);

  function focus(id?: string) {
    const target = api?.getSceneElements().find(e => e.id === id && !e.isDeleted);
    setMissing(!!id && !target);
    if (api && target) {
      api.scrollToContent(target);
      api.updateScene({ appState: { selectedElementIds: { [target.id]: true } } });
    }
  }

  useEffect(() => {
    if (!api || !anchor) return;
    const frame = requestAnimationFrame(() => focus(anchor));
    return () => cancelAnimationFrame(frame);
  }, [api, anchor, elements]);

  function selection() {
    return api ? selectedFragment(api.getSceneElements(), api.getAppState().selectedElementIds) : { title: '' };
  }

  return { setApi, selection, focus, missing, dismiss: () => setMissing(false) };
}