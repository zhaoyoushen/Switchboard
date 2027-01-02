/** Look up an element that the page is known to contain. */
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`#${id} is missing from index.html`);
  return found as T;
}

type Child = Node | string | false | null | undefined;

interface Props {
  class?: string;
  text?: string;
  tip?: string;
  click?: (event: MouseEvent) => void;
}

/** Build an element: `make('span', { class: 'chip', text: 'off' })`, optionally with children. */
export function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.tip !== undefined) node.title = props.tip;
  if (props.click) (node as HTMLElement).addEventListener('click', props.click);
  for (const child of children) if (child) node.append(child);
  return node;
}

/** Show a dialog from its top: giving the focus to something further down may have scrolled it. */
export function showTop(dialog: HTMLDialogElement, focus?: HTMLElement) {
  if (!dialog.open) dialog.showModal();
  focus?.focus();
  for (const part of dialog.querySelectorAll('.scroll')) part.scrollTop = 0;
}

export function option(value: string, label: string): HTMLOptionElement {
  const node = document.createElement('option');
  node.value = value;
  node.textContent = label;
  return node;
}

/** Replace the options of a select, keeping the current choice when it still exists. */
export function fillSelect(select: HTMLSelectElement, options: HTMLOptionElement[], prefer?: string) {
  const wanted = prefer ?? select.value;
  select.replaceChildren(...options);
  if (options.some((o) => o.value === wanted)) select.value = wanted;
}

export function clamp(value: number, low: number, high: number, fallback: number): number {
  const rounded = Math.round(value);
  return Number.isFinite(rounded) && rounded !== 0 ? Math.min(high, Math.max(low, rounded)) : fallback;
}
