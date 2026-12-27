import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Excalidraw 0.18.1 commits history before onChange. Extend the native delete and eraser
// commands in memory, before they collect captions, repair bindings and record a single undo.
// Both the dev optimizer and production build must recognize the pinned package.
const excalidrawCanvas = {
  name: 'karman-excalidraw-0.18.1-bindings',
  transform(code: string, id: string) {
    const entry = id.replaceAll('\\', '/').match(/\/@excalidraw\/excalidraw\/dist\/(dev|prod)\/([^/]+)\.js$/);
    if (!entry) return;
    const prod = entry[1] === 'prod';
    const core = prod ? 'chunk-K2UTITRG' : 'chunk-4FTI6OG3';
    const error = 'Review the Excalidraw canvas hooks before upgrading the editor';
    function replace(anchor: string, replacement: string) {
      if (!code.includes(anchor) || code.indexOf(anchor) !== code.lastIndexOf(anchor)) {
        throw Error(error);
      }
      code = code.replace(anchor, replacement);
    }

    // Local history already contains the geometry. Exclude just the restored
    // connectors, captions and endpoints from the second layout pass. Keep the
    // complete change for binding repair and stacking order.
    if (entry[2] === core) {
      const change = prod ? 'Ue' : '_ElementsChange';
      const scene = prod ? 'r' : 'nextElements';
      const changed = prod ? 'o' : 'changedElements';
      const args = prod ? 'r,o' : 'nextElements, changedElements';
      replace(`${change}.redrawTextBoundingBoxes(${args})`, `
        const layout = new Map(${changed});
        for (const arrow of ${changed}.values()) {
          if (arrow.type !== "arrow") continue;
          layout.delete(arrow.id);
          layout.delete(arrow.startBinding?.elementId);
          layout.delete(arrow.endBinding?.elementId);
          for (const label of arrow.boundElements ?? []) layout.delete(label.id);
        }
        ${change}.redrawTextBoundingBoxes(${scene},layout)`);
      replace(`${change}.redrawBoundArrows(${args})`, `${change}.redrawBoundArrows(${scene},layout)`);
      return code;
    }
    if (entry[2] !== 'index') return;
    if (!code.includes(`./${core}.js`)) throw Error(error);

    const erase = 'this.props.UIOptions.erase(this.scene.getNonDeletedElements(),this.elementsPendingErasure);';
    const removed = 'e=>e.isDeleted && this.scene.getNonDeletedElementsMap().has(e.id)';
    // Cut delegates to Delete after copying only the selection. Mark that call via the
    // unused formData argument so both the menu and keyboard keep native Cut semantics.
    if (prod) {
      replace('_a.perform(e,o,null,r)', '_a.perform(e,o,"cut",r)');
      replace('=oC(e,o,r);return fs(n,', '=oC(e,t==="cut"?o:r.props.UIOptions.deleteSelection(e,o),r);return fs(n,');
      replace('"eraseElements",()=>{', '"eraseElements",()=>{' + erase);
      replace('this.elementsPendingErasure=new Set,t&&(',
        `this.elementsPendingErasure=new Set,t&&(fs(r,r.filter(${removed})),`);
    } else {
      replace('actionDeleteSelected.perform(elements, appState, null, app)',
        'actionDeleteSelected.perform(elements, appState, "cut", app)');
      replace('= deleteSelectedElements(elements, appState, app);',
        '= deleteSelectedElements(elements, formData==="cut"?appState:' +
        'app.props.UIOptions.deleteSelection(elements,appState), app);');
      replace('"eraseElements", () => {', '"eraseElements", () => {' + erase);
      replace('if (didChange) {\n        this.store.shouldCaptureIncrement();',
        `if (didChange) { fixBindingsAfterDeletion(elements,elements.filter(${removed}));` +
        'this.store.shouldCaptureIncrement();');
    }
    return code;
  },
};

export default defineConfig({
  plugins: [react(), excalidrawCanvas],
  optimizeDeps: { rolldownOptions: { plugins: [excalidrawCanvas] } },
  test: {
    include: ['src/**/*.test.ts'],
    allowOnly: !process.env.CI,
  },
});