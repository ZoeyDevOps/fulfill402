/**
 * Canonical JSON for report bytes: compact, object keys sorted by UTF-16 code unit, integers only
 * (safe integers or bigint), no trailing newline. The same value always yields the same text.
 */
export type CanonicalValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

export class CanonicalJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanonicalJsonError";
  }
}

export function canonicalJson(value: CanonicalValue): string {
  return serialize(value, "value", 0);
}

function serialize(value: unknown, path: string, depth: number): string {
  if (depth > 16) throw new CanonicalJsonError(`${path}: nested too deeply`);
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "bigint":
      return value.toString();
    case "number":
      if (!Number.isSafeInteger(value)) throw new CanonicalJsonError(`${path}: only safe integers are allowed`);
      return Object.is(value, -0) ? "0" : String(value);
    case "string":
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((item, index) => serialize(item, `${path}[${index}]`, depth + 1)).join(",")}]`;
      }
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) throw new CanonicalJsonError(`${path}: not a plain object`);
      const keys = Object.keys(value).sort();
      const members = keys.map(key => {
        const member = (value as Record<string, unknown>)[key];
        if (member === undefined) throw new CanonicalJsonError(`${path}.${key}: undefined is not allowed`);
        return `${JSON.stringify(key)}:${serialize(member, `${path}.${key}`, depth + 1)}`;
      });
      return `{${members.join(",")}}`;
    }
    default:
      throw new CanonicalJsonError(`${path}: ${typeof value} is not allowed`);
  }
}
