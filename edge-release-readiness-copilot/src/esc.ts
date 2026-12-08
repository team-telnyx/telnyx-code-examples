/** Escape text for HTML bodies and attribute values. */
const AMP = String.fromCharCode(38); // the & character

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === AMP ? AMP + "amp;" : c === "<" ? AMP + "lt;" : c === ">" ? AMP + "gt;" : c === '"' ? AMP + "quot;" : AMP + "#39;",
  );
}
