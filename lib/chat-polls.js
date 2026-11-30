// Polls in the group chats: the named groups (votes shown with names) and the
// shared anonymous group (counts only).
//
// A poll hangs on an ordinary chat message (its text is "📊 <question>", so the
// conversation list, the push and anything that only knows text still read
// well). The poll itself lives in three tables of its own, keyed by a "scope":
// 'g12' for the named group 12, 'group' for the anonymous room.
//
// Rules (agreed with the user):
//  - a question of up to 200 characters and 2 to 8 options of up to 100;
//  - one answer by default, or several when the creator allows it;
//  - a vote can be changed or taken back until the creator closes the poll;
//  - no deadline;
//  - named groups show who voted for what; the anonymous group never does:
//    the voter's id is stored only so nobody votes twice, and no view built
//    here ever contains it (the same contract as the reactions).
const { DEMO_MODE, pool } = require('./db');

const MAX_QUESTION = 200;
const MAX_OPTION = 100;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 8;

class PollError extends Error {
    constructor(code, message) { super(message || code); this.code = code; }
}

// ---------- validation ----------
function squash(value) {
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

// { question, options: [..], multi } as typed -> the clean version, or a PollError
function cleanPoll(input) {
    const raw = input && typeof input === 'object' ? input : {};
    if (typeof raw.question !== 'string' || !squash(raw.question)) throw new PollError('bad_poll', 'Wpisz pytanie');
    const question = squash(raw.question);
    if (question.length > MAX_QUESTION) throw new PollError('bad_poll', 'Pytanie jest za długie (max ' + MAX_QUESTION + ' znaków)');
    if (!Array.isArray(raw.options)) throw new PollError('bad_poll', 'Dodaj co najmniej ' + MIN_OPTIONS + ' opcje');
    const options = [];
    raw.options.forEach(value => {
        if (typeof value !== 'string') throw new PollError('bad_poll', 'Nieprawidłowa opcja');
        const label = squash(value);
        if (!label) return;                                           // empty fields are simply skipped
        if (label.length > MAX_OPTION) throw new PollError('bad_poll', 'Opcja jest za długa (max ' + MAX_OPTION + ' znaków)');
        if (options.some(o => o.toLowerCase() === label.toLowerCase())) throw new PollError('bad_poll', 'Opcje nie mogą się powtarzać');
        options.push(label);
    });
    if (options.length < MIN_OPTIONS) throw new PollError('bad_poll', 'Dodaj co najmniej ' + MIN_OPTIONS + ' opcje');
    if (options.length > MAX_OPTIONS) throw new PollError('bad_poll', 'Opcji może być najwyżej ' + MAX_OPTIONS);
    return { question, options, multi: raw.multi === true };
}

// What the chat message under a poll says
const pollMessageBody = question => '📊 ' + question;

// ---------- stores ----------
function createMemoryPollStore() {
    const polls = [];      // { id, scope, messageId, creatorId, question, multi, closed, createdAt, options: [{ id, label, position }] }
    const votes = [];      // { pollId, optionId, userId }
    let nextPollId = 1;
    let nextOptionId = 1;
    return {
        async createPoll({ scope, messageId, creatorId, question, multi, options, now }) {
            const poll = {
                id: nextPollId++, scope, messageId, creatorId, question, multi: !!multi, closed: false, createdAt: now,
                options: options.map((label, position) => ({ id: nextOptionId++, label, position }))
            };
            polls.push(poll);
            return poll.id;
        },
        async getPoll(scope, pollId) {
            const poll = polls.find(p => p.scope === scope && p.id === pollId);
            return poll ? { ...poll, options: poll.options.map(o => ({ ...o })) } : null;
        },
        async pollsForMessages(scope, messageIds) {
            return polls.filter(p => p.scope === scope && messageIds.includes(p.messageId))
                .map(p => ({ ...p, options: p.options.map(o => ({ ...o })) }));
        },
        async votesForPolls(pollIds) { return votes.filter(v => pollIds.includes(v.pollId)).map(v => ({ ...v })); },
        async setVotes(pollId, userId, optionIds) {
            for (let i = votes.length - 1; i >= 0; i--) if (votes[i].pollId === pollId && votes[i].userId === userId) votes.splice(i, 1);
            optionIds.forEach(optionId => votes.push({ pollId, optionId, userId }));
        },
        async closePoll(pollId) { const poll = polls.find(p => p.id === pollId); if (poll) poll.closed = true; },
        async removeVotesOf(scope, userId) {
            const ids = polls.filter(p => p.scope === scope).map(p => p.id);
            for (let i = votes.length - 1; i >= 0; i--) if (votes[i].userId === userId && ids.includes(votes[i].pollId)) votes.splice(i, 1);
        },
        async deleteScope(scope) {
            const ids = polls.filter(p => p.scope === scope).map(p => p.id);
            for (let i = votes.length - 1; i >= 0; i--) if (ids.includes(votes[i].pollId)) votes.splice(i, 1);
            for (let i = polls.length - 1; i >= 0; i--) if (polls[i].scope === scope) polls.splice(i, 1);
        }
    };
}

function createSqlPollStore(db) {
    let ready = null;
    const ensure = () => {
        if (!ready) {
            ready = (async () => {
                const tail = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
                await db.execute(`CREATE TABLE IF NOT EXISTS chat_polls (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    scope VARCHAR(12) NOT NULL,
                    message_id INT NOT NULL,
                    creator_id INT NULL,
                    question VARCHAR(200) NOT NULL,
                    multi TINYINT(1) NOT NULL DEFAULT 0,
                    closed TINYINT(1) NOT NULL DEFAULT 0,
                    created_at DATETIME(3) NOT NULL,
                    UNIQUE KEY uniq_poll_message (scope, message_id),
                    FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE SET NULL
                ) ${tail}`);
                await db.execute(`CREATE TABLE IF NOT EXISTS chat_poll_options (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    poll_id INT NOT NULL,
                    position TINYINT NOT NULL,
                    label VARCHAR(100) NOT NULL,
                    INDEX idx_poll_option_poll (poll_id),
                    FOREIGN KEY (poll_id) REFERENCES chat_polls(id) ON DELETE CASCADE
                ) ${tail}`);
                // user_id is stored so nobody votes twice and a vote can be changed. In the
                // anonymous group it is NEVER emitted; only the named groups show names.
                await db.execute(`CREATE TABLE IF NOT EXISTS chat_poll_votes (
                    poll_id INT NOT NULL,
                    option_id INT NOT NULL,
                    user_id INT NOT NULL,
                    PRIMARY KEY (option_id, user_id),
                    INDEX idx_poll_vote_user (poll_id, user_id),
                    FOREIGN KEY (poll_id) REFERENCES chat_polls(id) ON DELETE CASCADE,
                    FOREIGN KEY (option_id) REFERENCES chat_poll_options(id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ${tail}`);
            })().catch(err => { ready = null; throw err; });
        }
        return ready;
    };
    const rows = async (sql, params) => { await ensure(); const [result] = await db.execute(sql, params || []); return result; };
    const toPoll = (r, options) => ({
        id: r.id, scope: r.scope, messageId: r.message_id, creatorId: r.creator_id, question: r.question,
        multi: !!r.multi, closed: !!r.closed, createdAt: new Date(r.created_at).getTime(), options
    });
    const optionsFor = async pollIds => {
        if (!pollIds.length) return new Map();
        const result = await rows(
            `SELECT id, poll_id, position, label FROM chat_poll_options WHERE poll_id IN (${pollIds.map(() => '?').join(',')}) ORDER BY poll_id, position`,
            pollIds
        );
        const byPoll = new Map();
        result.forEach(r => {
            if (!byPoll.has(r.poll_id)) byPoll.set(r.poll_id, []);
            byPoll.get(r.poll_id).push({ id: r.id, label: r.label, position: r.position });
        });
        return byPoll;
    };
    return {
        async createPoll({ scope, messageId, creatorId, question, multi, options, now }) {
            const created = await rows(
                'INSERT INTO chat_polls (scope, message_id, creator_id, question, multi, created_at) VALUES (?, ?, ?, ?, ?, ?)',
                [scope, messageId, creatorId, question, multi ? 1 : 0, new Date(now)]
            );
            const id = created.insertId;
            for (let position = 0; position < options.length; position++) {
                await rows('INSERT INTO chat_poll_options (poll_id, position, label) VALUES (?, ?, ?)', [id, position, options[position]]);
            }
            return id;
        },
        async getPoll(scope, pollId) {
            const result = await rows('SELECT * FROM chat_polls WHERE scope = ? AND id = ?', [scope, pollId]);
            if (!result.length) return null;
            return toPoll(result[0], (await optionsFor([pollId])).get(pollId) || []);
        },
        async pollsForMessages(scope, messageIds) {
            if (!messageIds.length) return [];
            const result = await rows(
                `SELECT * FROM chat_polls WHERE scope = ? AND message_id IN (${messageIds.map(() => '?').join(',')})`,
                [scope, ...messageIds]
            );
            const options = await optionsFor(result.map(r => r.id));
            return result.map(r => toPoll(r, options.get(r.id) || []));
        },
        async votesForPolls(pollIds) {
            if (!pollIds.length) return [];
            const result = await rows(`SELECT poll_id, option_id, user_id FROM chat_poll_votes WHERE poll_id IN (${pollIds.map(() => '?').join(',')})`, pollIds);
            return result.map(r => ({ pollId: r.poll_id, optionId: r.option_id, userId: r.user_id }));
        },
        async setVotes(pollId, userId, optionIds) {
            await rows('DELETE FROM chat_poll_votes WHERE poll_id = ? AND user_id = ?', [pollId, userId]);
            for (const optionId of optionIds) {
                await rows('INSERT IGNORE INTO chat_poll_votes (poll_id, option_id, user_id) VALUES (?, ?, ?)', [pollId, optionId, userId]);
            }
        },
        async closePoll(pollId) { await rows('UPDATE chat_polls SET closed = 1 WHERE id = ?', [pollId]); },
        async removeVotesOf(scope, userId) {
            await rows('DELETE v FROM chat_poll_votes v JOIN chat_polls p ON p.id = v.poll_id WHERE p.scope = ? AND v.user_id = ?', [scope, userId]);
        },
        async deleteScope(scope) { await rows('DELETE FROM chat_polls WHERE scope = ?', [scope]); }
    };
}

// ---------- the polls ----------
function createPolls(store) {
    return {
        clean: cleanPoll,
        pollMessageBody,

        // Attach a poll to a chat message that is already saved
        async create(scope, messageId, creatorId, clean, now = Date.now()) {
            return store.createPoll({ scope, messageId, creatorId, question: clean.question, multi: clean.multi, options: clean.options, now });
        },

        // What each person sees under the messages: Map messageId -> poll view.
        // `names` (Map userId -> name) switches names on: pass it for the named groups, never for the
        // anonymous room. A vote by somebody who is not in `names` is left out of the names but still counted.
        async viewsFor(scope, messageIds, viewerId, { names } = {}) {
            const views = new Map();
            const found = await store.pollsForMessages(scope, messageIds);
            if (!found.length) return views;
            const votes = await store.votesForPolls(found.map(p => p.id));
            found.forEach(poll => {
                const own = votes.filter(v => v.pollId === poll.id);
                const options = poll.options.slice().sort((a, b) => a.position - b.position).map(option => {
                    const forOption = own.filter(v => v.optionId === option.id);
                    const view = { id: option.id, label: option.label, count: forOption.length, mine: forOption.some(v => v.userId === viewerId) };
                    if (names) {
                        view.voters = forOption.map(v => names.get(v.userId)).filter(Boolean).sort((a, b) => a.localeCompare(b, 'pl'));
                    }
                    return view;
                });
                views.set(poll.messageId, {
                    id: poll.id,
                    question: poll.question,
                    multi: poll.multi,
                    closed: poll.closed,
                    canClose: !poll.closed && poll.creatorId !== null && poll.creatorId === viewerId,
                    voters: new Set(own.map(v => v.userId)).size,
                    showNames: !!names,
                    options
                });
            });
            return views;
        },

        async get(scope, pollId) {
            const poll = Number.isInteger(pollId) && pollId > 0 ? await store.getPoll(scope, pollId) : null;
            if (!poll) throw new PollError('not_found', 'Nie znaleziono ankiety');
            return poll;
        },

        // Replace this person's choice. [] takes the vote back. Only the options of this poll count.
        async vote(poll, userId, rawOptionIds) {
            if (poll.closed) throw new PollError('closed', 'Ta ankieta jest już zamknięta');
            if (!Array.isArray(rawOptionIds)) throw new PollError('bad_vote', 'Wybierz odpowiedź');
            const ids = [];
            rawOptionIds.forEach(value => {
                const id = Number(value);
                if (!Number.isInteger(id) || !poll.options.some(o => o.id === id)) throw new PollError('bad_vote', 'Nieprawidłowa odpowiedź');
                if (!ids.includes(id)) ids.push(id);
            });
            if (!poll.multi && ids.length > 1) throw new PollError('bad_vote', 'W tej ankiecie można wybrać jedną odpowiedź');
            await store.setVotes(poll.id, userId, ids);
        },

        // Only the person who made it
        async close(poll, userId) {
            if (poll.creatorId === null || poll.creatorId !== userId) throw new PollError('forbidden', 'Tylko autor może zamknąć ankietę');
            if (!poll.closed) await store.closePoll(poll.id);
        },

        removeVotesOf: (scope, userId) => store.removeVotesOf(scope, userId),
        deleteScope: scope => store.deleteScope(scope)
    };
}

// The one the app uses: MariaDB, or memory in demo mode
let shared = null;
function getPolls() {
    if (!shared) shared = createPolls(DEMO_MODE ? createMemoryPollStore() : createSqlPollStore(pool));
    return shared;
}

module.exports = {
    getPolls, createPolls, createMemoryPollStore, createSqlPollStore, cleanPoll, pollMessageBody, PollError,
    MAX_QUESTION, MAX_OPTION, MIN_OPTIONS, MAX_OPTIONS
};
