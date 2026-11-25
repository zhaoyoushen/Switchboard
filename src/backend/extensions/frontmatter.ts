const FIELD = /^([\w-]+):\s*(.*)$/;
const FENCE = '---';

const isIndented = (row: string) => /^\s+\S/.test(row);
const looksLikeField = (row: string) => /^\s*[\w-]+:\s/.test(row);
const squeeze = (value: string) => value.split(/\s+/).filter(Boolean).join(' ');

/**
 * Read the YAML block at the top of a SKILL.md into a flat name → value map.
 *
 * This is not a YAML parser. It understands what skill files actually contain: one-line values,
 * quoted values (possibly running over several lines), `>` / `|` blocks, and plain values continued
 * on indented lines. Everything is folded to a single line of text.
 */
export function frontmatter(source: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const rows = source.split(/\r?\n/);
  if (rows[0]?.trim() !== FENCE) return fields;

  const closing = rows.findIndex((row, n) => n > 0 && row.trim() === FENCE);
  const block = rows.slice(1, closing < 0 ? undefined : closing);
  let cursor = 0;

  /** Consume the following rows for as long as `wanted` accepts them. */
  const gather = (wanted: (row: string) => boolean): string[] => {
    const taken: string[] = [];
    while (cursor < block.length && wanted(block[cursor])) taken.push(block[cursor++].trim());
    return taken;
  };

  while (cursor < block.length) {
    const field = FIELD.exec(block[cursor++]);
    if (!field) continue;
    const name = field[1];
    let value = field[2].replace(/\s+#.*$/, '').trim(); // drop a trailing comment
    const lead = value.charAt(0);

    if (lead === '>' || lead === '|') {
      value = gather((row) => isIndented(row) || row.trim() === '').join(' ');
    } else if (lead === '"' || lead === "'") {
      value = unquote(value, lead, () => (cursor < block.length ? block[cursor++].trim() : null));
    } else {
      value = [value, ...gather((row) => isIndented(row) && !looksLikeField(row))].join(' ');
    }
    fields[name] = squeeze(value);
  }
  return fields;
}

/** Strip the quotes of a quoted scalar, pulling in further rows while the closing quote is missing. */
function unquote(first: string, quote: string, nextRow: () => string | null): string {
  const closed = (piece: string) => piece.endsWith(quote);
  const pieces = [first];
  if (!(first.length > 1 && closed(first) && !first.endsWith('\\' + quote))) {
    for (let row = nextRow(); row !== null; row = nextRow()) {
      pieces.push(row);
      if (closed(row)) break;
    }
  }
  let body = pieces.join(' ').slice(1);
  if (closed(body)) body = body.slice(0, -1);
  return body.replace(/\\(["'])/g, '$1');
}

export const isYes = (value: string | undefined) => /^(true|yes|1)$/i.test(value ?? '');
