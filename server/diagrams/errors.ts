export class DiagramError extends Error {
  readonly status: number;
  readonly code: string;
  readonly current?: unknown;
  constructor(message: string, status = 422, code = 'INVALID_DIAGRAM', current?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.current = current;
  }
}

export function invalid(message = 'Invalid diagram data'): never {
  throw new DiagramError(message);
}
export function unavailable(): never {
  throw new DiagramError('Diagram not found', 404, 'NOT_FOUND');
}
export function forbidden(): never {
  throw new DiagramError('You do not have permission to modify this diagram', 403, 'FORBIDDEN');
}
export function mismatchedRequest(): never {
  throw new DiagramError('The same request ID was already used for a different operation', 409, 'IDEMPOTENCY_CONFLICT');
}
export function missingObject(rev?: number): never {
  const hint = rev && rev > 1 ? ' Open the previous revision from history.' : ' Please reload.';
  throw new DiagramError('Could not load saved data.' + hint, 503, 'DIAGRAM_DATA_MISSING');
}
export function tooLarge(): never {
  throw new DiagramError('File size exceeds the limit', 413, 'PAYLOAD_TOO_LARGE');
}
