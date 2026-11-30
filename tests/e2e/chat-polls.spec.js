'use strict';
/**
 * Polls in the group chats (lib/chat-polls.js, lib/chat-groups.js, routes/chat.js,
 * routes/chat-groups.js, public/chat-polls.js).
 *
 *  - the rules: a question, 2 to 8 distinct options, one answer or several, a vote can be
 *    changed or taken back, only the creator closes, nobody votes after that;
 *  - named groups show who voted for what (current members only); the anonymous group never
 *    does, and no view carries a person's id;
 *  - a poll is a chat message, so the later joiners, the leaving people and the group that
 *    disappears are handled like for messages;
 *  - the API on the demo server (both kinds of group), and the page: the button, the dialog,
 *    voting, taking a vote back, closing.
 */
const path = require('path');
const { test, expect } = require('../fixtures');
const ROOT = path.join(__dirname, '..', '..');
const DB = require.resolve(path.join(ROOT, 'lib', 'db.js'));
const GROUPS = require.resolve(path.join(ROOT, 'lib', 'chat-groups.js'));
const POLLS = require.resolve(path.join(ROOT, 'lib', 'chat-polls.js'));
const saved = {};
let lib;
let pollsLib;
test.beforeAll(() => {
    saved.db = require.cache[DB]; saved.groups = require.cache[GROUPS]; saved.polls = require.cache[POLLS];
    delete require.cache[GROUPS]; delete require.cache[POLLS];
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: { DEMO_MODE: true, pool: {} } };
    lib = require(GROUPS);
    pollsLib = require(POLLS);
});
test.afterAll(() => {
    if (saved.db) require.cache[DB] = saved.db; else delete require.cache[DB];
    if (saved.groups) require.cache[GROUPS] = saved.groups; else delete require.cache[GROUPS];
    if (saved.polls) require.cache[POLLS] = saved.polls; else delete require.cache[POLLS];
});

const USERS = ['Mati', 'Janek', 'Gosia', 'Marta'].map((username, i) => ({ id: i + 1, username }));
const NOW = Date.parse('2026-11-12T12:00:00Z');
const SHAPE = { question: 'Który prezent?', options: ['Szal', 'Książka', 'Herbata'] };
async function reject(promise, code) {
    let error = null;
    try { await promise; } catch (err) { error = err; }
    expect(error, 'should have been refused').not.toBeNull();
    expect(error.code).toBe(code);
}
function fresh() {
    const pushes = [];
    const polls = pollsLib.createPolls(pollsLib.createMemoryPollStore());
    const groups = lib.createChatGroups(lib.createMemoryStore(() => USERS), { notify: async push => { pushes.push(push); }, polls });
    return { groups, polls, pushes };
}
const optionIds = view => view.options.map(o => o.id);

// ---------------------------------------------------------------------------
test.describe('lib/chat-polls: what a poll may be', () => {
    test('trimmed, empty options skipped, 2 to 8 distinct options', () => {
        expect(pollsLib.cleanPoll({ question: '  Który   prezent? ', options: [' Szal ', '', '  ', 'Książka'], multi: true }))
            .toEqual({ question: 'Który prezent?', options: ['Szal', 'Książka'], multi: true });
        expect(pollsLib.cleanPoll({ question: 'Q', options: ['a', 'b'], multi: 'yes' }).multi).toBe(false);      // only a real true
        expect(pollsLib.cleanPoll({ question: 'Q', options: Array.from({ length: 8 }, (_, i) => 'opcja ' + i) }).options).toHaveLength(8);
    });
    test('bad questions and options are refused with a reason', () => {
        const refuse = input => { try { pollsLib.cleanPoll(input); } catch (err) { return err; } return null; };
        for (const input of [
            null, {}, { question: '', options: ['a', 'b'] }, { question: '   ', options: ['a', 'b'] }, { question: 5, options: ['a', 'b'] },
            { question: 'x'.repeat(pollsLib.MAX_QUESTION + 1), options: ['a', 'b'] },
            { question: 'Q', options: 'a,b' }, { question: 'Q', options: ['a'] }, { question: 'Q', options: ['a', ''] }, { question: 'Q', options: [] },
            { question: 'Q', options: ['a', 'A'] },                                   // the same option twice
            { question: 'Q', options: ['a', 5] },
            { question: 'Q', options: ['a', 'x'.repeat(pollsLib.MAX_OPTION + 1)] },
            { question: 'Q', options: Array.from({ length: 9 }, (_, i) => 'opcja ' + i) }
        ]) {
            const error = refuse(input);
            expect(error, JSON.stringify(input)).not.toBeNull();
            expect(error.code).toBe('bad_poll');
            expect(error.message.length).toBeGreaterThan(5);
        }
    });
});

test.describe('lib/chat-polls: voting', () => {
    async function setup() {
        const polls = pollsLib.createPolls(pollsLib.createMemoryPollStore());
        await polls.create('group', 10, 1, polls.clean({ ...SHAPE }), NOW);
        const other = await polls.create('group', 11, 2, polls.clean({ question: 'Druga', options: ['tak', 'nie'], multi: true }), NOW);
        const view = async (viewer, opts) => (await polls.viewsFor('group', [10, 11], viewer, opts));
        const poll = async () => (await polls.get('group', 1));
        return { polls, view, poll, other };
    }
    test('one answer: choosing again replaces it, [] takes it back; counts and "mine" are per person', async () => {
        const { polls, view, poll } = await setup();
        const [a, b] = optionIds((await view(1)).get(10));
        await polls.vote(await poll(), 1, [a]);
        await polls.vote(await poll(), 2, [a]);
        await polls.vote(await poll(), 3, [b]);
        let mine = (await view(1)).get(10);
        expect(mine.options.map(o => [o.label, o.count, o.mine])).toEqual([['Szal', 2, true], ['Książka', 1, false], ['Herbata', 0, false]]);
        expect(mine.voters).toBe(3);
        await polls.vote(await poll(), 1, [b]);                                    // changes their mind
        mine = (await view(1)).get(10);
        expect(mine.options.map(o => [o.count, o.mine])).toEqual([[1, false], [2, true], [0, false]]);
        await polls.vote(await poll(), 1, []);                                      // takes it back
        mine = (await view(1)).get(10);
        expect(mine.options.map(o => [o.count, o.mine])).toEqual([[1, false], [1, false], [0, false]]);
        expect(mine.voters).toBe(2);
        await reject(polls.vote(await poll(), 1, [a, b]), 'bad_vote');             // one answer only
    });
    test('several answers when allowed; voters are counted once', async () => {
        const { polls, view, other } = await setup();
        const second = await polls.get('group', other);
        const [yes, no] = optionIds((await view(1)).get(11));
        await polls.vote(second, 1, [yes, no]);
        await polls.vote(second, 2, [no]);
        const seen = (await view(1)).get(11);
        expect(seen.options.map(o => [o.count, o.mine])).toEqual([[1, true], [2, true]]);
        expect(seen.voters).toBe(2);
    });
    test('only this poll\'s options, whole numbers, an array; nothing is changed by a refused vote', async () => {
        const { polls, view, poll, other } = await setup();
        const [a] = optionIds((await view(1)).get(10));
        const [foreign] = optionIds((await view(1)).get(11));
        await polls.vote(await poll(), 1, [a]);
        for (const bad of [[foreign], [99999], ['x'], [1.5], [null], 'abc', null, undefined, 7]) await reject(polls.vote(await poll(), 1, bad), 'bad_vote');
        expect((await view(1)).get(10).options[0].mine).toBe(true);
        await reject(polls.get('group', 99), 'not_found');
        await reject(polls.get('g1', 1), 'not_found');                              // another scope's id space
        await reject(polls.get('group', 1.5), 'not_found');
        expect(other).toBe(2);
    });
    test('only the creator closes; a closed poll takes no votes and keeps its counts', async () => {
        const { polls, view, poll } = await setup();
        const [a] = optionIds((await view(1)).get(10));
        await polls.vote(await poll(), 2, [a]);
        expect((await view(1)).get(10).canClose).toBe(true);
        expect((await view(2)).get(10).canClose).toBe(false);
        await reject(polls.close(await poll(), 2), 'forbidden');
        await polls.close(await poll(), 1);
        await polls.close(await poll(), 1);                                         // closing twice is fine
        const closed = (await view(1)).get(10);
        expect(closed).toMatchObject({ closed: true, canClose: false });
        expect(closed.options[0].count).toBe(1);
        await reject(polls.vote(await poll(), 3, [a]), 'closed');
        await reject(polls.vote(await poll(), 2, []), 'closed');                    // not even taking a vote back
    });
    test('the anonymous view never has names or ids; the named view has current names only', async () => {
        const { polls, view, poll } = await setup();
        const [a, b] = optionIds((await view(1)).get(10));
        await polls.vote(await poll(), 1, [a]);
        await polls.vote(await poll(), 2, [a]);
        await polls.vote(await poll(), 4, [b]);                                     // Marta has left: not in the names
        const anonymous = JSON.stringify([...(await view(1)).values()]);
        expect(anonymous).not.toMatch(/"voters":\[|userId|user_id|creator|Mati|Janek|Marta/);
        expect(JSON.parse(anonymous)[0].showNames).toBe(false);
        const names = new Map([[1, 'Mati'], [2, 'Janek'], [3, 'Gosia']]);
        const named = (await view(1, { names })).get(10);
        expect(named.showNames).toBe(true);
        expect(named.options.map(o => [o.count, o.voters])).toEqual([[2, ['Janek', 'Mati']], [1, []], [0, []]]);
        expect(JSON.stringify(named)).not.toMatch(/userId|user_id|creator/);
    });
});

// ---------------------------------------------------------------------------
test.describe('lib/chat-groups: polls in a named group', () => {
    test('a poll is a message "📊 question" with the poll on it; voters are named; members are pushed', async () => {
        const { groups, pushes } = fresh();
        const { id } = await groups.create(1, { name: 'Prezent', memberIds: [2, 3] }, NOW);
        const made = await groups.createPoll(1, id, { ...SHAPE }, NOW + 1000);
        let opened = await groups.open(2, id);
        expect(opened.messages).toHaveLength(1);
        expect(opened.messages[0]).toMatchObject({ id: made.id, body: '📊 Który prezent?', senderName: 'Mati', fromMe: false });
        const poll = opened.messages[0].poll;
        expect(poll).toMatchObject({ question: 'Który prezent?', multi: false, closed: false, canClose: false, voters: 0, showNames: true });
        expect(pushes.map(p => p.preview)).toEqual(['📊 Który prezent?']);
        expect(pushes[0].recipientIds.sort()).toEqual([2, 3]);

        await groups.votePoll(2, id, poll.id, [poll.options[1].id]);
        await groups.votePoll(3, id, poll.id, [poll.options[1].id]);
        await groups.votePoll(1, id, poll.id, [poll.options[0].id]);
        opened = await groups.open(1, id);
        expect(opened.messages[0].poll).toMatchObject({ canClose: true, voters: 3 });
        expect(opened.messages[0].poll.options.map(o => [o.label, o.count, o.mine, o.voters])).toEqual([
            ['Szal', 1, true, ['Mati']], ['Książka', 2, false, ['Gosia', 'Janek']], ['Herbata', 0, false, []]
        ]);
        const row = (await groups.listForUser(2))[0];
        expect(row.lastBody).toBe('Mati: 📊 Który prezent?');
        await groups.closePoll(1, id, poll.id);
        await reject(groups.votePoll(2, id, poll.id, []), 'closed');
        await reject(groups.closePoll(2, id, poll.id), 'forbidden');
    });
    test('bad polls are refused before any message is made; outsiders get "not found"', async () => {
        const { groups, pushes } = fresh();
        const { id } = await groups.create(1, { name: 'Tajne', memberIds: [2] }, NOW);
        await reject(groups.createPoll(1, id, { question: '', options: ['a', 'b'] }, NOW), 'bad_poll');
        await reject(groups.createPoll(1, id, { question: 'Q', options: ['a'] }, NOW), 'bad_poll');
        await reject(groups.createPoll(3, id, { ...SHAPE }, NOW), 'not_found');
        await reject(groups.createPoll(1, 'g999', { ...SHAPE }, NOW), 'not_found');
        expect((await groups.open(1, id)).messages).toHaveLength(0);
        expect(pushes).toHaveLength(0);
        const made = await groups.createPoll(1, id, { ...SHAPE }, NOW);
        const poll = (await groups.open(1, id)).messages[0].poll;
        await reject(groups.votePoll(3, id, poll.id, [poll.options[0].id]), 'not_found');
        await reject(groups.closePoll(3, id, poll.id), 'not_found');
        await reject(groups.votePoll(1, id, 999, []), 'not_found');
        expect(made.id).toBeTruthy();
    });
    test('people added later cannot see or vote on an earlier poll; leaving takes your votes along', async () => {
        const { groups, polls } = fresh();
        const { id } = await groups.create(1, { name: 'Zmiany', memberIds: [2] }, NOW);
        await groups.createPoll(1, id, { ...SHAPE }, NOW + 1000);
        const poll = (await groups.open(1, id)).messages[0].poll;
        await groups.addMembers(1, id, [3], NOW + 2000);
        expect((await groups.open(3, id)).messages).toHaveLength(0);
        await reject(groups.votePoll(3, id, poll.id, [poll.options[0].id]), 'not_found');
        await groups.votePoll(2, id, poll.id, [poll.options[0].id]);
        await groups.votePoll(1, id, poll.id, [poll.options[0].id]);
        expect((await groups.open(1, id)).messages[0].poll.options[0].count).toBe(2);
        await groups.removeMember(2, id, 2);                                         // Janek leaves
        const after = (await groups.open(1, id)).messages[0].poll;
        expect(after.options[0]).toMatchObject({ count: 1, voters: ['Mati'] });
        expect(after.voters).toBe(1);
        expect(polls).toBeTruthy();
    });
    test('when the group disappears so do its polls', async () => {
        const { groups, polls } = fresh();
        const { id } = await groups.create(1, { name: 'Koniec', memberIds: [2] }, NOW);
        const made = await groups.createPoll(1, id, { ...SHAPE }, NOW + 1000);
        expect((await polls.viewsFor('g1', [made.id], 1)).size).toBe(1);
        await groups.removeMember(1, id, 1);
        await groups.removeMember(2, id, 2);
        expect((await polls.viewsFor('g1', [made.id], 1)).size).toBe(0);
    });
    test('without the polls module, a poll is refused', async () => {
        const groups = lib.createChatGroups(lib.createMemoryStore(() => USERS), {});
        const { id } = await groups.create(1, { name: 'Bez', memberIds: [2] }, NOW);
        await reject(groups.createPoll(1, id, { ...SHAPE }, NOW), 'no_polls');
    });
});

// ---------------------------------------------------------------------------
// The API on the demo server
// ---------------------------------------------------------------------------
async function newGroup(request, name = 'Ankiety API') {
    const created = await request.post('/api/wiadomosci/groups', { data: { name, memberIds: [2] } });
    expect(created.status()).toBe(201);
    return (await created.json()).id;
}
const anonymousPolls = async request => (await (await request.get('/api/wiadomosci/group')).json()).messages.filter(m => m.poll);

test.describe('polls API: named groups', () => {
    test('create, read with names, vote, change, take back, close', async ({ request, playwright, baseURL }) => {
        const id = await newGroup(request);
        const base = '/api/wiadomosci/groups/' + id;
        expect((await request.post(base + '/polls', { data: { question: '', options: ['a', 'b'] } })).status()).toBe(400);
        expect((await request.post(base + '/polls', { data: { question: 'Q', options: ['a'] } })).status()).toBe(400);
        const created = await request.post(base + '/polls', { data: { question: 'Gdzie świętujemy?', options: ['U babci', 'U nas', ''], multi: true } });
        expect(created.status()).toBe(201);
        const { id: messageId } = await created.json();

        let message = (await (await request.get(base)).json()).messages[0];
        expect(message).toMatchObject({ id: messageId, body: '📊 Gdzie świętujemy?' });
        const poll = message.poll;
        expect(poll).toMatchObject({ multi: true, closed: false, canClose: true, voters: 0, showNames: true });
        expect(poll.options.map(o => o.label)).toEqual(['U babci', 'U nas']);
        const [a, b] = poll.options.map(o => o.id);

        expect((await request.post(base + '/polls/' + poll.id + '/votes', { data: { optionIds: [a, b] } })).status()).toBe(200);
        message = (await (await request.get(base)).json()).messages[0];
        expect(message.poll.options.map(o => [o.count, o.mine, o.voters])).toEqual([[1, true, ['demo']], [1, true, ['demo']]]);
        expect(message.poll.voters).toBe(1);
        expect((await request.post(base + '/polls/' + poll.id + '/votes', { data: { optionIds: [b] } })).status()).toBe(200);
        expect((await request.post(base + '/polls/' + poll.id + '/votes', { data: { optionIds: [] } })).status()).toBe(200);
        expect((await (await request.get(base)).json()).messages[0].poll.voters).toBe(0);

        expect((await request.post(base + '/polls/' + poll.id + '/votes', { data: { optionIds: [999999] } })).status()).toBe(400);
        expect((await request.post(base + '/polls/' + poll.id + '/votes', { data: { optionIds: 'a' } })).status()).toBe(400);
        expect((await request.post(base + '/polls/' + poll.id + '/votes', { data: {} })).status()).toBe(400);
        expect((await request.post(base + '/polls/999999/votes', { data: { optionIds: [a] } })).status()).toBe(404);
        expect((await request.post(base + '/polls/abc/votes', { data: { optionIds: [a] } })).status()).toBe(404);
        expect((await request.post('/api/wiadomosci/groups/g999999/polls/1/votes', { data: { optionIds: [a] } })).status()).toBe(404);

        expect((await request.post(base + '/polls/' + poll.id + '/close')).status()).toBe(200);
        const closed = (await (await request.get(base)).json()).messages[0].poll;
        expect(closed).toMatchObject({ closed: true, canClose: false });
        expect((await request.post(base + '/polls/' + poll.id + '/votes', { data: { optionIds: [a] } })).status()).toBe(400);

        const anonymous = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
        expect((await anonymous.post(base + '/polls', { data: { question: 'Q', options: ['a', 'b'] } })).status()).toBe(401);
        expect((await anonymous.post(base + '/polls/' + poll.id + '/votes', { data: { optionIds: [a] } })).status()).toBe(401);
        expect((await anonymous.post(base + '/polls/' + poll.id + '/close')).status()).toBe(401);
        await anonymous.dispose();
    });
});

test.describe('polls API: the anonymous group', () => {
    test('counts only: nobody learns who voted or who asked', async ({ request, playwright, baseURL }) => {
        expect((await request.post('/api/wiadomosci/group/polls', { data: { question: '', options: ['a', 'b'] } })).status()).toBe(400);
        const created = await request.post('/api/wiadomosci/group/polls', { data: { question: 'Anonimowo: pizza czy sushi?', options: ['Pizza', 'Sushi'] } });
        expect(created.status()).toBe(201);
        const { id } = await created.json();
        const found = (await anonymousPolls(request)).find(m => m.id === id);
        expect(found.body).toBe('📊 Anonimowo: pizza czy sushi?');
        expect(found.isOwn).toBe(true);
        const poll = found.poll;
        expect(poll).toMatchObject({ multi: false, closed: false, canClose: true, voters: 0, showNames: false });
        const [pizza, sushi] = poll.options.map(o => o.id);

        expect((await request.post('/api/wiadomosci/group/polls/' + poll.id + '/votes', { data: { optionIds: [pizza] } })).status()).toBe(200);
        expect((await request.post('/api/wiadomosci/group/polls/' + poll.id + '/votes', { data: { optionIds: [pizza, sushi] } })).status()).toBe(400);  // one answer only
        const after = (await anonymousPolls(request)).find(m => m.id === id).poll;
        expect(after.options.map(o => [o.count, o.mine])).toEqual([[1, true], [0, false]]);
        const raw = JSON.stringify(await (await request.get('/api/wiadomosci/group')).json());
        expect(raw).not.toMatch(/"voters":\[|userId|user_id|creator/);
        expect(raw).not.toContain('demo');

        expect((await request.post('/api/wiadomosci/group/polls/' + poll.id + '/votes', { data: { optionIds: [] } })).status()).toBe(200);
        expect((await request.post('/api/wiadomosci/group/polls/999999/votes', { data: { optionIds: [pizza] } })).status()).toBe(404);
        expect((await request.post('/api/wiadomosci/group/polls/' + poll.id + '/close')).status()).toBe(200);
        expect((await request.post('/api/wiadomosci/group/polls/' + poll.id + '/votes', { data: { optionIds: [sushi] } })).status()).toBe(400);
        expect((await anonymousPolls(request)).find(m => m.id === id).poll).toMatchObject({ closed: true, canClose: false });

        const signedOut = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
        expect((await signedOut.post('/api/wiadomosci/group/polls', { data: { question: 'Q', options: ['a', 'b'] } })).status()).toBe(401);
        expect((await signedOut.post('/api/wiadomosci/group/polls/' + poll.id + '/votes', { data: { optionIds: [pizza] } })).status()).toBe(401);
        await signedOut.dispose();
    });
    test('a poll in one place cannot be reached through the other', async ({ request }) => {
        const id = await newGroup(request, 'Osobno');
        await request.post('/api/wiadomosci/groups/' + id + '/polls', { data: { question: 'W grupie', options: ['a', 'b'] } });
        const named = (await (await request.get('/api/wiadomosci/groups/' + id)).json()).messages[0].poll;
        const [a] = named.options.map(o => o.id);
        // the same number in the anonymous room is either missing or a different poll: the option never matches
        const attempt = await request.post('/api/wiadomosci/group/polls/' + named.id + '/votes', { data: { optionIds: [a] } });
        expect([400, 404]).toContain(attempt.status());
        const stillNamed = (await (await request.get('/api/wiadomosci/groups/' + id)).json()).messages[0].poll;
        expect(stillNamed.options[0].count).toBe(0);
    });
});

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------
async function makePoll(page, question, options, { multi = false } = {}) {
    await page.locator('#pollBtn').click();
    const dialog = page.locator('#pollModal');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#pollQuestion')).toBeFocused();         // the dialog has finished opening
    await dialog.getByLabel('Pytanie').fill(question);
    for (let i = 0; i < options.length; i++) {
        if (i >= 2) await dialog.getByRole('button', { name: 'Dodaj opcję' }).click();
        await dialog.getByLabel('Opcja ' + (i + 1), { exact: true }).fill(options[i]);
    }
    if (multi) await dialog.getByLabel('Można wybrać kilka odpowiedzi').check();
    await dialog.getByRole('button', { name: 'Utwórz ankietę' }).click();
    await expect(dialog).toBeHidden();
}

test.describe('polls on /wiadomosci', () => {
    test('named group: the dialog, voting with names, taking a vote back, closing', async ({ page, request }) => {
        const id = await newGroup(request, 'Ankiety UI');
        await page.goto('/wiadomosci?rozmowa=' + id);
        await expect(page.locator('#chatTitle')).toContainText('Ankiety UI');
        await expect(page.locator('#pollBtn')).toBeVisible();
        await expect(page.locator('#pollBtn')).toHaveAccessibleName('Nowa ankieta');

        // the dialog: needs a question and two options, shows the rules of this place, 2 to 8 options
        await page.locator('#pollBtn').click();
        const dialog = page.locator('#pollModal');
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('#pollNote')).toContainText('widzą, kto jak głosował');
        await expect(dialog.locator('.poll-form-row')).toHaveCount(2);
        await expect(dialog.locator('.poll-form-remove:visible')).toHaveCount(0);       // two is the minimum
        await dialog.getByRole('button', { name: 'Utwórz ankietę' }).click();
        await expect(dialog.locator('#pollError')).toContainText('Wpisz pytanie');
        for (let i = 0; i < 6; i++) await dialog.getByRole('button', { name: 'Dodaj opcję' }).click();
        await expect(dialog.locator('.poll-form-row')).toHaveCount(8);
        await expect(dialog.getByRole('button', { name: 'Dodaj opcję' })).toBeHidden();
        await dialog.locator('.poll-form-remove').nth(7).click();
        await expect(dialog.locator('.poll-form-row')).toHaveCount(7);
        await dialog.getByLabel('Pytanie').fill('Który kolor szalika?');
        await dialog.getByLabel('Opcja 1', { exact: true }).fill('Czerwony');
        await dialog.getByLabel('Opcja 2', { exact: true }).fill('czerwony');
        await dialog.getByRole('button', { name: 'Utwórz ankietę' }).click();
        await expect(dialog.locator('#pollError')).toContainText('nie mogą się powtarzać');
        await dialog.getByLabel('Opcja 2', { exact: true }).fill('<b>Zielony</b>');
        await dialog.getByRole('button', { name: 'Utwórz ankietę' }).click();
        await expect(dialog).toBeHidden();

        // the card: text drawn as text, nothing chosen yet
        const card = page.locator('#chatMessages .poll');
        await expect(card).toHaveCount(1);
        await expect(card.locator('.poll-question')).toHaveText('Który kolor szalika?');
        await expect(card.locator('.poll-hint')).toHaveText('Wybierz jedną odpowiedź');
        await expect(card.locator('.poll-option')).toHaveCount(2);
        await expect(card.locator('.poll-option').nth(1).locator('.poll-label')).toHaveText('<b>Zielony</b>');
        expect(await card.locator('b').count()).toBe(0);

        // vote: the choice is marked with more than colour, my name is under it, the count is 1
        const red = card.locator('.poll-option').first();
        await red.click();
        await expect(red).toHaveAttribute('aria-pressed', 'true');
        await expect(red.locator('.poll-mark')).toHaveText('✓');
        await expect(red.locator('.poll-count')).toHaveText('1');
        await expect(card.locator('.poll-voters')).toHaveText('demo');
        await expect(card.locator('.poll-foot')).toContainText('Zagłosowało: 1');
        await expect(red).toBeFocused();

        // a second option replaces it; tapping the choice again takes it back
        const green = card.locator('.poll-option').nth(1);
        await green.click();
        await expect(green).toHaveAttribute('aria-pressed', 'true');
        await expect(red).toHaveAttribute('aria-pressed', 'false');
        await expect(red.locator('.poll-count')).toHaveText('0');
        await green.click();
        await expect(green).toHaveAttribute('aria-pressed', 'false');
        await expect(card.locator('.poll-voters')).toHaveCount(0);
        await expect(card.locator('.poll-foot')).toContainText('Zagłosowało: 0');

        // close: asks first, then nobody can vote
        await red.click();
        page.once('dialog', d => d.dismiss());
        await card.getByRole('button', { name: 'Zamknij ankietę' }).click();
        await expect(card.locator('.poll-hint')).toHaveText('Wybierz jedną odpowiedź');
        page.once('dialog', d => d.accept());
        await card.getByRole('button', { name: 'Zamknij ankietę' }).click();
        await expect(card.locator('.poll-hint')).toHaveText('Ankieta zamknięta');
        await expect(card.locator('.poll-option').first()).toBeDisabled();
        await expect(card.getByRole('button', { name: 'Zamknij ankietę' })).toHaveCount(0);
        await expect(red.locator('.poll-count')).toHaveText('1');                        // the result stays

        // the list shows what it was
        await page.locator('#chatView button[title="Wróć do listy rozmów"]').click();
        await expect(page.locator('#threadsList .thread-row--named', { hasText: 'Ankiety UI' })).toContainText('📊 Który kolor szalika?');
    });

    test('several answers when the creator allows it', async ({ page, request }) => {
        const id = await newGroup(request, 'Wiele odpowiedzi');
        await page.goto('/wiadomosci?rozmowa=' + id);
        await makePoll(page, 'Co przynosimy?', ['Ciasto', 'Sałatka', 'Napoje'], { multi: true });
        const card = page.locator('#chatMessages .poll');
        await expect(card.locator('.poll-hint')).toHaveText('Możesz wybrać kilka odpowiedzi');
        await card.locator('.poll-option').nth(0).click();
        await card.locator('.poll-option').nth(2).click();
        await expect(card.locator('.poll-option[aria-pressed="true"]')).toHaveCount(2);
        await card.locator('.poll-option').nth(0).click();
        await expect(card.locator('.poll-option[aria-pressed="true"]')).toHaveCount(1);
        await expect(card.locator('.poll-foot')).toContainText('Zagłosowało: 1');
    });

    test('the anonymous group: a poll with counts only, and no names anywhere', async ({ page }) => {
        await page.goto('/wiadomosci?rozmowa=group');
        await expect(page.locator('#chatView')).toBeVisible();
        await expect(page.locator('#pollBtn')).toBeVisible();
        await page.locator('#pollBtn').click();
        await expect(page.locator('#pollNote')).toContainText('Głosy są anonimowe');
        await expect(page.locator('#pollQuestion')).toBeFocused();       // the dialog has finished opening
        await page.locator('#pollModal .btn-close').click();
        await expect(page.locator('#pollModal')).toBeHidden();
        await makePoll(page, 'Pizza czy sushi? (anonimowo)', ['Pizza', 'Sushi']);
        const card = page.locator('#chatMessages .poll', { hasText: 'Pizza czy sushi? (anonimowo)' });
        await expect(card).toHaveCount(1);
        await expect(card.locator('.poll-foot')).toContainText('Głosy są anonimowe');
        await card.locator('.poll-option').first().click();
        await expect(card.locator('.poll-option').first().locator('.poll-count')).toHaveText('1');
        await expect(card.locator('.poll-option').first()).toHaveAttribute('aria-pressed', 'true');
        await expect(card.locator('.poll-voters')).toHaveCount(0);
        await expect(card).not.toContainText('demo');
        await expect(card.getByRole('button', { name: 'Zamknij ankietę' })).toBeVisible();   // it is mine
    });

    test('one-to-one chats have no poll button', async ({ page }) => {
        await page.goto('/wiadomosci?rozmowa=1');
        await expect(page.locator('#chatView')).toBeVisible();
        await expect(page.locator('#chatMessages .chat-bubble').first()).toBeVisible();
        await expect(page.locator('#pollBtn')).toBeHidden();
    });

    test('the cards repaint on their own when somebody else votes, without moving the list', async ({ page, request }) => {
        const id = await newGroup(request, 'Na żywo');
        await request.post('/api/wiadomosci/groups/' + id + '/polls', { data: { question: 'Pierwsza', options: ['a', 'b'] } });
        for (let i = 0; i < 12; i++) await request.post('/api/wiadomosci/groups/' + id + '/messages', { data: { body: 'wiadomość numer ' + i } });
        await page.goto('/wiadomosci?rozmowa=' + id);
        await expect(page.locator('#chatMessages .poll')).toHaveCount(1);
        const box = page.locator('#chatMessages');
        await box.evaluate(el => { el.scrollTop = 0; });
        const poll = (await (await request.get('/api/wiadomosci/groups/' + id)).json()).messages[0].poll;
        await request.post('/api/wiadomosci/groups/' + id + '/polls/' + poll.id + '/votes', { data: { optionIds: [poll.options[1].id] } });
        await expect(page.locator('#chatMessages .poll .poll-option').nth(1).locator('.poll-count')).toHaveText('1', { timeout: 15000 });
        expect(await box.evaluate(el => el.scrollTop)).toBeLessThan(5);                  // still at the top: no jump to the bottom
    });
});
