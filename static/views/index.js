// Entry point of the views. They live in a shadow root, so their styles and the
// app's styles cannot affect each other.
import { createCore } from './core.js';
import installSettings from './settings.js';
import deck from './v-deck.js';
import designer from './v-designer.js';
import office from './v-office.js';
import radial from './v-radial.js';
import tree from './v-tree.js';

const SHEETS = ['base', 'settings', 'v-deck', 'v-radial', 'v-tree', 'v-office', 'v-designer'];
const VIEWS = [deck, radial, designer, tree, office];

function stylesheet(name) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL(`./${name}.css`, import.meta.url).href;
  const done = new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = () => reject(new Error(`Stylesheet failed: ${name}`));
  });
  return { link, done };
}

export async function mount(host, actions, i18n) {
  const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
  const sheets = SHEETS.map(stylesheet);
  const root = document.createElement('div');
  root.className = 'av';
  root.hidden = true; // shown when the styles have arrived
  const header = document.createElement('header');
  header.className = 'top';
  const stage = document.createElement('div');
  stage.id = 'stage';
  const toastNode = document.createElement('div');
  toastNode.id = 'toast';
  toastNode.setAttribute('role', 'status');
  root.append(header, stage, toastNode);
  shadow.replaceChildren(...sheets.map((sheet) => sheet.link), root);
  await Promise.all(sheets.map((sheet) => sheet.done));
  root.hidden = false;

  // The app's one-key shortcuts must not fire while the user types in a view.
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' && !event.altKey && event.target.matches('input, textarea, select')) {
      event.stopPropagation();
    }
  });

  const AG = createCore({ root, header, stage, toastNode, actions, i18n });
  installSettings(AG, header);
  for (const view of VIEWS) view(AG);
  return { update: AG.update, setVisible: AG.setVisible };
}
