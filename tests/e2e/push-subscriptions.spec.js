'use strict';
/**
 * Which devices get a push (lib/push.js pickSubscriptions).
 *
 * A browser can be stored under more than one account (signed in as two
 * people on the same phone). The push belongs to the DEVICE, so the sender's
 * own device must not get it under the other account's name: that was
 * "I get a notification for my own group-chat message".
 */
const path = require('path');
const { test, expect } = require('../fixtures');

const ROOT = path.join(__dirname, '..', '..');
const STUBBED = ['lib/db.js', 'lib/webpush-config.js'].map(rel => require.resolve(path.join(ROOT, rel)));
const PUSH = require.resolve(path.join(ROOT, 'lib', 'push.js'));
const saved = {};
let pickSubscriptions;

test.beforeAll(() => {
    STUBBED.concat(PUSH).forEach(file => { saved[file] = require.cache[file]; delete require.cache[file]; });
    const stub = (file, exports) => { require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
    stub(STUBBED[0], { DEMO_MODE: true, pool: {} });
    stub(STUBBED[1], { webpush: null });
    ({ pickSubscriptions } = require(PUSH));
});

test.afterAll(() => {
    STUBBED.concat(PUSH).forEach(file => {
        if (saved[file]) require.cache[file] = saved[file]; else delete require.cache[file];
    });
});

const sub = (user_id, endpoint) => ({ user_id, endpoint });
const who = rows => rows.map(r => r.user_id + '@' + r.endpoint);

test.describe('pickSubscriptions', () => {
    const rows = [sub(1, 'phone-A'), sub(2, 'phone-A'), sub(2, 'tablet-B'), sub(3, 'phone-C')];

    test('the sender is skipped on every device, even a device also stored under someone else', () => {
        // user 2 posts; phone-A is stored under user 1 AND user 2
        expect(who(pickSubscriptions(rows, { excludeUserId: 2 }))).toEqual(['3@phone-C']);
    });

    test('the other direction is the same: user 1 posts, phone-A is also user 2\'s', () => {
        expect(who(pickSubscriptions(rows, { excludeUserId: 1 }))).toEqual(['2@tablet-B', '3@phone-C']);
    });

    test('everybody else still gets it, once per device (a device stored under two accounts gets one push)', () => {
        expect(who(pickSubscriptions(rows, { excludeUserId: 3 }))).toEqual(['1@phone-A', '2@tablet-B']);
    });

    test('both accounts on one device keep working: another person\'s action reaches it once', () => {
        const both = [sub(1, 'phone-A'), sub(2, 'phone-A')];
        expect(who(pickSubscriptions(both, { excludeUserId: 3 }))).toEqual(['1@phone-A']);
        // ...but not when either of those accounts is the one acting
        expect(pickSubscriptions(both, { excludeUserId: 2 })).toEqual([]);
    });

    test('the person a present is for is skipped on all their devices too (no spoilers)', () => {
        const result = pickSubscriptions(rows, { excludeUserId: 4, identifiedUserId: 2 });
        expect(who(result)).toEqual(['3@phone-C']);   // phone-A is user 2's device, so user 1's row for it goes as well
    });

    test('with an originating device only that device is skipped for the sender', () => {
        const result = pickSubscriptions(
            [sub(5, 'phone-X'), sub(5, 'second-phone'), sub(6, 'phone-Y')],
            { excludeUserId: 5, identifiedUserId: 9, excludeEndpoint: 'phone-X' }
        );
        expect(who(result)).toEqual(['5@second-phone', '6@phone-Y']);
    });

    test('the originating device is skipped under any account', () => {
        const result = pickSubscriptions(
            [sub(5, 'phone-X'), sub(6, 'phone-X'), sub(6, 'phone-Y')],
            { excludeUserId: 5, identifiedUserId: 9, excludeEndpoint: 'phone-X' }
        );
        expect(who(result)).toEqual(['6@phone-Y']);
    });

    test('ids that arrive as strings still match, and an empty table is fine', () => {
        expect(who(pickSubscriptions([sub('2', 'e1'), sub(3, 'e2')], { excludeUserId: 2 }))).toEqual(['3@e2']);
        expect(pickSubscriptions([], { excludeUserId: 1 })).toEqual([]);
        expect(pickSubscriptions(undefined, { excludeUserId: 1 })).toEqual([]);
    });
});