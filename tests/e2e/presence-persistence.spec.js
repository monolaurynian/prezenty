'use strict';
/**
 * lib/presence.js: last-seen times survive a restart.
 *  - they are saved to user_last_seen, at most once a minute per person;
 *  - they are read back after a start (the table is created if missing), so a
 *    deploy does not turn everybody "offline" for an hour;
 *  - a database that is down never breaks a request, and is retried;
 *  - demo mode (no database) never touches it.
 * Pure: the database is a stand-in, the clock is faked.
 */
const path = require('path');
const { test, expect } = require('../fixtures');

const ROOT = path.join(__dirname, '..', '..');
const DB = require.resolve(path.join(ROOT, 'lib', 'db.js'));
const PRESENCE = require.resolve(path.join(ROOT, 'lib', 'presence.js'));
const realNow = Date.now;
const saved = {};

test.beforeAll(() => { saved.db = require.cache[DB]; saved.presence = require.cache[PRESENCE]; });
test.afterAll(() => {
    Date.now = realNow;
    if (saved.db) require.cache[DB] = saved.db; else delete require.cache[DB];
    if (saved.presence) require.cache[PRESENCE] = saved.presence; else delete require.cache[PRESENCE];
});
test.afterEach(() => { Date.now = realNow; });

const tick = () => new Promise(resolve => setImmediate(resolve));

/** A fresh presence module over a stand-in database. */
function load({ demo = false, rows = [], failLoad = false } = {}) {
    const calls = [];
    const state = { failLoad };
    delete require.cache[PRESENCE];
    require.cache[DB] = {
        id: DB, filename: DB, loaded: true,
        exports: {
            DEMO_MODE: demo,
            pool: {
                execute: async (sql, params) => {
                    calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
                    if (state.failLoad) throw new Error('database is down');
                    if (/^SELECT user_id, seen_at/.test(sql.trim())) return [rows];
                    return [{}];
                }
            }
        }
    };
    return { presence: require(PRESENCE), calls, state };
}

const request = userId => ({ session: { userId } });
const hit = (presence, userId) => new Promise(resolve => presence.presenceMiddleware(request(userId), {}, resolve));

test.describe('presence persistence', () => {
    test('after a start the saved times are read back: recent / offline, with lastSeen', async () => {
        const now = Date.parse('2026-11-12T12:00:00Z');
        Date.now = () => now;
        const rows = [
            { user_id: 5, seen_at: new Date(now - 30 * 60e3) },     // 30 min ago
            { user_id: 6, seen_at: new Date(now - 3 * 3600e3) },    // 3 h ago
            { user_id: 7, seen_at: new Date(now - 60e3) }           // 1 min ago
        ];
        const { presence, calls } = load({ rows });
        await hit(presence, 99);   // any request starts the one-time read
        await tick(); await tick();
        expect(calls[0].sql).toContain('CREATE TABLE IF NOT EXISTS user_last_seen');
        expect(calls[1].sql).toContain('SELECT user_id, seen_at FROM user_last_seen');
        expect(presence.getPresence(5)).toBe('recent');
        expect(presence.getPresence(6)).toBe('offline');
        expect(presence.getPresence(7)).toBe('online');
        const [five, six, nobody] = presence.withPresence([{ identified_by: 5 }, { identified_by: 6 }, { identified_by: 8 }]);
        expect(five).toMatchObject({ presence: 'recent', online: false, lastSeen: new Date(now - 30 * 60e3).toISOString() });
        expect(six).toMatchObject({ presence: 'offline', lastSeen: new Date(now - 3 * 3600e3).toISOString() });
        expect(nobody).toMatchObject({ presence: 'offline', lastSeen: null });
    });

    test('a request saves the time at most once a minute per person', async () => {
        let now = Date.parse('2026-11-12T12:00:00Z');
        Date.now = () => now;
        const { presence, calls } = load();
        await hit(presence, 5); await tick(); await tick();          // loads the table
        const writes = () => calls.filter(c => c.sql.startsWith('INSERT INTO user_last_seen'));
        await hit(presence, 5);
        expect(writes()).toHaveLength(1);
        expect(writes()[0].params[0]).toBe(5);
        now += 30e3; await hit(presence, 5);
        expect(writes()).toHaveLength(1);                            // same minute: no new write
        await hit(presence, 6);
        expect(writes()).toHaveLength(2);                            // another person: own clock
        now += 31e3; await hit(presence, 5);
        expect(writes()).toHaveLength(3);                            // a minute later: written again
    });

    test('a database that is down never breaks a request, and the read is retried', async () => {
        let now = Date.parse('2026-11-12T12:00:00Z');
        Date.now = () => now;
        const { presence, calls, state } = load({ failLoad: true });
        await hit(presence, 5); await tick(); await tick();          // load fails, request still completed
        expect(presence.getPresence(5)).toBe('online');              // memory still works
        const loadAttempts = () => calls.filter(c => c.sql.includes('CREATE TABLE')).length;
        expect(loadAttempts()).toBe(1);
        now += 5e3; await hit(presence, 5); await tick();
        expect(loadAttempts()).toBe(1);                              // too soon to retry
        state.failLoad = false;
        now += 31e3; await hit(presence, 5); await tick(); await tick();
        expect(loadAttempts()).toBe(2);                              // retried, and now it works
        await hit(presence, 5);
        expect(calls.some(c => c.sql.startsWith('INSERT INTO user_last_seen'))).toBe(true);
    });

    test('demo mode: memory only, the database is never touched', async () => {
        const { presence, calls } = load({ demo: true });
        await hit(presence, 5); await tick();
        expect(presence.getPresence(5)).toBe('online');
        expect(calls).toEqual([]);
    });
});
