/**
 * Answering another phone over the clinic Wi-Fi.
 *
 * A phone cannot be joined to by accident: nothing listens until somebody
 * turns this on. When they do, the Android app opens a socket and hands each
 * request here, this runs it against the records inside this phone, and hands
 * the answer back. The socket is the only part written in Java; everything
 * that decides anything is here, where it can be tested.
 *
 * Only the handful of endpoints a joining device actually calls are served.
 * The rest of the app — every patient, every invoice, the settings — is not
 * reachable from the network at all, so turning this on exposes the sync
 * conversation and nothing else.
 */
import { localRequest } from './client.js';

/** The whole of what another device may ask for. */
const SERVED = new Set([
  '/api/health',
  '/api/sync/register',
  '/api/sync/pull',
  '/api/sync/push',
]);

/**
 * The joining phone's page comes from inside its own app, so every one of
 * these is a cross-origin request and the browser will not send it without
 * being told that is allowed.
 */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, X-Clinic-Request',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Max-Age': '600',
};

const reply = (status, body) => ({
  status,
  headers: { 'Content-Type': 'application/json', ...CORS },
  body: JSON.stringify(body),
});

/**
 * One request from another device.
 *
 * Never throws: whatever happens, the device on the other end gets an answer
 * it can act on rather than a socket that closes silently.
 */
export async function serveRequest(request) {
  const method = String(request?.method || 'GET').toUpperCase();
  const path = String(request?.path || '').split('?')[0];

  // The browser asks permission before sending the real request.
  if (method === 'OPTIONS') {
    return { status: SERVED.has(path) ? 204 : 405, headers: { ...CORS }, body: '' };
  }

  if (!SERVED.has(path)) {
    return reply(404, { error: 'This device only answers sync requests.' });
  }
  if (path !== '/api/health' && method !== 'POST') {
    return reply(405, { error: 'That has to be a POST.' });
  }

  let body = {};
  if (request?.body) {
    try {
      body = typeof request.body === 'string' ? JSON.parse(request.body) : request.body;
    } catch {
      return reply(400, { error: 'That request was not readable.' });
    }
  }

  try {
    const res = await localRequest(method, path, method === 'POST' ? body : undefined);
    return {
      status: res.status,
      headers: { 'Content-Type': 'application/json', ...CORS },
      body: await res.text(),
    };
  } catch (err) {
    return reply(500, { error: err?.message || 'This device could not answer that.' });
  }
}

/**
 * Hands the Android app a way in.
 *
 * It calls `__clinicServe` with a request and an id, and the answer comes
 * back through the bridge it installed. A plain promise would not do: the
 * two sides are different languages and the only thing that crosses between
 * them is a string.
 */
export function installServeBridge(respond) {
  // Four plain values, not one object: the Android side then needs no JSON
  // parser of its own between the page's answer and the wire.
  const answer = respond || ((id, result) => globalThis.SmileClinicServer?.respond(
    id, result.status, result.headers['Content-Type'] || 'application/json', result.body));

  globalThis.__clinicServe = async (id, requestJson) => {
    let result;
    try {
      result = await serveRequest(JSON.parse(requestJson));
    } catch (err) {
      result = reply(500, { error: err?.message || 'unreadable request' });
    }
    answer(id, result);
  };
  return globalThis.__clinicServe;
}

/**
 * The Android app's half, if this is running inside it.
 *
 * `null` everywhere else — in a browser, on the clinic computer, or in an
 * older build of the app — so a screen can simply not offer this rather than
 * offer it and fail.
 */
export function phoneServer() {
  const bridge = globalThis.SmileClinicServer;
  if (!bridge || typeof bridge.start !== 'function') return null;
  return {
    start: () => bridge.start() === true,
    stop: () => bridge.stop(),
    running: () => bridge.running() === true,
    address: () => String(bridge.address() || ''),
    problem: () => String(bridge.problem?.() || ''),
    served: () => Number(bridge.served?.() || 0),
  };
}
