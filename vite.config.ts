import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Excalidraw 0.18.1 commits history before onChange. Patch the native commands
// in memory where they update bindings and record undo steps.
// Both the dev optimizer and production build must recognize the pinned package.
const excalidrawCanvas = {
  // Change the plugin name with the hooks to invalidate the dev prebundle.
  name: 'karman-excalidraw-0.18.1-history',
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
          for (const id of [arrow.id, arrow.startBinding?.elementId, arrow.endBinding?.elementId]) {
            if (!id) continue;
            layout.delete(id);
            for (const link of ${scene}.get(id)?.boundElements ?? []) {
              if (link.type === "text") layout.delete(link.id);
            }
          }
        }
        ${change}.redrawTextBoundingBoxes(${scene},layout)`);
      replace(`${change}.redrawBoundArrows(${args})`, `${change}.redrawBoundArrows(${scene},layout)`);
      return code;
    }
    if (entry[2] !== 'index') return;
    if (!code.includes(`./${core}.js`)) throw Error(error);

    // Pointer-up has applied both endpoint commands. Keep the selection, but
    // don't let the next pointer-down replay those commands over an Undo.
    const selection = prod ? '...b,selectedPointsIndices:null'
      : '...linearElementEditor,\n                selectedPointsIndices: null';
    replace(selection, selection + ',startBindingElement:"keep",endBindingElement:"keep"');

    // A held key produces many moves. Record one step on release, only if the
    // editor actually moved a selection (not a caret or a flowchart cursor).
    const key = prod ? 't.key' : 'event.key';
    const loop = prod ? 'a.forEach(p=>{' : 'selectedElements.forEach((element) => {';
    const move = prod ? 'P(p,{x:p.x+m,y:p.y+d},!1),' : '\n            mutateElement(';
    replace(loop + move, `${loop}this.karmanNudgeKey = ${key};${move}`);
    const release = prod ? 'an(t.key)&&(' : 'if (isArrowKey(event.key)) {';
    const bind = prod ? 'cn(this.scene.getSelectedElements(this.state).filter(he),'
      : '\n        bindOrUnbindLinearElements(';
    const capture = `this.karmanNudgeKey === ${key} &&
      (this.karmanNudgeKey = null, this.store.shouldCaptureIncrement())`;
    replace(release + bind, release + capture + (prod ? ',' : ';') + bind);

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