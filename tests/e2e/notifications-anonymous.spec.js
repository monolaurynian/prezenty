'use strict';
/**
 * A present sent through the public form by somebody who is not signed in has
 * no user id (actor 0). notifications.actor_id is a foreign key to users, so
 * the insert used to FAIL (the push still went out): the present was in the
 * push but never in the notification list.
 *
 * Now such a notification is stored with the RECEIVER as its actor and flagged
 * data.anonymous, and the list API shows no actor name for it.
 * Pure: the database is a stand-in.
 */
const path = require('path');
const { test, expect } = require('../fixtures');

const ROOT = path.join(__dirname, '..', '..');
const DB = require.resolve(path.join(ROOT, 'lib', 'db.js'));
const NOTIFICATIONS = require.resolve(path.join(ROOT, 'lib', 'notifications.js'));
const saved = {};

test.beforeAll(() => { saved.db = require.cache[DB]; saved.notifications = require.cache[NOTIFICATIONS]; });
test.afterAll(() => {
    if (saved.db) require.cache[DB] = saved.db; else delete require.cache[DB];
    if (saved.notifications) require.cache[NOTIFICATIONS] = saved.notifications; else delete require.cache[NOTIFICATIONS];
});

function load(users) {
    const inserts = [];
    delete require.cache[NOTIFICATIONS];
    require.cache[DB] = {
        id: DB, filename: DB, loaded: true,
        exports: {
            DEMO_MODE: false,
            pool: {
                execute: async (sql, params) => {
                    const text = sql.replace(/\s+/g, ' ').trim();
                    if (text.startsWith('INSERT INTO notifications')) { inserts.push(params); return [{}]; }
                    if (text.startsWith('SELECT id FROM users')) return [users.filter(u => u.id !== params[0])];
                    return [[]];   // CREATE TABLE, the column check, recipient identification
                }
            }
        }
    };
    return { lib: require(NOTIFICATIONS), inserts };
}

const USERS = [{ id: 1 }, { id: 2 }, { id: 3 }];

test.describe('createNotification: nobody signed in', () => {
    test('is stored for everybody, with the receiver as actor and an anonymous flag', async () => {
        const { lib, inserts } = load(USERS);
        await lib.createNotification('present_added', 0, { presentTitle: 'Książka', recipientId: 7, viaFormularz: true });
        expect(inserts).toHaveLength(3);
        inserts.forEach(([userId, type, actorId, json]) => {
            expect(type).toBe('present_added');
            expect(actorId, 'actor must be a real user id (foreign key)').toBe(userId);
            expect(JSON.parse(json)).toMatchObject({ presentTitle: 'Książka', anonymous: true, viaFormularz: true });
        });
    });

    test('a signed-in actor is unchanged: the actor is skipped, nothing is flagged', async () => {
        const { lib, inserts } = load(USERS);
        await lib.createNotification('present_added', 2, { presentTitle: 'Szalik', recipientId: 7 });
        expect(inserts.map(i => i[0])).toEqual([1, 3]);
        inserts.forEach(([, , actorId, json]) => {
            expect(actorId).toBe(2);
            expect(JSON.parse(json)).toEqual({ presentTitle: 'Szalik', recipientId: 7 });
        });
    });
});

test.describe('toApiNotification', () => {
    const toApiNotification = row => load(USERS).lib.toApiNotification(row);

    test('an anonymous notification shows no actor, even though a user is stored', () => {
        const row = { id: 1, type: 'present_added', actor_id: 3, actor_username: 'Gosia', data: JSON.stringify({ presentTitle: 'x', anonymous: true }) };
        const api = toApiNotification(row);
        expect(api.actor_username).toBeNull();
        expect(api.data).toEqual({ presentTitle: 'x', anonymous: true });
    });

    test('a normal notification keeps its actor and parses its data', () => {
        const row = { id: 2, type: 'present_added', actor_id: 5, actor_username: 'Monika', data: JSON.stringify({ presentTitle: 'y' }) };
        expect(toApiNotification(row)).toMatchObject({ actor_username: 'Monika', data: { presentTitle: 'y' } });
        expect(toApiNotification({ ...row, data: { presentTitle: 'z' } }).data).toEqual({ presentTitle: 'z' });   // already parsed
    });
});
