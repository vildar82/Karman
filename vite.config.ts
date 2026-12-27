import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Excalidraw 0.18.1 commits history before onChange. Extend the native delete and eraser
// commands in memory, before they collect captions, repair bindings and record a single undo.
// Both the dev optimizer and production build must recognize the pinned package.
const excalidrawDeletion = {
  name: 'karman-excalidraw-0.18.1-deletion',
  transform(code: string, id: string) {
    const entry = id.replaceAll('\\', '/').match(/\/@excalidraw\/excalidraw\/dist\/(dev|prod)\/index\.js$/);
    if (!entry) return;
    function replace(anchor: string, replacement: string) {
      if (!code.includes(anchor) || code.indexOf(anchor) !== code.lastIndexOf(anchor)) {
        throw Error('Review the Excalidraw deletion hooks before upgrading the editor');
      }
      code = code.replace(anchor, replacement);
    }

    const erase = 'this.props.UIOptions.erase(this.scene.getNonDeletedElements(),this.elementsPendingErasure);';
    const removed = 'e=>e.isDeleted && this.scene.getNonDeletedElementsMap().has(e.id)';
    if (entry[1] === 'prod') {
      replace('=oC(e,o,r);return fs(n,', '=oC(e,r.props.UIOptions.deleteSelection(e,o),r);return fs(n,');
      replace('"eraseElements",()=>{', '"eraseElements",()=>{' + erase);
      replace('this.elementsPendingErasure=new Set,t&&(',
        `this.elementsPendingErasure=new Set,t&&(fs(r,r.filter(${removed})),`);
    } else {
      replace('= deleteSelectedElements(elements, appState, app);',
        '= deleteSelectedElements(elements, app.props.UIOptions.deleteSelection(elements,appState), app);');
      replace('"eraseElements", () => {', '"eraseElements", () => {' + erase);
      replace('if (didChange) {\n        this.store.shouldCaptureIncrement();',
        `if (didChange) { fixBindingsAfterDeletion(elements,elements.filter(${removed}));` +
        'this.store.shouldCaptureIncrement();');
    }
    return code;
  },
};

export default defineConfig({
  plugins: [react(), excalidrawDeletion],
  optimizeDeps: { rolldownOptions: { plugins: [excalidrawDeletion] } },
  test: {
    include: ['src/**/*.test.ts'],
    allowOnly: !process.env.CI,
  },
});