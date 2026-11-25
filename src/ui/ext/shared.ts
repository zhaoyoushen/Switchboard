import type { Cli } from '../../common/model';

export const CLI_LABEL: Record<Cli, string> = { claude: 'Claude', codex: 'Codex' };

export interface Page {
  draw(): void;
  /** The search text changed. */
  searched?(): void;
}

/** Case-insensitive "does any of these contain the search text". */
export function matches(query: string, ...fields: (string | undefined)[]): boolean {
  return query === '' || fields.some((field) => field?.toLowerCase().includes(query));
}

/** A description that shows two lines and unfolds when clicked. */
export function foldedText(text: string): HTMLElement {
  const node = document.createElement('div');
  node.className = 'row-text';
  node.textContent = text || '—';
  node.title = text;
  node.addEventListener('click', () => node.classList.toggle('open'));
  return node;
}
