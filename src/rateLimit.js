import { fail } from './errors.js';

// Counted in memory for the one server process that owns the database. Restarting clears the counts.
const LIMITS = {
  login: { max: 10, minutes: 15, message: 'Too many failed sign-ins.' },
  signup: { max: 10, minutes: 60, message: 'Too many new accounts from here.' },
  upload: { max: 60, minutes: 1, message: 'Too many uploads at once.' },
  import: { max: 20, minutes: 10, message: 'Too many imports at once.' },
  export: { max: 30, minutes: 5, message: 'Too many exports at once.' }
};

export function createLimiter({ now = Date.now, limits = LIMITS } = {}) {
  const hits = new Map();

  const recent = (id, minutes) => {
    const list = (hits.get(id) || []).filter((t) => t > now() - minutes * 60000);
    if (list.length > 0) hits.set(id, list);
    else hits.delete(id);
    return list;
  };

  /** Throws a 429 once the limit is reached. With `count` false it only checks. */
  function hit(name, key, { count = true } = {}) {
    const { max, minutes, message } = limits[name];
    const id = `${name}:${key}`;
    const list = recent(id, minutes);
    if (list.length >= max) {
      const wait = Math.max(1, Math.ceil((list[0] + minutes * 60000 - now()) / 1000));
      fail(`${message} Try again in ${wait < 90 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.`, 429, 'RATE_LIMITED', { details: { retry_after: wait } });
    }
    if (!count) return;
    hits.set(id, [...list, now()]);
    if (hits.size > 10000) for (const old of hits.keys()) recent(old, 60);
  }

  return { hit, check: (name, key) => hit(name, key, { count: false }), clear: (name, key) => hits.delete(`${name}:${key}`) };
}
