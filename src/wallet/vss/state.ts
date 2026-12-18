/**
 * What a wallet knows about its VSS backup, and the upload that relies on it.
 *
 * The state is kept in the wallet directory, so a replacing restore swaps it
 * together with the wallet and a rollback brings it back. Native drops it
 * from every restored archive: only a VSS restore sets a known version, so a
 * local backup file never allows replacing the server copy.
 */

import { encodeBackupBlob } from './blob';
import type { VssBackupClient } from './client';
import { VssFailure } from './failure';

export interface VssTargetState {
  /** The server version this wallet last uploaded or restored. */
  version?: number;
  /**
   * Ids of uploads whose result is unknown, saved before each is sent. A
   * stored backup with one of them is our own, so a lost response does not
   * turn into a conflict with ourselves.
   */
  attempts: string[];
}

export interface VssState {
  /**
   * An upload was started and has not completed, or the wallet changed since
   * its last one (a file backup cleared rgb-lib's own flag).
   */
  pending: boolean;
  /**
   * Counts the marks of a due upload: an upload clears `pending` only if none
   * came after its archive was made.
   */
  revision: number;
  /** The error of the last failed upload; null after one that succeeded. */
  lastError: string | null;
  /** By `VssBackupClient.target`: server, store, key owner and key. */
  targets: Record<string, VssTargetState>;
}

/** Dropping the oldest can only lead to a conflict, never to an overwrite. */
const MAX_ATTEMPTS = 16;
const HEX_32 = /^[0-9a-f]{64}$/;

export function serializeVssState(state: VssState): string {
  return JSON.stringify(state);
}

/**
 * `null` is a wallet that never used VSS. A damaged state is read as one with
 * no known version and a backup due: an upload then only creates a backup,
 * and conflicts with an existing one.
 */
export function parseVssState(text: string | null): VssState {
  if (text === null)
    return { pending: false, revision: 0, lastError: null, targets: {} };
  const damaged: VssState = {
    pending: true,
    revision: 0,
    lastError: null,
    targets: {},
  };
  try {
    const value = JSON.parse(text) as Partial<VssState> | null;
    if (
      typeof value?.pending !== 'boolean' ||
      typeof value.targets !== 'object' ||
      value.targets === null ||
      // Both are absent in states written up to 1.0.0-beta.45.
      (value.revision !== undefined &&
        (!Number.isSafeInteger(value.revision) || value.revision < 0)) ||
      (value.lastError !== undefined &&
        value.lastError !== null &&
        typeof value.lastError !== 'string')
    )
      return damaged;
    const targets: Record<string, VssTargetState> = {};
    for (const [target, entry] of Object.entries(value.targets)) {
      const { version, attempts } = entry;
      if (
        !HEX_32.test(target) ||
        (version !== undefined &&
          (!Number.isSafeInteger(version) || version < 1)) ||
        !Array.isArray(attempts) ||
        !attempts.every((id) => typeof id === 'string' && HEX_32.test(id))
      )
        return damaged;
      targets[target] = { version, attempts };
    }
    return {
      pending: value.pending,
      revision: value.revision ?? 0,
      lastError: value.lastError ?? null,
      targets,
    };
  } catch {
    return damaged;
  }
}

/** The state of a wallet just restored from `target` at `version`. */
export function restoredVssState(target: string, version: number): VssState {
  return {
    pending: false,
    revision: 0,
    lastError: null,
    targets: { [target]: { version, attempts: [] } },
  };
}

/**
 * Uploads `archive` over the version this wallet knows, never over one it
 * only read from the server. `save` must store the state durably: the upload
 * is not sent unless it resolves. Returns the state to save afterwards; if
 * that save is lost, the next upload finds this one by its id.
 */
export async function uploadBackup(
  client: VssBackupClient,
  archive: Uint8Array,
  state: VssState,
  save: (state: VssState) => Promise<void>
): Promise<{ version: number; state: VssState }> {
  const { target } = client;
  const entry = state.targets[target];
  let known = entry?.version;
  let attempts = entry?.attempts ?? [];
  const withTarget = (pending: boolean, next: VssTargetState): VssState => ({
    ...state,
    pending,
    targets: { ...state.targets, [target]: next },
  });

  // Settle earlier uploads with an unknown result first.
  if (attempts.length > 0) {
    const stored = await client.read();
    if (stored?.id !== undefined && attempts.includes(stored.id)) {
      known = stored.version;
      attempts = [];
    } else if (stored && stored.version !== known) throw conflict(known);
  }

  const blob = encodeBackupBlob(
    archive,
    client.fingerprint,
    client.signingKey,
    client.random
  );
  attempts = [...attempts, blob.id].slice(-MAX_ATTEMPTS);
  await save(withTarget(true, { version: known, attempts }));

  let version: number;
  try {
    version = await client.write(blob.bytes, known);
  } catch (error) {
    if (!(error instanceof VssFailure) || error.kind !== 'conflict')
      throw error;
    const stored = await client.read();
    if (!stored && known !== undefined) {
      // The server lost the backup: create it again, as rgb-lib-wasm.
      version = await client.write(blob.bytes, undefined);
    } else if (stored?.id === blob.id) {
      // The HTTP stack sent the request twice; the first one was stored.
      version = stored.version;
    } else if (stored?.id !== undefined && attempts.includes(stored.id)) {
      // An earlier upload of ours arrived late.
      version = await client.write(blob.bytes, stored.version);
    } else throw conflict(known, error);
  }
  return { version, state: withTarget(false, { version, attempts: [] }) };
}

function conflict(known: number | undefined, cause?: unknown): VssFailure {
  return new VssFailure(
    'conflict',
    known === undefined
      ? 'The VSS server already has a backup that this wallet has not restored'
      : `The VSS backup changed since this wallet last uploaded or restored it (version ${known})`,
    cause
  );
}
