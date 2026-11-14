// Moved verbatim from server.js (Phase 2 split)
const { DEMO_MODE, pool } = require('./db');
const log = require('./log');

// ===== Presence tracking =====
// Every authenticated request refreshes the user's last-seen time (in memory).
//   seen within 5 min -> 'online'  (green dot)
//   seen within 1 h   -> 'recent'  (yellow dot)
//   otherwise         -> 'offline' (red dot)
// So that a deploy / restart does not turn everybody "offline" for an hour,
// the last-seen time is also saved to the user_last_seen table, at most once
// a minute per person, and read back after a start. The database is on the
// same machine (Oracle VM), so this is one tiny write a minute per active
// person. Demo mode (no database) stays in memory only.
const userLastSeen = new Map();      // userId -> ms
const lastPersisted = new Map();     // userId -> ms of the last write
const ONLINE_WINDOW_MS = 5 * 60 * 1000;   // seen within 5 min = online
const RECENT_WINDOW_MS = 60 * 60 * 1000;  // seen within 1 h = recently active
const PERSIST_EVERY_MS = 60 * 1000;
const RETRY_LOAD_MS = 30 * 1000;

let loaded = false;
let loading = false;
let retryLoadAt = 0;
let warned = false;

function warnOnce(message, err) {
    if (warned) return;
    warned = true;
    console.error(message, err && err.message);
}

async function loadPersisted() {
    await pool.execute(`
        CREATE TABLE IF NOT EXISTS user_last_seen (
            user_id INT NOT NULL PRIMARY KEY,
            seen_at DATETIME(3) NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    `);
    const [rows] = await pool.execute('SELECT user_id, seen_at FROM user_last_seen');
    rows.forEach(row => {
        const id = Number(row.user_id);
        const time = new Date(row.seen_at).getTime();
        // Whatever this process already saw is newer than what the table says
        if (!Number.isNaN(time) && !(userLastSeen.get(id) >= time)) userLastSeen.set(id, time);
    });
}

// Starts (or retries) the one-time read of the table. Never blocks a request.
function ensureLoaded() {
    if (DEMO_MODE || loaded || loading || Date.now() < retryLoadAt) return;
    loading = true;
    loadPersisted()
        .then(() => { loaded = true; })
        .catch(err => {
            retryLoadAt = Date.now() + RETRY_LOAD_MS;
            warnOnce('[PRESENCE] could not read last-seen times (will retry):', err);
        })
        .then(() => { loading = false; });
}

function persist(userId, now) {
    if (DEMO_MODE || !loaded) return;
    if (now - (lastPersisted.get(userId) || 0) < PERSIST_EVERY_MS) return;
    lastPersisted.set(userId, now);
    pool.execute(
        'INSERT INTO user_last_seen (user_id, seen_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE seen_at = VALUES(seen_at)',
        [userId, new Date(now)]
    ).catch(err => {
        lastPersisted.delete(userId);   // try again on the next request
        warnOnce('[PRESENCE] could not save last-seen time:', err);
        log.debug('[PRESENCE] save failed:', err.message);
    });
}

function touch(userId, now) {
    const id = Number(userId);
    const time = now || Date.now();
    userLastSeen.set(id, time);
    persist(id, time);
}

const presenceMiddleware = (req, res, next) => {
    ensureLoaded();
    if (req.session && req.session.userId) touch(req.session.userId);
    next();
};

function getLastSeen(userId) {
    if (!userId) return null;
    const seen = userLastSeen.get(Number(userId));
    return seen ? new Date(seen).toISOString() : null;
}

function getPresence(userId) {
    if (!userId) return 'offline';
    const seen = userLastSeen.get(Number(userId));
    if (!seen) return 'offline';
    const age = Date.now() - seen;
    if (age < ONLINE_WINDOW_MS) return 'online';
    if (age < RECENT_WINDOW_MS) return 'recent';
    return 'offline';
}

function isUserOnline(userId) {
    return getPresence(userId) === 'online';
}

// Presence is computed at response time (never cached) so the dots
// stay fresh even when recipient data comes from a cache.
// `online` stays a boolean (green dot only); `presence` has all three states;
// `lastSeen` (ISO time or null) lets the page say "ostatnio 2 godz. temu".
function withPresence(recipients) {
    return (recipients || []).map(r => {
        const presence = getPresence(r.identified_by);
        return { ...r, online: presence === 'online', presence, lastSeen: getLastSeen(r.identified_by) };
    });
}

module.exports = {
    presenceMiddleware, isUserOnline, getPresence, getLastSeen, withPresence,
    ONLINE_WINDOW_MS, RECENT_WINDOW_MS
};
