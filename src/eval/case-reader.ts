// Reads one case file of the weekly model test field by field (ADR 0117). Every error names the case
// file and the field, never a value.

export class EvalCaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EvalCaseError";
  }
}

/** A full commit id. */
export const SHA = /^[0-9a-f]{40}$/;

export type Fields = Record<string, unknown>;

/** Reads one case file's fields; every error names the file and the field. */
export class CaseReader {
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  fail(at: string, problem: string): never {
    throw new EvalCaseError(`${this.file}: ${at} ${problem}`);
  }

  /** A mapping with any keys. */
  mapping(value: unknown, at: string): Fields {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      this.fail(at, "must be a mapping");
    }
    return value as Fields;
  }

  /** An object with exactly these required and optional fields. */
  object(
    value: unknown,
    at: string,
    required: string[],
    optional: string[] = [],
  ): Fields {
    const fields = this.mapping(value, at);
    for (const key of Object.keys(fields)) {
      if (!required.includes(key) && !optional.includes(key)) {
        this.fail(at === "" ? key : `${at}.${key}`, "is not a field of a case");
      }
    }
    for (const key of required) {
      if (!(key in fields)) this.fail(at === "" ? key : `${at}.${key}`, "is missing");
    }
    return fields;
  }

  text(value: unknown, at: string): string {
    if (typeof value !== "string" || value.trim() === "") this.fail(at, "must be text");
    return value;
  }

  matching(value: unknown, at: string, pattern: RegExp, what: string): string {
    if (typeof value !== "string" || !pattern.test(value))
      this.fail(at, `must be ${what}`);
    return value;
  }

  oneOf<T extends string>(value: unknown, at: string, allowed: readonly T[]): T {
    if (typeof value !== "string" || !allowed.includes(value as T)) {
      this.fail(at, `must be one of ${allowed.join(", ")}`);
    }
    return value as T;
  }

  wholeNumber(value: unknown, at: string, min: number): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
      this.fail(at, `must be a whole number of at least ${min}`);
    }
    return value;
  }

  flag(value: unknown, at: string): boolean {
    if (typeof value !== "boolean") this.fail(at, "must be true or false");
    return value;
  }

  list(value: unknown, at: string, min = 0): unknown[] {
    if (!Array.isArray(value) || value.length < min) {
      this.fail(at, min > 0 ? `must be a list of at least ${min}` : "must be a list");
    }
    return value;
  }

  texts(value: unknown, at: string, min = 0): string[] {
    return this.list(value, at, min).map((v, i) => this.text(v, `${at}[${i}]`));
  }

  /** A relative path inside a tree: no leading slash, no `.` or `..` part. */
  path(value: unknown, at: string): string {
    const path = this.text(value, at);
    if (
      path.startsWith("/") ||
      path.includes("\\") ||
      path.split("/").some((part) => part === "" || part === "." || part === "..")
    ) {
      this.fail(at, "must be a relative path");
    }
    return path;
  }

  optionalText(value: unknown, at: string): string | null {
    return value === undefined || value === null ? null : this.text(value, at);
  }

  sha(value: unknown, at: string): string | null {
    return value === null ? null : this.matching(value, at, SHA, "a full commit id");
  }
}
