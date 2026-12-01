/** A write was based on a revision that is no longer the stored one. */
export abstract class RevisionConflictError extends Error {
  constructor(
    message: string,
    readonly expected: number,
    readonly actual: number
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class DefinitionRevisionConflictError extends RevisionConflictError {
  constructor(expected: number, actual: number) {
    super(
      `Definition revision conflict: expected ${expected}, found ${actual}`,
      expected,
      actual
    );
  }
}

export class DescriptorRevisionConflictError extends RevisionConflictError {
  constructor(expected: number, actual: number) {
    super(
      `Descriptor revision conflict: expected ${expected}, found ${actual}`,
      expected,
      actual
    );
  }
}

export function assertDefinitionRevision(
  expected: number,
  actual: number | undefined
): void {
  const normalizedActual = actual ?? 1;
  if (expected !== normalizedActual) {
    throw new DefinitionRevisionConflictError(expected, normalizedActual);
  }
}

export function assertDescriptorRevision(
  expected: number,
  actual: number
): void {
  if (expected !== actual) {
    throw new DescriptorRevisionConflictError(expected, actual);
  }
}
