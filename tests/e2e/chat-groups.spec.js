'use strict';
/**
 * Named group chats (lib/chat-groups.js, routes/chat-groups.js, chat-groups-page.js):
 * a group of chosen people where everybody sees who writes.
 *
 *  - rules: 2 to 20 people, the creator is admin, anybody can leave (the oldest
 *    member takes over; an empty group disappears), nobody outside the group can
 *    read, write or react, people added later do not see what was said before,
 *    mute is per person, and a failed push never undoes a message;
 *  - the API on the demo server (memory store, the demo user is user 1);
 *  - the page: create a group, write, the people dialog, names above messages
 *    (drawn as text), the non-admin view, leaving, a group that disappeared.
 */
const path = require('path');
const { test, expect } = require('../fixtures');

const ROOT = path.join(__dirname, '..', '..');
const DB = require.resolve(path.join(ROOT, 'lib', 'db.js'));
const GROUPS = require.resolve(path.join(ROOT, 'lib', 'chat-groups.js'));
const saved = {};
let lib;

test.beforeAll(() => {
    saved.db = require.cache[DB]; saved.groups = require.cache[GROUPS];
    delete require.cache[GROUPS];
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: { DEMO_MODE: true, pool: {} } };
    lib = require(GROUPS);
});
test.afterAll(() => {
    if (saved.db) require.cache[DB] = saved.db; else delete require.cache[DB];
    if (saved.groups) require.cache[GROUPS] = saved.groups; else delete require.cache[GROUPS];
});

const USERS = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, username: ['Mati', 'Janek', 'Gosia', 'Marta', 'Monika'][i] || 'Osoba' + (i + 1) }));
const NOW = Date.parse('2026-11-12T12:00:00Z');

function fresh() {
    const pushes = [];
    const groups = lib.createChatGroups(lib.createMemoryStore(() => USERS), { notify: async push => { pushes.push(push); } });
    return { groups, pushes };
}
async function reject(promise, code) {
    let error = null;
    try { await promise; } catch (err) { error = err; }
    expect(error, 'should have been refused').not.toBeNull();
    expect(error.code).toBe(code);
}

test.describe('lib/chat-groups: creating', () => {
    test('a name and at least one other person; the creator is admin and always in', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: '  Prezent   dla babci ', memberIds: [2, 3, 3, 1] }, NOW);
        expect(id).toBe('g1');
        const opened = await groups.open(1, id);
        expect(opened.group).toMatchObject({ name: 'Prezent dla babci', role: 'admin', memberCount: 3, muted: false });
        expect(opened.members.map(m => [m.name, m.role, m.you])).toEqual([['Mati', 'admin', true], ['Janek', 'member', false], ['Gosia', 'member', false]]);
    });

    test('bad names, empty or unknown or too many people are refused', async () => {
        const { groups } = fresh();
        for (const name of ['', '   ', null, 42, 'x'.repeat(lib.MAX_NAME + 1)]) await reject(groups.create(1, { name, memberIds: [2] }, NOW), 'bad_name');
        await reject(groups.create(1, { name: 'A', memberIds: [] }, NOW), 'bad_members');
        await reject(groups.create(1, { name: 'A', memberIds: [1] }, NOW), 'bad_members');          // only yourself
        await reject(groups.create(1, { name: 'A', memberIds: 'x' }, NOW), 'bad_members');
        await reject(groups.create(1, { name: 'A', memberIds: [2, 'abc'] }, NOW), 'bad_members');
        await reject(groups.create(1, { name: 'A', memberIds: [2, 999] }, NOW), 'bad_members');      // no such person
        const twenty = Array.from({ length: 20 }, (_, i) => i + 2);                                   // 20 others + me = 21
        await reject(groups.create(1, { name: 'A', memberIds: twenty }, NOW), 'too_many');
        const nineteen = twenty.slice(0, 19);                                                         // exactly 20 in all
        expect((await groups.create(1, { name: 'Pełna', memberIds: nineteen }, NOW)).id).toBeTruthy();
    });
});

test.describe('lib/chat-groups: who can see what', () => {
    test('a person outside the group can neither open, write nor react: it does not exist for them', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Tajne', memberIds: [2] }, NOW);
        const sent = await groups.send(1, id, 'Cześć', NOW + 1000);
        await reject(groups.open(3, id), 'not_found');
        await reject(groups.send(3, id, 'Wchodzę', NOW + 2000), 'not_found');
        await reject(groups.toggleReaction(3, id, sent.id, '👍'), 'not_found');
        await reject(groups.setMuted(3, id, true), 'not_found');
        await reject(groups.open(1, 'g999'), 'not_found');
        for (const bad of ['', 'abc', '1; DROP', 'g', 'g-1']) await reject(groups.open(1, bad), 'not_found');
        expect(await groups.listForUser(3)).toEqual([]);
        expect(await groups.unreadTotal(3)).toBe(0);
    });

    test('people added later do not see what was said before, and have nothing unread', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Niespodzianka dla Gosi', memberIds: [2] }, NOW);
        await groups.send(1, id, 'Kupmy jej książkę', NOW + 1000);
        await groups.send(2, id, 'Dobry pomysł', NOW + 2000);
        await groups.addMembers(1, id, [3], NOW + 3000);
        expect((await groups.open(3, id)).messages).toEqual([]);
        expect(await groups.unreadTotal(3)).toBe(0);
        const after = await groups.send(1, id, 'Witaj, Gosiu', NOW + 4000);
        expect((await groups.open(3, id)).messages.map(m => m.id)).toEqual([after.id]);
        // the earlier members still see everything
        expect((await groups.open(2, id)).messages).toHaveLength(3);
        // and a reaction cannot be put on a message from before the person joined
        await reject(groups.toggleReaction(3, id, 1, '👍'), 'not_found');
    });

    test('reaction participants are shown only for messages the member can see', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Kto zareagował', memberIds: [2] }, NOW);
        const message = await groups.send(1, id, 'Pomysł', NOW + 1000);
        await groups.toggleReaction(1, id, message.id, '👍');
        await groups.toggleReaction(2, id, message.id, '👍');
        expect(await groups.reactionParticipants(1, id, message.id)).toEqual({
            messageId: message.id,
            reactions: [{ emoji: '👍', names: ['Mati', 'Janek'] }]
        });

        await groups.addMembers(1, id, [3], NOW + 2000);
        await reject(groups.reactionParticipants(3, id, message.id), 'not_found');
        await reject(groups.reactionParticipants(4, id, message.id), 'not_found');
    });

    test('unread counts: not for your own messages, cleared by opening', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Rodzina', memberIds: [2, 3] }, NOW);
        // writing counts as having read everything up to your own message
        await groups.send(1, id, 'Witajcie', NOW + 500);
        await groups.send(2, id, 'Hej', NOW + 1000);
        await groups.send(3, id, 'Cześć', NOW + 2000);
        expect(await groups.unreadTotal(1)).toBe(2);   // Janek's and Gosia's
        expect(await groups.unreadTotal(2)).toBe(1);   // Gosia's
        expect(await groups.unreadTotal(3)).toBe(0);
        const row = (await groups.listForUser(1))[0];
        expect(row).toMatchObject({ id, isNamedGroup: true, otherLabel: 'Rodzina', memberCount: 3, unreadCount: 2, muted: false });
        expect(row.lastBody).toBe('Gosia: Cześć');
        expect((await groups.listForUser(3))[0].lastBody).toBe('Ty: Cześć');
        await groups.open(1, id);
        expect(await groups.unreadTotal(1)).toBe(0);
        expect((await groups.listForUser(1))[0].unreadCount).toBe(0);
    });

    test('a GIF shows as "GIF" in the list, and a group with no messages still lists', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'GIF-y', memberIds: [2] }, NOW);
        expect((await groups.listForUser(1))[0].lastBody).toBeNull();
        await groups.send(2, id, '[gif:demo:hura:200x150]', NOW + 1000);
        const preview = (await groups.listForUser(1))[0].lastBody;
        expect(preview.startsWith('Janek: ')).toBe(true);
        expect(preview).toContain('GIF');
        expect(preview).not.toContain('[gif:');
    });
});

test.describe('lib/chat-groups: messages', () => {
    test('names are shown, whose message is whose, bodies validated', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Imiona', memberIds: [2] }, NOW);
        await reject(groups.send(1, id, '   ', NOW), 'bad_body');
        await reject(groups.send(1, id, 12, NOW), 'bad_body');
        await reject(groups.send(1, id, 'x'.repeat(lib.MAX_BODY + 1), NOW), 'bad_body');
        await groups.send(1, id, 'Od Matiego', NOW + 1000);
        await groups.send(2, id, 'Od Janka', NOW + 2000);
        const asMati = (await groups.open(1, id)).messages;
        expect(asMati.map(m => [m.senderName, m.fromMe, m.body])).toEqual([['Mati', true, 'Od Matiego'], ['Janek', false, 'Od Janka']]);
        const asJanek = (await groups.open(2, id)).messages;
        expect(asJanek.map(m => m.fromMe)).toEqual([false, true]);
    });

    test('push goes to the others, not the sender and not the muted; a failing push never undoes the message', async () => {
        const { groups, pushes } = fresh();
        const { id } = await groups.create(1, { name: 'Push', memberIds: [2, 3, 4] }, NOW);
        await groups.setMuted(3, id, true);
        await groups.send(1, id, 'Hej wszyscy', NOW + 1000);
        expect(pushes).toHaveLength(1);
        expect(pushes[0]).toMatchObject({ groupId: id, groupName: 'Push', senderName: 'Mati', senderId: 1, preview: 'Hej wszyscy' });
        expect(pushes[0].recipientIds.sort()).toEqual([2, 4]);
        // muted still counts as unread, only the push is silenced
        expect(await groups.unreadTotal(3)).toBe(1);
        expect((await groups.listForUser(3))[0].muted).toBe(true);

        const broken = lib.createChatGroups(lib.createMemoryStore(() => USERS), { notify: async () => { throw new Error('push is down'); } });
        const made = await broken.create(1, { name: 'Zepsuty push', memberIds: [2] }, NOW);
        const result = await broken.send(1, made.id, 'Mimo to', NOW + 1000);
        expect(result.id).toBeGreaterThan(0);
        expect((await broken.open(1, made.id)).messages).toHaveLength(1);
    });

    test('reactions: one per person and emoji, aggregate only, allowlist, only for visible messages of this group', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Reakcje', memberIds: [2] }, NOW);
        const other = await groups.create(1, { name: 'Inna', memberIds: [2] }, NOW);
        const message = await groups.send(1, id, 'Super', NOW + 1000);
        const foreign = await groups.send(1, other.id, 'Gdzie indziej', NOW + 1500);
        let result = await groups.toggleReaction(2, id, message.id, '👍');
        expect(result).toMatchObject({ action: 'added', messageId: message.id, reactions: [{ emoji: '👍', count: 1, mine: true }] });
        result = await groups.toggleReaction(1, id, message.id, '👍');
        expect(result.reactions).toEqual([{ emoji: '👍', count: 2, mine: true }]);
        expect(JSON.stringify(result)).not.toMatch(/user/i);
        const seenByMati = (await groups.open(1, id)).messages[0].reactions;
        expect(seenByMati).toEqual([{ emoji: '👍', count: 2, mine: true }]);
        result = await groups.toggleReaction(2, id, message.id, '👍');
        expect(result).toMatchObject({ action: 'removed', reactions: [{ emoji: '👍', count: 1, mine: false }] });
        await reject(groups.toggleReaction(2, id, message.id, '<script>'), 'bad_reaction');
        await reject(groups.toggleReaction(2, id, foreign.id, '👍'), 'not_found');   // a message of another group
        await reject(groups.toggleReaction(2, id, 9999, '👍'), 'not_found');
    });
});

test.describe('lib/chat-groups: running the group', () => {
    test('only the admin renames, adds and removes', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Szef', memberIds: [2, 3] }, NOW);
        await groups.rename(1, id, '  Nowa   nazwa ');
        expect((await groups.open(2, id)).group.name).toBe('Nowa nazwa');
        await reject(groups.rename(2, id, 'Przejęcie'), 'forbidden');
        await reject(groups.rename(1, id, ''), 'bad_name');
        await reject(groups.addMembers(2, id, [4], NOW), 'forbidden');
        await reject(groups.removeMember(2, id, 3), 'forbidden');
        await reject(groups.addMembers(1, id, [999], NOW), 'bad_members');
        await reject(groups.addMembers(1, id, [], NOW), 'bad_members');
        expect(await groups.addMembers(1, id, [3, 4, 4], NOW + 1000)).toEqual({ added: 1 });   // Gosia is already in
        expect((await groups.open(1, id)).group.memberCount).toBe(4);
        expect(await groups.removeMember(1, id, 4)).toEqual({ deleted: false });
        await reject(groups.open(4, id), 'not_found');
        await reject(groups.removeMember(1, id, 4), 'not_found');                             // not in the group any more
    });

    test('the group is capped at 20 people when adding too', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Tłok', memberIds: Array.from({ length: 18 }, (_, i) => i + 2) }, NOW);   // 19 in all
        await reject(groups.addMembers(1, id, [21, 22], NOW), 'too_many');
        expect(await groups.addMembers(1, id, [21], NOW)).toEqual({ added: 1 });
        await reject(groups.addMembers(1, id, [22], NOW), 'too_many');
    });

    test('anybody can leave; the oldest member takes over when the last admin goes; an empty group disappears', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Odchodzenie', memberIds: [2, 3] }, NOW);
        await groups.addMembers(1, id, [4], NOW + 5000);
        expect(await groups.removeMember(3, id, 3)).toEqual({ deleted: false });          // a member leaves
        expect((await groups.open(1, id)).group.memberCount).toBe(3);
        expect(await groups.removeMember(1, id, 1)).toEqual({ deleted: false });          // the admin leaves
        const opened = await groups.open(2, id);
        expect(opened.group.role).toBe('admin');                                            // Janek was here first
        expect((await groups.open(4, id)).group.role).toBe('member');
        await groups.removeMember(4, id, 4);
        expect(await groups.removeMember(2, id, 2)).toEqual({ deleted: true });
        await reject(groups.open(2, id), 'not_found');
        expect(await groups.listForUser(2)).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// The API (demo server: memory store, the demo user is user 1, the others are 2 and 3)
// ---------------------------------------------------------------------------
test.describe('named groups API', () => {
    test('create, list, write, read, rename, add, mute, react, remove, leave', async ({ request }) => {
        expect((await request.post('/api/wiadomosci/groups', { data: { name: '', memberIds: [2] } })).status()).toBe(400);
        expect((await request.post('/api/wiadomosci/groups', { data: { name: 'Bez ludzi', memberIds: [] } })).status()).toBe(400);
        const created = await request.post('/api/wiadomosci/groups', { data: { name: 'API grupa', memberIds: [2] } });
        expect(created.status()).toBe(201);
        const { id } = await created.json();
        expect(id).toMatch(/^g\d+$/);

        const list = await (await request.get('/api/wiadomosci/threads')).json();
        const row = list.threads.find(t => t.id === id);
        expect(row).toMatchObject({ isNamedGroup: true, otherLabel: 'API grupa', memberCount: 2, unreadCount: 0 });

        const sent = await request.post('/api/wiadomosci/groups/' + id + '/messages', { data: { body: 'Pierwsza <b>wiadomość</b>' } });
        expect(sent.status()).toBe(201);
        const { id: messageId } = await sent.json();
        expect((await request.post('/api/wiadomosci/groups/' + id + '/messages', { data: { body: '  ' } })).status()).toBe(400);

        const opened = await request.get('/api/wiadomosci/groups/' + id);
        expect(opened.headers()['cache-control']).toContain('no-store');
        const data = await opened.json();
        expect(data.group).toMatchObject({ id, name: 'API grupa', role: 'admin', memberCount: 2 });
        expect(data.members.map(m => m.name)).toEqual(['demo', 'Mikołaj Testowy']);
        expect(data.messages).toHaveLength(1);
        expect(data.messages[0]).toMatchObject({ id: messageId, body: 'Pierwsza <b>wiadomość</b>', senderName: 'demo', fromMe: true, reactions: [] });
        expect(JSON.stringify(data)).not.toMatch(/user_id|password/i);

        expect((await request.put('/api/wiadomosci/groups/' + id, { data: { name: 'Zmieniona' } })).status()).toBe(200);
        expect((await request.put('/api/wiadomosci/groups/' + id, { data: { name: '' } })).status()).toBe(400);
        const added = await (await request.post('/api/wiadomosci/groups/' + id + '/members', { data: { userIds: [3, 2] } })).json();
        expect(added).toMatchObject({ success: true, added: 1 });
        expect((await request.post('/api/wiadomosci/groups/' + id + '/members', { data: { userIds: [999] } })).status()).toBe(400);
        expect((await request.put('/api/wiadomosci/groups/' + id + '/mute', { data: { muted: true } })).status()).toBe(200);
        expect((await (await request.get('/api/wiadomosci/groups/' + id)).json()).group).toMatchObject({ name: 'Zmieniona', muted: true, memberCount: 3 });

        const reaction = await (await request.post('/api/wiadomosci/groups/' + id + '/messages/' + messageId + '/reactions', { data: { emoji: '👍' } })).json();
        expect(reaction).toMatchObject({ success: true, action: 'added', reactions: [{ emoji: '👍', count: 1, mine: true }] });
        const participants = await request.get('/api/wiadomosci/groups/' + id + '/messages/' + messageId + '/reactions');
        expect(participants.headers()['cache-control']).toContain('no-store');
        expect(await participants.json()).toEqual({ messageId, reactions: [{ emoji: '👍', names: ['demo'] }] });
        expect((await request.post('/api/wiadomosci/groups/' + id + '/messages/' + messageId + '/reactions', { data: { emoji: 'x' } })).status()).toBe(400);
        expect((await request.post('/api/wiadomosci/groups/' + id + '/messages/abc/reactions', { data: { emoji: '👍' } })).status()).toBe(400);

        expect((await request.delete('/api/wiadomosci/groups/' + id + '/members/3')).status()).toBe(200);
        expect((await request.delete('/api/wiadomosci/groups/' + id + '/members/3')).status()).toBe(404);
        const left = await (await request.delete('/api/wiadomosci/groups/' + id + '/members/1')).json();   // the demo user leaves; Janek (2) stays and takes over
        expect(left).toMatchObject({ success: true, deleted: false });
        expect((await request.get('/api/wiadomosci/groups/' + id)).status()).toBe(404);
    });

    test('a group that does not exist, or a malformed id, is a 404 (never an error page)', async ({ request }) => {
        for (const id of ['g999999', 'x', '1;2', 'g']) expect((await request.get('/api/wiadomosci/groups/' + id)).status()).toBe(404);
        expect((await request.post('/api/wiadomosci/groups/g999999/messages', { data: { body: 'hej' } })).status()).toBe(404);
        expect((await request.get('/api/wiadomosci/groups/g999999/messages/1/reactions')).status()).toBe(404);
    });

    test('signed out: 401 everywhere', async ({ playwright, baseURL }) => {
        const anonymous = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
        expect((await anonymous.get('/api/wiadomosci/groups/g1')).status()).toBe(401);
        expect((await anonymous.post('/api/wiadomosci/groups', { data: { name: 'x', memberIds: [2] } })).status()).toBe(401);
        expect((await anonymous.post('/api/wiadomosci/groups/g1/messages', { data: { body: 'x' } })).status()).toBe(401);
        expect((await anonymous.get('/api/wiadomosci/groups/g1/messages/1/reactions')).status()).toBe(401);
        expect((await anonymous.delete('/api/wiadomosci/groups/g1/members/1')).status()).toBe(401);
        await anonymous.dispose();
    });
});

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------
test.describe('named groups on /wiadomosci', () => {
    test('create a group, write in it, see the people, find it in the list', async ({ page }) => {
        await page.goto('/wiadomosci');
        await expect(page.locator('#threadsList .thread-row').first()).toBeVisible();
        await page.getByRole('button', { name: /Nowa grupa/ }).click();
        const dialog = page.locator('#newGroupModal');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Utwórz grupę' }).click();
        await expect(page.locator('#newGroupError')).toContainText('Podaj nazwę grupy');
        await dialog.getByLabel('Nazwa grupy').fill('Prezent dla babci');
        await dialog.getByRole('button', { name: 'Utwórz grupę' }).click();
        await expect(page.locator('#newGroupError')).toContainText('przynajmniej jedną osobę');
        await dialog.getByLabel('Ola').check();
        await dialog.getByRole('button', { name: 'Utwórz grupę' }).click();

        await expect(page.locator('#chatView')).toBeVisible();
        await expect(page.locator('#chatTitle')).toContainText('Prezent dla babci');
        await expect(page.locator('#chatTitle')).toContainText('2 os.');
        await expect(page).toHaveURL(/rozmowa=g\d+/);
        await expect(page.locator('#chatMessages')).toContainText('Wszyscy widzą, kto pisze');

        await page.locator('#replyBody').fill('Kupmy jej szal');
        await page.locator('#replyBtn').click();
        const bubble = page.locator('#chatMessages .chat-bubble.from-me', { hasText: 'Kupmy jej szal' });
        await expect(bubble).toBeVisible();
        await expect(page.locator('#chatMessages .chat-sender')).toHaveCount(0);   // your own messages carry no name

        await page.locator('#groupInfoBtn').click();
        const info = page.locator('#groupInfoModal');
        await expect(info).toBeVisible();
        await expect(info.locator('.group-member')).toHaveCount(2);
        await expect(info.locator('.group-member').first()).toContainText('demo');
        await expect(info.locator('.group-member').first()).toContainText('administrator');
        await expect(info.locator('.group-member').nth(1)).toContainText('Ola');
        await expect(info.getByLabel('Nazwa grupy')).toHaveValue('Prezent dla babci');
        await info.getByRole('button', { name: 'Zamknij' }).first().click();

        await page.locator('#chatView button[title="Wróć do listy rozmów"]').click();
        const row = page.locator('#threadsList .thread-row--named', { hasText: 'Prezent dla babci' });
        await expect(row).toBeVisible();
        await expect(row).toContainText('Ty: Kupmy jej szal');
        await row.click();
        await expect(page.locator('#chatTitle')).toContainText('Prezent dla babci');
    });

    test('a deep link opens the group', async ({ page, request }) => {
        const { id } = await (await request.post('/api/wiadomosci/groups', { data: { name: 'Z linku', memberIds: [3] } })).json();
        await page.goto('/wiadomosci?rozmowa=' + id);
        await expect(page.locator('#chatTitle')).toContainText('Z linku');
    });

    // ---- the API answers are mocked from here on: other people, other roles ----
    const mockGroup = (page, data, status) => page.route('**/api/wiadomosci/groups/g77', route => route.request().method() === 'GET'
        ? route.fulfill({ status: status || 200, contentType: 'application/json', body: JSON.stringify(data) })
        : route.fallback());
    const person = (id, name, role, you) => ({ id, name, role, you: !!you });
    const message = (id, senderId, senderName, body, fromMe) => ({ id, body, createdAt: new Date().toISOString(), senderId, senderName, fromMe: !!fromMe, reactions: [] });

    test('names above the first message of each run, drawn as text', async ({ page }) => {
        const evil = '<img src=x onerror="window.__xss=1">';
        await mockGroup(page, {
            group: { id: 'g77', name: evil + ' Grupa', role: 'member', muted: false, memberCount: 3 },
            members: [person(1, 'Ja', 'member', true), person(2, evil, 'admin'), person(3, 'Ola', 'member')],
            messages: [
                message(1, 2, evil, 'Pierwsza'), message(2, 2, evil, 'Druga od tej samej osoby'),
                message(3, 3, 'Ola', 'Od Oli'), message(4, 1, 'Ja', 'Moja', true), message(5, 3, 'Ola', 'Znowu Ola')
            ]
        });
        await page.goto('/wiadomosci?rozmowa=g77');
        const names = page.locator('#chatMessages .chat-sender');
        await expect(names).toHaveText([evil, 'Ola', 'Ola']);                       // 5 messages, 3 runs of other people, none for "Moja"
        await expect(page.locator('#chatTitle')).toContainText(evil + ' Grupa');
        expect(await page.locator('#chatMessages img, #chatTitle img').count()).toBe(0);
        expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    });

    test('a member sees no rename / add / remove, only the list, mute and leave', async ({ page }) => {
        await mockGroup(page, {
            group: { id: 'g77', name: 'Cudza grupa', role: 'member', muted: true, memberCount: 2 },
            members: [person(1, 'Ja', 'member', true), person(2, 'Szef', 'admin')],
            messages: []
        });
        await page.goto('/wiadomosci?rozmowa=g77');
        await page.locator('#groupInfoBtn').click();
        const info = page.locator('#groupInfoModal');
        await expect(info.locator('.group-member')).toHaveCount(2);
        await expect(info.locator('#groupRenameInput')).toHaveCount(0);
        await expect(info.getByRole('button', { name: /^Usuń/ })).toHaveCount(0);
        await expect(info.getByText('Dodaj osoby')).toHaveCount(0);
        await expect(info.getByLabel('Wycisz powiadomienia z tej grupy')).toBeChecked();
        await expect(info.getByRole('button', { name: 'Opuść grupę' })).toBeVisible();
    });

    test('muting and leaving call the right endpoints, leaving returns to the list', async ({ page }) => {
        await mockGroup(page, {
            group: { id: 'g77', name: 'Do wyjścia', role: 'member', muted: false, memberCount: 2 },
            members: [person(1, 'Ja', 'member', true), person(2, 'Szef', 'admin')],
            messages: []
        });
        const calls = [];
        await page.route('**/api/wiadomosci/groups/g77/**', route => {
            calls.push(route.request().method() + ' ' + new URL(route.request().url()).pathname + ' ' + (route.request().postData() || ''));
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, deleted: false }) });
        });
        await page.goto('/wiadomosci?rozmowa=g77');
        await page.locator('#groupInfoBtn').click();
        await page.getByLabel('Wycisz powiadomienia z tej grupy').check();
        await expect.poll(() => calls).toEqual(['PUT /api/wiadomosci/groups/g77/mute {"muted":true}']);
        page.once('dialog', dialog => dialog.accept());
        await page.getByRole('button', { name: 'Opuść grupę' }).click();
        await expect.poll(() => calls.length).toBe(2);
        expect(calls[1]).toBe('DELETE /api/wiadomosci/groups/g77/members/1 ');
        await expect(page.locator('#listView')).toBeVisible();
    });

    test('an admin gets rename, remove and add', async ({ page }) => {
        await mockGroup(page, {
            group: { id: 'g77', name: 'Moja grupa', role: 'admin', muted: false, memberCount: 2 },
            members: [person(1, 'Ja', 'admin', true), person(2, 'Ola', 'member')],
            messages: []
        });
        await page.goto('/wiadomosci?rozmowa=g77');
        await page.locator('#groupInfoBtn').click();
        const info = page.locator('#groupInfoModal');
        await expect(info.locator('#groupRenameInput')).toHaveValue('Moja grupa');
        await expect(info.getByRole('button', { name: 'Usuń z grupy: Ola' })).toBeVisible();
        await expect(info.getByRole('button', { name: /Usuń z grupy: Ja/ })).toHaveCount(0);   // you leave, you do not remove yourself
        await expect(info.getByText('Dodaj osoby')).toBeVisible();
        await expect(info.getByText('Nowe osoby nie zobaczą wcześniejszych wiadomości.')).toBeVisible();
    });

    test('a group that is gone (404) is explained and the list comes back', async ({ page }) => {
        await mockGroup(page, { error: 'x' }, 404);
        await page.goto('/wiadomosci?rozmowa=g77');
        await expect(page.locator('#errorToast')).toContainText('Tej grupy już nie ma');
        await expect(page.locator('#listView')).toBeVisible();
    });

    test('reactions go to that group (the scope follows the open conversation)', async ({ page }) => {
        const posts = [];
        await mockGroup(page, {
            group: { id: 'g77', name: 'Reakcje', role: 'member', muted: false, memberCount: 2 },
            members: [person(1, 'Ja', 'member', true), person(2, 'Ola', 'member')],
            messages: [message(41, 2, 'Ola', 'Reaguj na mnie')]
        });
        await page.route('**/api/wiadomosci/groups/g77/messages/41/reactions', route => {
            posts.push(route.request().postDataJSON());
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, action: 'added', messageId: 41, emoji: '👍', reactions: [{ emoji: '👍', count: 1, mine: true }] }) });
        });
        await page.goto('/wiadomosci?rozmowa=g77');
        await expect(page.locator('#chatMessages')).toContainText('Reaguj na mnie');
        await page.evaluate(() => window.ChatReactions.toggle(41, '👍'));
        await expect.poll(() => posts).toEqual([{ emoji: '👍' }]);
    });

    test('named-group reaction details show the people who reacted', async ({ page }) => {
        await mockGroup(page, {
            group: { id: 'g77', name: 'Reakcje', role: 'member', muted: false, memberCount: 2 },
            members: [person(1, 'Ja', 'member', true), person(2, 'Ola', 'member')],
            messages: [Object.assign(message(41, 2, 'Ola', 'Reaguj na mnie'), {
                reactions: [
                    { emoji: '👍', count: 2, mine: true },
                    { emoji: '❤️', count: 1, mine: false }
                ]
            })]
        });
        await page.route('**/api/wiadomosci/groups/g77/messages/41/reactions', route =>
            route.request().method() === 'GET'
                ? route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ messageId: 41, reactions: [
                        { emoji: '👍', names: ['Ja', 'Ola'] },
                        { emoji: '❤️', names: ['Ola'] }
                    ] })
                })
                : route.continue()
        );
        await page.goto('/wiadomosci?rozmowa=g77');
        const details = page.locator('.chat-reaction-details');
        await expect(details).toHaveCount(1);
        await expect(details).toBeVisible();
        await expect(details).toHaveCSS('order', '-1');
        await expect(page.locator('.chat-reactions[data-reactions-for="41"] > .chat-reaction-details + .chat-reaction-add')).toHaveCount(1);
        await details.click();
        const dialog = page.getByRole('dialog', { name: 'Kto zareagował' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText('Ja')).toBeVisible();
        await expect(dialog.getByText('Ola')).toHaveCount(2);
    });

    test('fits a 320px phone', async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        await mockGroup(page, {
            group: { id: 'g77', name: 'Bardzo długa nazwa grupy której nie da się skrócić bez zawijania', role: 'admin', muted: false, memberCount: 4 },
            members: [person(1, 'Ja', 'admin', true), person(2, 'Osoba z bardzo długim imieniem i nazwiskiem', 'member')],
            messages: [message(1, 2, 'Osoba z bardzo długim imieniem i nazwiskiem', 'Nieprzewidywalnieskomplikowanasuperniespodziankaurodzinowa')]
        });
        await page.goto('/wiadomosci?rozmowa=g77');
        const sender = page.locator('#chatMessages .chat-sender');
        await expect(sender).toBeVisible();
        const senderGap = await sender.evaluate(element => parseFloat(getComputedStyle(element).marginBottom));
        expect(senderGap).toBeGreaterThan(0);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
    });
});
