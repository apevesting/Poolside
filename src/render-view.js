import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

const roots = new WeakMap();

// Existing wallet and market handlers bind to the rendered controls immediately.
export function renderView(element, view) {
  let root = roots.get(element);
  if (!root) {
    root = createRoot(element);
    roots.set(element, root);
  }
  flushSync(() => root.render(view));
}
