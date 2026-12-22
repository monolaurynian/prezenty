// CSAT: the quick "how do you rate Prezenty?" survey and its results.
//
// Rules (agreed with the user):
//  - one question, 1-5 (five faces), an optional comment afterwards;
//  - asked after a meaningful action, at most once every 30 days per person;
//    "Później" snoozes for 1 day, "Nie pytaj więcej" stops it for good;
//  - answers are stored with the person (so nobody is asked twice) but the
//    results page never shows a name: totals, trend and comments only;
//  - the results are for admins only (ADMIN_USERNAMES, else the first account).
//
// The logic works on a small "store" so it runs the same way over MariaDB
// (production) and in memory (demo mode and the tests).
const { DEMO_MODE, pool } = require('./db');

const DAY_MS = 24 * 60 * 60 * 1000;
const COOLDOWN_DAYS = 30;          // after an answer
const SNOOZE_DAYS = 1;             // after "Później"
const MAX_COMMENT = 1000;
const COMMENT_WINDOW_MS = 15 * 60 * 1000;   // the comment belongs to the answer just given
const TRIGGERS = ['reserve', 'bought', 'present_added', 'message_sent', 'manual', 'other'];
const FIRST_ACCOUNT_ID = 1;
const WEEKS_SHOWN = 12;

class CsatError extends Error {
    constructor(code, message) { super(message || code); this.code = code; }
}

// ---------- who may see the results ----------
function adminNames() {
    return String(process.env.ADMIN_USERNAMES || '')
        .split(',').map(name => name.trim().toLowerCase()).filter(Boolean);
}

// ADMIN_USERNAMES=Mati,Janek names the admins; unset = the first account.
function isAdmin(session) {
    if (!session || !session.userId) return false;
    const names = adminNames();
    if (names.length) return names.includes(String(session.username || '').toLowerCase());
    return Number(session.userId) === FIRST_ACCOUNT_ID;
}

// ---------- validation ----------
function cleanComment(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw new CsatError('bad_comment', 'Komentarz musi być tekstem');
    // eslint-disable-next-line no-control-regex
    const text = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
    if (!text) return null;
    if (text.length > MAX_COMMENT) throw new CsatError('bad_comment', 'Komentarz jest za długi');
    return text;
}

function cleanScore(value) {
    const score = Number(value);
    if (!Number.isInteger(score) || score < 1 || score > 5) throw new CsatError('bad_score', 'Ocena musi być od 1 do 5');
    return score;
}

// ---------- stores ----------
function createMemoryStore() {
    const state = new Map();     // userId -> { next, optedOut }
    const responses = [];        // { id, userId, score, comment, trigger, createdAt(ms) }
    let nextId = 1;
    return {
        async getState(userId) { return state.get(userId) || { next: null, optedOut: false }; },
        async setState(userId, patch) { state.set(userId, { ...(state.get(userId) || { next: null, optedOut: false }), ...patch }); },
        async insertResponse(row) { const saved = { id: nextId++, ...row }; responses.push(saved); return saved.id; },
        async getResponse(id) { return responses.find(r => r.id === id) || null; },
        async setComment(id, comment) { const r = responses.find(x => x.id === id); if (r) r.comment = comment; },
        async listResponses(sinceMs) { return responses.filter(r => r.createdAt >= sinceMs).map(r => ({ ...r })); }
    };
}

function createSqlStore(db) {
    let ready = null;
    const ensure = () => {
        if (!ready) {
            ready = (async () => {
                await db.execute(`
                    CREATE TABLE IF NOT EXISTS csat_responses (
                        id INT AUTO_INCREMENT PRIMARY KEY,
                        user_id INT NULL,
                        score TINYINT NOT NULL,
                        comment VARCHAR(1000) NULL,
                        trigger_name VARCHAR(20) NOT NULL,
                        created_at DATETIME(3) NOT NULL,
                        INDEX idx_csat_created (created_at),
                        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
                    )`);
                await db.execute(`
                    CREATE TABLE IF NOT EXISTS csat_state (
                        user_id INT NOT NULL PRIMARY KEY,
                        next_eligible_at DATETIME(3) NULL,
                        opted_out TINYINT(1) NOT NULL DEFAULT 0,
                        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                    )`);
            })().catch(err => { ready = null; throw err; });
        }
        return ready;
    };
    return {
        async getState(userId) {
            await ensure();
            const [rows] = await db.execute('SELECT next_eligible_at, opted_out FROM csat_state WHERE user_id = ?', [userId]);
            if (!rows.length) return { next: null, optedOut: false };
            return { next: rows[0].next_eligible_at ? new Date(rows[0].next_eligible_at).getTime() : null, optedOut: !!rows[0].opted_out };
        },
        async setState(userId, patch) {
            await ensure();
            const current = await this.getState(userId);
            const next = patch.next !== undefined ? patch.next : current.next;
            const optedOut = patch.optedOut !== undefined ? patch.optedOut : current.optedOut;
            await db.execute(
                'INSERT INTO csat_state (user_id, next_eligible_at, opted_out) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE next_eligible_at = VALUES(next_eligible_at), opted_out = VALUES(opted_out)',
                [userId, next ? new Date(next) : null, optedOut ? 1 : 0]
            );
        },
        async insertResponse(row) {
            await ensure();
            const [result] = await db.execute(
                'INSERT INTO csat_responses (user_id, score, comment, trigger_name, created_at) VALUES (?, ?, ?, ?, ?)',
                [row.userId, row.score, row.comment, row.trigger, new Date(row.createdAt)]
            );
            return result.insertId;
        },
        async getResponse(id) {
            await ensure();
            const [rows] = await db.execute('SELECT id, user_id, score, comment, trigger_name, created_at FROM csat_responses WHERE id = ?', [id]);
            if (!rows.length) return null;
            const r = rows[0];
            return { id: r.id, userId: r.user_id, score: r.score, comment: r.comment, trigger: r.trigger_name, createdAt: new Date(r.created_at).getTime() };
        },
        async setComment(id, comment) {
            await ensure();
            await db.execute('UPDATE csat_responses SET comment = ? WHERE id = ?', [comment, id]);
        },
        async listResponses(sinceMs) {
            await ensure();
            const [rows] = await db.execute(
                'SELECT id, score, comment, trigger_name, created_at FROM csat_responses WHERE created_at >= ? ORDER BY created_at ASC',
                [new Date(sinceMs)]
            );
            return rows.map(r => ({ id: r.id, score: r.score, comment: r.comment, trigger: r.trigger_name, createdAt: new Date(r.created_at).getTime() }));
        }
    };
}

// ---------- the survey ----------
function createCsat(store) {
    return {
        // Should this person be asked now?
        async isEligible(userId, now = Date.now()) {
            const state = await store.getState(userId);
            if (state.optedOut) return false;
            return !state.next || state.next <= now;
        },

        async answer(userId, input, now = Date.now()) {
            const score = cleanScore(input && input.score);
            const comment = cleanComment(input && input.comment);
            const trigger = TRIGGERS.includes(input && input.trigger) ? input.trigger : 'other';
            const state = await store.getState(userId);
            // Not asked right now (answered recently, snoozed, or opted out): refuse a replay
            if (state.optedOut || (state.next && state.next > now)) throw new CsatError('not_eligible', 'Ankieta nie jest teraz dostępna');
            const id = await store.insertResponse({ userId, score, comment, trigger, createdAt: now });
            await store.setState(userId, { next: now + COOLDOWN_DAYS * DAY_MS });
            return { id };
        },

        // The optional comment, sent after the score: only the person who answered,
        // only for the answer just given
        async addComment(userId, id, value, now = Date.now()) {
            const comment = cleanComment(value);
            if (!comment) throw new CsatError('bad_comment', 'Komentarz jest pusty');
            const response = await store.getResponse(Number(id));
            if (!response || Number(response.userId) !== Number(userId)) throw new CsatError('not_found', 'Nie znaleziono odpowiedzi');
            if (now - response.createdAt > COMMENT_WINDOW_MS) throw new CsatError('too_late', 'Za późno na komentarz');
            await store.setComment(response.id, comment);
        },

        // "Później" (forever = false) or "Nie pytaj więcej" (forever = true)
        async dismiss(userId, forever, now = Date.now()) {
            if (forever) await store.setState(userId, { optedOut: true });
            else await store.setState(userId, { next: now + SNOOZE_DAYS * DAY_MS });
        },

        async summary(days, now = Date.now()) {
            const period = Number(days) > 0 ? Number(days) : 0;
            const since = period ? now - period * DAY_MS : 0;
            const rows = await store.listResponses(since);
            return buildSummary(rows, { now, days: period });
        }
    };
}

// ---------- the numbers ----------
function weekStart(ms) {
    const date = new Date(ms);
    const day = (date.getUTCDay() + 6) % 7;                    // Monday = 0
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day);
}

const round1 = value => Math.round(value * 10) / 10;
const share = (good, total) => (total ? Math.round((good / total) * 100) : null);

// rows: [{ score, comment, trigger, createdAt(ms) }] -> everything the results page shows
function buildSummary(rows, { now = Date.now(), days = 0 } = {}) {
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let sum = 0;
    rows.forEach(row => { distribution[row.score]++; sum += row.score; });
    const total = rows.length;

    // Weeks, oldest first, empty ones included so the chart has no gaps
    const lastWeek = weekStart(now);
    const weeksBack = days ? Math.min(WEEKS_SHOWN, Math.ceil(days / 7)) : WEEKS_SHOWN;
    const weeks = [];
    for (let i = weeksBack - 1; i >= 0; i--) weeks.push({ start: lastWeek - i * 7 * DAY_MS, count: 0, sum: 0, good: 0 });
    rows.forEach(row => {
        const bucket = weeks.find(week => week.start === weekStart(row.createdAt));
        if (!bucket) return;
        bucket.count++; bucket.sum += row.score; if (row.score >= 4) bucket.good++;
    });

    return {
        days,
        total,
        average: total ? round1(sum / total) : null,
        csat: share(distribution[4] + distribution[5], total),
        distribution,
        weekly: weeks.map(week => ({
            weekStart: new Date(week.start).toISOString().slice(0, 10),
            count: week.count,
            average: week.count ? round1(week.sum / week.count) : null,
            csat: share(week.good, week.count)
        })),
        comments: rows
            .filter(row => row.comment)
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, 100)
            .map(row => ({ score: row.score, comment: row.comment, trigger: row.trigger, createdAt: new Date(row.createdAt).toISOString() }))
    };
}

// The one the app uses: MariaDB, or memory in demo mode
const csat = createCsat(DEMO_MODE ? createMemoryStore() : createSqlStore(pool));

module.exports = {
    csat, createCsat, createMemoryStore, createSqlStore, buildSummary, isAdmin, CsatError,
    COOLDOWN_DAYS, SNOOZE_DAYS, MAX_COMMENT, TRIGGERS
};
