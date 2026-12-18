/** Shallow-recursive secret redaction shared by the audit writer and reader. */
const SECRET_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key/i;

/** Replaces values of secret-looking keys (recursively) with "[redacted]". */
export function redactMetadata(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactMetadata(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      SECRET_KEY.test(k) ? '[redacted]' : redactMetadata(v, depth + 1),
    ]),
  );
}
