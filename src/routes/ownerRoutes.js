import { ownerToday } from '../clock.js';
import { fail, positiveId } from '../errors.js';
import { readJsonBody, sendJson } from '../http.js';
import { checkOwner } from '../auth.js';
import { operationKey, runOperation } from '../services/operations.js';

/**
 * Returns `route(method, path, handle, options)` for signed-in owners working on their own records.
 *
 *  - Reads run with the database switched to read-only, so opening a page can never save anything.
 *  - Writes run in one database transaction with their Idempotency-Key receipt.
 *
 * `handle` gets { db, owner, user, today, params, body, query, prepared, afterCommit } and returns the
 * JSON to send, or throws an AppError. Options:
 *  - status: the success status (default 201 for POST, 200 otherwise)
 *  - keyRequired: false where the record is not financial and an older client may save without a key
 *  - maxBytes: request size limit
 *  - prepare: async work to do before the database transaction, such as decoding an image
 *  - respond: takes over sending the answer (files and downloads)
 *  - limit: the name of the rate limit that applies
 */
export function ownerRoutes(router, base, defaults = {}) {
  return (method, path, handle, options = {}) => {
    const { status = method === 'POST' ? 201 : 200, keyRequired = true, maxBytes, prepare, respond, limit } = { ...defaults, ...options };
    const operation = `${method} ${base}${path}`;

    router.add(method, `${base}${path}`, async (ctx) => {
      checkOwner(ctx);
      const params = {};
      for (const [name, raw] of Object.entries(ctx.params)) {
        params[name] = name === 'key' ? raw : positiveId(raw) || fail('That record was not found.', 404);
      }
      const { db, user } = ctx;
      const scope = {
        db, user, owner: user.id, today: ownerToday(db, user.id), params, id: params.id, query: ctx.query,
        body: {}, uploadsDir: ctx.uploadsDir, req: ctx.req, afterCommit: []
      };

      if (limit) ctx.limiter.hit(limit, `${user.id}`);
      if (method === 'GET') {
        db.exec('PRAGMA query_only = ON;');
        let result;
        try {
          result = handle(scope);
        } finally {
          db.exec('PRAGMA query_only = OFF;');
        }
        return respond ? respond(ctx, result) : sendJson(ctx.res, status, result);
      }

      const key = operationKey(ctx.req, keyRequired);
      const body = await readJsonBody(ctx.req, maxBytes);
      scope.body = body && typeof body === 'object' && !Array.isArray(body) ? body : fail('Send the details as a JSON object.');
      scope.key = key;
      const saved = { ownerId: user.id, operation, key, payload: { params, body: scope.body }, status };
      if (prepare) scope.prepared = await prepare(scope, saved);
      let answer;
      try {
        answer = runOperation(db, saved, () => handle(scope));
      } catch (err) {
        await scope.prepared?.discard?.();
        throw err;
      }
      if (answer.replayed) await scope.prepared?.discard?.();
      else for (const task of scope.afterCommit) task();
      return sendJson(ctx.res, answer.status, answer.result, answer.replayed ? { 'Idempotent-Replay': 'true' } : {});
    });
  };
}
