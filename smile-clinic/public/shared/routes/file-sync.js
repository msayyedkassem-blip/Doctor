/**
 * Passing changes between devices as a file.
 *
 * A clinic with no computer has nothing for its phones to join: a phone's
 * address changes whenever it reconnects to Wi-Fi, and Android stops
 * background listeners to save battery, so one phone cannot reliably be the
 * server for another. This is the same exchange carried by hand — one device
 * writes what has changed, the file travels on WhatsApp or a cable or
 * Bluetooth, and the other merges it in.
 *
 * Merged, not replaced: the file goes through exactly the machinery a network
 * sync goes through, so the later edit wins, references are translated into
 * each device's own numbering, and two devices that both invented patient
 * P-0001 are settled rather than silently overwriting one another. Restoring
 * a backup replaces a device's records; this does not.
 */
import { q, update } from '../db.js';
import { json } from '../lib/http.js';
import { requirePermission } from '../lib/auth.js';
import { badRequest, forbidden } from '../lib/errors.js';
import { str } from '../lib/validate.js';
import { logAction } from '../lib/audit.js';
import { collectOutbox, applyChanges, syncState, saveSyncState } from '../lib/sync-core.js';

export const FORMAT = 'smile-clinic/changes';

/** Everything in one file, so nothing depends on it arriving in order. */
const MAX_CHANGES = 100_000;
const MAX_BYTES = 80_000_000;

/**
 * A device that already syncs over the network must not also sync by file.
 *
 * Its outbox is emptied as the server accepts each batch, so a file built
 * from it would be missing most of what the device has ever done — and the
 * records are already travelling anyway.
 */
function refuseIfJoined() {
  const state = syncState();
  if (state?.device_token) {
    throw forbidden('This device already syncs with a clinic over the network, '
      + 'so there is nothing to carry by hand. Use "Sync now".');
  }
  return state;
}

export default function register(router) {
  /** What the next file would carry, so the screen can say before it is made. */
  router.get('/api/sync/file/pending', async (ctx) => {
    requirePermission(ctx.user, 'sync:manage');
    const state = syncState();
    if (state?.device_token) {
      json(ctx.res, 200, { possible: false, reason: 'joined' });
      return;
    }
    const since = state?.last_exported_id || 0;
    const waiting = q.get(
      `SELECT COUNT(*) AS n FROM (
         SELECT table_name, row_uuid FROM sync_outbox
          GROUP BY table_name, row_uuid HAVING MAX(id) > ?)`, since).n;
    json(ctx.res, 200, {
      possible: true,
      changes: waiting,
      ever_sent: since > 0,
    });
  });

  /**
   * Builds the file.
   *
   * Everything since the last one, or everything there has ever been when
   * `all` is asked for — which is how a device that has lost a file, or a
   * phone being set up fresh, catches up in one go.
   */
  router.post('/api/sync/file/export', async (ctx) => {
    requirePermission(ctx.user, 'sync:manage');
    const state = refuseIfJoined();

    const everything = ctx.body.all === true || ctx.body.all === 'true';
    const since = everything ? 0 : (state?.last_exported_id || 0);
    const changes = collectOutbox(MAX_CHANGES, { sinceId: since, maxBytes: MAX_BYTES });

    if (!changes.length) {
      throw badRequest('Nothing has changed on this device since the last file.');
    }

    // Where this file reaches, so the next one starts after it.
    const reached = Math.max(...changes.map((c) => c.outbox_id));
    saveSyncState({ last_exported_id: reached });
    logAction(ctx.user, 'sync_file_made', 'sync', null,
      { changes: changes.length, everything });

    json(ctx.res, 200, {
      format: FORMAT,
      version: 1,
      made_at: new Date().toISOString(),
      // So the other device can name where it came from, and settle a clash
      // in that device's numbering rather than its own.
      from: {
        device_code: state?.device_code || '',
        clinic: q.get("SELECT value FROM settings WHERE key = 'clinic_name'")?.value || '',
      },
      changes: changes.map(({ outbox_id, ...rest }) => rest),
    });
  });

  /** Merges a file another device made. */
  router.post('/api/sync/file/import', async (ctx) => {
    requirePermission(ctx.user, 'sync:manage');
    refuseIfJoined();

    const bundle = ctx.body.bundle;
    if (!bundle || typeof bundle !== 'object') throw badRequest('No file was sent');
    if (bundle.format !== FORMAT) {
      throw badRequest('That file is not a set of changes from Smile Clinic.');
    }
    if (!Array.isArray(bundle.changes)) throw badRequest('That file carries no changes.');
    if (bundle.changes.length > MAX_CHANGES) throw badRequest('That file is too large.');

    const letter = str(bundle.from || {}, 'device_code', { max: 8 }) || '';
    const outcome = applyChanges(bundle.changes, {
      // The arriving records keep their own numbering where one has to move,
      // so a renumbered file still reads like the device that sent it.
      preferLocal: true,
      letter,
      reportDeferred: true,
    });

    logAction(ctx.user, 'sync_file_merged', 'sync', null, {
      applied: outcome.applied, deleted: outcome.deleted,
      conflicts: outcome.conflicts.length, renumbered: outcome.renumbered.length,
    });

    json(ctx.res, 200, {
      applied: outcome.applied,
      deleted: outcome.deleted,
      renumbered: outcome.renumbered.length,
      incomplete: outcome.orphaned.length,
      unresolved: outcome.conflicts.length + outcome.deferred.length,
      from: bundle.from?.clinic || '',
      made_at: bundle.made_at || null,
    });
  });
}
