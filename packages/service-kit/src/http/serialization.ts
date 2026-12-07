/**
 * JSON-safe serialization of response payloads.
 *
 * Money and counters are stored as Prisma `BigInt` (ADR-0008) but the API contract exposes them as JSON
 * numbers (docs/API-CONTRACTS.md §1 "Money"). `bigint` values are converted to `number` when they are
 * within ±Number.MAX_SAFE_INTEGER; anything larger is a server bug and fails loudly instead of silently
 * losing precision. `Date` → ISO string (as JSON.stringify would), other values are copied structurally.
 */
export class UnsafeIntegerSerializationError extends Error {
  constructor(readonly path: string) {
    super(`bigint at "${path}" exceeds Number.MAX_SAFE_INTEGER and cannot be serialized as a JSON number`);
    this.name = 'UnsafeIntegerSerializationError';
  }
}

const MAX = BigInt(Number.MAX_SAFE_INTEGER);
const MIN = -MAX;

export function bigintToSafeNumber(value: bigint, path = '$'): number {
  if (value > MAX || value < MIN) throw new UnsafeIntegerSerializationError(path);
  return Number(value);
}

export function toJsonSafe(value: unknown, path = '$', seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'bigint') return bigintToSafeNumber(value, path);
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value.toString('base64');
  if (seen.has(value)) throw new TypeError(`circular structure at "${path}"`);
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item, i) => toJsonSafe(item, `${path}[${i}]`, seen));
    const maybeJson = value as { toJSON?: () => unknown };
    if (typeof maybeJson.toJSON === 'function') return toJsonSafe(maybeJson.toJSON(), path, seen);
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') continue;
      out[key] = toJsonSafe(item, `${path}.${key}`, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}
