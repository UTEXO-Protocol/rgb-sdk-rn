export type VssFailureKind =
  | 'notFound'
  | 'conflict'
  | 'auth'
  | 'invalidRequest'
  | 'server'
  | 'network'
  | 'invalidResponse'
  | 'invalidBackup'
  | 'unsupportedVersion'
  | 'fingerprintMismatch';

/** A VSS failure; the engine maps `kind` to its public error code. */
export class VssFailure extends Error {
  constructor(
    readonly kind: VssFailureKind,
    message: string,
    readonly cause?: unknown
  ) {
    super(message);
    this.name = 'VssFailure';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
