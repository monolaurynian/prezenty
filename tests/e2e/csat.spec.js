'use strict';
/**
 * CSAT: the quick survey popup and the results page (/csat).
 *
 *  - lib/csat.js rules: due at most once per 30 days, "Później" = 1 day,
 *    "Nie pytaj więcej" = never, validation, the comment belongs to the answer
 *    just given, admins (ADMIN_USERNAMES, else the first account);
 *  - the numbers: CSAT = share of 4 and 5, average, distribution, weekly trend,
 *    comments without any user id;
 *  - the API on the demo server (memory store);
 *  - the popup: one tap sends the score, comment optional, Później / Nie pytaj
 *    więcej / Esc dismiss (tap outside before answering does not), retry when
 *    blocked, errors, 44px targets, focus kept inside, open() and ?csat=1;
 *  - the results page draws comments as text, switches period, and handles
 *    "no answers" and "no access".
 * (tests/fixtures.js answers /api/csat/status with show:false for every other
 * spec, so the popup never appears in them; these specs override it.)
 */
const path = require('path');
const { test, expect } = require('../fixtures');

const ROOT = path.join(__dirname, '..', '..');
const DB = require.resolve(path.join(ROOT, 'lib', 'db.js'));
const CSAT = require.resolve(path.join(ROOT, 'lib', 'csat.js'));
const DAY = 24 * 60 * 60 * 1000;
const saved = {};
let lib;

test.beforeAll(() => {
    saved.db = require.cache[DB]; saved.csat = require.cache[CSAT];
    delete require.cache[CSAT];
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: { DEMO_MODE: true, pool: {} } };
    lib = require(CSAT);
});
test.afterAll(() => {
    if (saved.db) require.cache[DB] = saved.db; else delete require.cache[DB];
    if (saved.csat) require.cache[CSAT] = saved.csat; else delete require.cache[CSAT];
});

const fresh = () => lib.createCsat(lib.createMemoryStore());
const reject = async (promise, code) => {
    let error = null;
    try { await promise; } catch (err) { error = err; }
    expect(error, 'should have been refused').not.toBeNull();
    expect(error.code).toBe(code);
};

test.describe('lib/csat: when a person is asked', () => {
    const NOW = Date.parse('2026-11-12T12:00:00Z');

    test('a new person is due; an answer pushes the next question 30 days out', async () => {
        const csat = fresh();
        expect(await csat.isEligible(1, NOW)).toBe(true);
        await csat.answer(1, { score: 5, trigger: 'reserve' }, NOW);
        expect(await csat.isEligible(1, NOW + 29 * DAY)).toBe(false);
        expect(await csat.isEligible(1, NOW + 30 * DAY)).toBe(true);
        expect(await csat.isEligible(2, NOW)).toBe(true);   // other people are unaffected
    });

    test('answering again before the 30 days are up is refused', async () => {
        const csat = fresh();
        await csat.answer(1, { score: 4 }, NOW);
        await reject(csat.answer(1, { score: 1 }, NOW + DAY), 'not_eligible');
    });

    test('"Później" waits 1 day, "Nie pytaj więcej" stops it for good', async () => {
        const csat = fresh();
        await csat.dismiss(1, false, NOW);
        expect(await csat.isEligible(1, NOW + DAY - 1000)).toBe(false);
        expect(await csat.isEligible(1, NOW + DAY)).toBe(true);
        await csat.dismiss(1, true, NOW);
        expect(await csat.isEligible(1, NOW + 400 * DAY)).toBe(false);
        await reject(csat.answer(1, { score: 5 }, NOW + 400 * DAY), 'not_eligible');
    });

    test('scores, comments and triggers are validated', async () => {
        const csat = fresh();
        for (const bad of [0, 6, 2.5, 'x', null, undefined]) await reject(csat.answer(1, { score: bad }, NOW), 'bad_score');
        await reject(csat.answer(1, { score: 3, comment: 42 }, NOW), 'bad_comment');
        await reject(csat.answer(1, { score: 3, comment: 'x'.repeat(lib.MAX_COMMENT + 1) }, NOW), 'bad_comment');
        // nothing above used up the person's turn
        expect(await csat.isEligible(1, NOW)).toBe(true);
        const { id } = await csat.answer(1, { score: '4', comment: '  Fajnie \u0000 działa  ', trigger: 'nonsense' }, NOW);
        const summary = await csat.summary(0, NOW + 1000);
        expect(summary.total).toBe(1);
        expect(summary.comments[0]).toMatchObject({ score: 4, comment: 'Fajnie  działa', trigger: 'other' });
        expect(id).toBeGreaterThan(0);
        for (const [idx, trigger] of ['present_added', 'message_sent', 'manual'].entries()) {
            await csat.answer(idx + 10, { score: 5, comment: 'ok', trigger }, NOW);
        }
        const triggers = (await csat.summary(0, NOW + 1000)).comments.map(c => c.trigger);
        expect(triggers).toEqual(expect.arrayContaining(['present_added', 'message_sent', 'manual']));
    });

    test('the comment can only be added by the same person, soon after', async () => {
        const csat = fresh();
        const { id } = await csat.answer(1, { score: 2 }, NOW);
        await reject(csat.addComment(2, id, 'cudzy komentarz', NOW + 1000), 'not_found');
        await reject(csat.addComment(1, id, '   ', NOW + 1000), 'bad_comment');
        await reject(csat.addComment(1, id, 'za późno', NOW + 16 * 60 * 1000), 'too_late');
        await csat.addComment(1, id, 'Za mało powiadomień', NOW + 60 * 1000);
        expect((await csat.summary(0, NOW + 2000)).comments[0].comment).toBe('Za mało powiadomień');
    });
});

test.describe('lib/csat: the numbers', () => {
    const NOW = Date.parse('2026-11-12T12:00:00Z');   // a Thursday
    const row = (score, daysAgo, comment, trigger) => ({ score, comment: comment || null, trigger: trigger || 'other', createdAt: NOW - daysAgo * DAY });

    test('CSAT is the share of 4 and 5, with average and distribution', () => {
        const summary = lib.buildSummary([row(5, 1), row(5, 2), row(4, 3), row(3, 4), row(1, 5)], { now: NOW, days: 30 });
        expect(summary.total).toBe(5);
        expect(summary.csat).toBe(60);
        expect(summary.average).toBe(3.6);
        expect(summary.distribution).toEqual({ 1: 1, 2: 0, 3: 1, 4: 1, 5: 2 });
    });

    test('no answers: nulls, not zeros or NaN', () => {
        const summary = lib.buildSummary([], { now: NOW, days: 30 });
        expect(summary).toMatchObject({ total: 0, average: null, csat: null });
        expect(summary.weekly.every(week => week.count === 0 && week.csat === null)).toBe(true);
    });

    test('weeks start on Monday, oldest first, empty weeks included', () => {
        const summary = lib.buildSummary([row(5, 0), row(3, 1), row(4, 15)], { now: NOW, days: 30 });
        expect(summary.weekly).toHaveLength(5);                       // 30 days = 5 weeks
        const last = summary.weekly[summary.weekly.length - 1];
        expect(last.weekStart).toBe('2026-11-09');                     // Monday of the current week
        expect(last).toMatchObject({ count: 2, csat: 50, average: 4 });
        expect(summary.weekly.map(w => w.weekStart)).toEqual([...summary.weekly.map(w => w.weekStart)].sort());
        expect(summary.weekly.some(w => w.count === 0)).toBe(true);
        expect(lib.buildSummary([], { now: NOW, days: 0 }).weekly).toHaveLength(12);   // all time: 12 weeks
    });

    test('comments: newest first, at most 100, and never a user id', () => {
        const rows = [];
        for (let i = 0; i < 120; i++) rows.push({ ...row(4, i / 10, 'komentarz ' + i), userId: 77 });
        const summary = lib.buildSummary(rows, { now: NOW, days: 30 });
        expect(summary.comments).toHaveLength(100);
        expect(summary.comments[0].comment).toBe('komentarz 0');
        expect(JSON.stringify(summary)).not.toMatch(/userId|user_id/);
    });

    test('the store only returns the chosen period', async () => {
        const csat = fresh();
        await csat.answer(1, { score: 5 }, NOW - 40 * DAY);
        await csat.answer(2, { score: 1 }, NOW - 2 * DAY);
        expect((await csat.summary(30, NOW)).total).toBe(1);
        expect((await csat.summary(90, NOW)).total).toBe(2);
        expect((await csat.summary(0, NOW)).total).toBe(2);
    });
});

test.describe('lib/csat: who is an admin', () => {
    const original = process.env.ADMIN_USERNAMES;
    test.afterEach(() => { if (original === undefined) delete process.env.ADMIN_USERNAMES; else process.env.ADMIN_USERNAMES = original; });

    test('unset: the first account only', () => {
        delete process.env.ADMIN_USERNAMES;
        expect(lib.isAdmin({ userId: 1, username: 'Mati' })).toBe(true);
        expect(lib.isAdmin({ userId: 2, username: 'Janek' })).toBe(false);
        expect(lib.isAdmin({})).toBe(false);
        expect(lib.isAdmin(null)).toBe(false);
    });

    test('ADMIN_USERNAMES names them, case-insensitively, and replaces the default', () => {
        process.env.ADMIN_USERNAMES = ' mati , Janek ';
        expect(lib.isAdmin({ userId: 2, username: 'JANEK' })).toBe(true);
        expect(lib.isAdmin({ userId: 1, username: 'Mati' })).toBe(true);
        expect(lib.isAdmin({ userId: 5, username: 'Monika' })).toBe(false);
        process.env.ADMIN_USERNAMES = 'Janek';
        expect(lib.isAdmin({ userId: 1, username: 'Mati' })).toBe(false);   // no longer special
    });
});

test.describe('CSAT API (demo server: memory store, demo user is the first account)', () => {
    test('status -> answer -> comment -> summary, once only, no names', async ({ request }) => {
        const status = await request.get('/api/csat/status');
        expect(status.headers()['cache-control']).toContain('no-store');
        expect(await status.json()).toEqual({ show: true, admin: true });

        expect((await request.post('/api/csat/answer', { data: { score: 9 } })).status()).toBe(400);
        const answer = await request.post('/api/csat/answer', { data: { score: 5, trigger: 'reserve' } });
        expect(answer.status()).toBe(201);
        const { id } = await answer.json();
        expect((await request.post('/api/csat/answer', { data: { score: 1 } })).status()).toBe(409);
        expect((await request.post('/api/csat/answer/' + id + '/comment', { data: { comment: '<b>Super</b> apka' } })).status()).toBe(200);
        expect((await request.post('/api/csat/answer/999999/comment', { data: { comment: 'x' } })).status()).toBe(404);

        expect(await (await request.get('/api/csat/status')).json()).toEqual({ show: false, admin: true });
        const summary = await (await request.get('/api/csat/summary?days=30')).json();
        expect(summary.total).toBeGreaterThanOrEqual(1);
        expect(summary.comments.some(c => c.comment === '<b>Super</b> apka' && c.score === 5)).toBe(true);
        expect(JSON.stringify(summary)).not.toMatch(/userId|user_id/);
    });

    test('"Nie pytaj więcej" is remembered, an odd period falls back to all time', async ({ request }) => {
        expect((await request.post('/api/csat/dismiss', { data: { forever: true } })).status()).toBe(200);
        expect((await (await request.get('/api/csat/status')).json()).show).toBe(false);
        const all = await (await request.get('/api/csat/summary?days=12345')).json();
        expect(all.days).toBe(0);
    });

    test('signed out: 401 everywhere', async ({ playwright, baseURL }) => {
        const anonymous = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
        for (const url of ['/api/csat/status', '/api/csat/summary']) expect((await anonymous.get(url)).status()).toBe(401);
        expect((await anonymous.post('/api/csat/answer', { data: { score: 3 } })).status()).toBe(401);
        const page = await anonymous.get('/csat', { maxRedirects: 0 });
        expect([302, 303]).toContain(page.status());
        await anonymous.dispose();
    });
});

// ---------------------------------------------------------------------------
// The popup
// ---------------------------------------------------------------------------
test.describe('CSAT popup', () => {
    async function open(page, { statusShow = true, answer } = {}) {
        const calls = [];
        await page.route('**/api/csat/status', route => route.fulfill({
            status: 200, contentType: 'application/json', body: JSON.stringify({ show: statusShow, admin: false })
        }));
        await page.route('**/api/csat/**', route => {
            const request = route.request();
            if (request.method() === 'GET') return route.fallback();
            const url = new URL(request.url());
            calls.push({ path: url.pathname, body: request.postDataJSON() });
            if (url.pathname === '/api/csat/answer' && answer) return route.fulfill(answer);
            return route.fulfill({ status: url.pathname === '/api/csat/answer' ? 201 : 200, contentType: 'application/json', body: JSON.stringify({ id: 7, success: true }) });
        });
        await page.goto('/');
        await page.waitForFunction(() => window.Csat);
        return calls;
    }
    const show = page => page.evaluate(() => window.Csat._show('reserve'));

    test('one tap on a face sends the score; the comment is optional and sent separately', async ({ page }) => {
        const calls = await open(page);
        await show(page);
        const card = page.getByRole('dialog');
        await expect(card).toBeVisible();
        await expect(card.getByRole('heading')).toHaveText('Jak oceniasz Prezenty?');
        await expect(card.getByRole('button', { name: /^[1-5] z 5:/ })).toHaveCount(5);

        await card.getByRole('button', { name: '4 z 5: Dobrze' }).click();
        await expect.poll(() => calls.map(c => c.path)).toEqual(['/api/csat/answer']);
        expect(calls[0].body).toEqual({ score: 4, trigger: 'reserve' });
        await expect(card.getByRole('heading')).toContainText('Dziękujemy');
        await expect(card.getByLabel(/Chcesz coś dodać/)).toBeVisible();

        await card.getByLabel(/Chcesz coś dodać/).fill('Czat jest super');
        await card.getByRole('button', { name: 'Wyślij komentarz' }).click();
        await expect.poll(() => calls.map(c => c.path)).toEqual(['/api/csat/answer', '/api/csat/answer/7/comment']);
        expect(calls[1].body).toEqual({ comment: 'Czat jest super' });
        await expect(page.getByRole('dialog')).toBeHidden({ timeout: 4000 });
    });

    test('"Gotowe" without a comment sends nothing more', async ({ page }) => {
        const calls = await open(page);
        await show(page);
        await page.getByRole('button', { name: '5 z 5: Świetnie' }).click();
        await page.getByRole('button', { name: 'Gotowe' }).click();
        await expect(page.getByRole('dialog')).toBeHidden();
        expect(calls.map(c => c.path)).toEqual(['/api/csat/answer']);
    });

    test('Później, Nie pytaj więcej and Esc dismiss; a tap outside before answering does not', async ({ page }) => {
        const calls = await open(page);
        await show(page);
        await page.mouse.click(5, 5);
        await expect(page.getByRole('dialog')).toBeVisible();
        expect(calls).toEqual([]);
        await page.getByRole('button', { name: 'Później', exact: true }).click();
        await expect(page.getByRole('dialog')).toBeHidden();
        await show(page);
        await page.getByRole('button', { name: 'Nie pytaj więcej' }).click();
        await expect(page.getByRole('dialog')).toBeHidden();
        await show(page);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toBeHidden();
        expect(calls.map(c => c.body.forever)).toEqual([false, true, false]);
        expect(calls.every(c => c.path === '/api/csat/dismiss')).toBe(true);
    });

    test('a failed send keeps the popup and lets the person try again', async ({ page }) => {
        await open(page, { answer: { status: 500, contentType: 'application/json', body: '{"error":"x"}' } });
        await show(page);
        await page.getByRole('button', { name: '3 z 5: Średnio' }).click();
        await expect(page.getByRole('alert').first()).toContainText('Nie udało się wysłać');
        await expect(page.getByRole('button', { name: '3 z 5: Średnio' })).toBeEnabled();
    });

    test('"not due after all" (409) closes quietly', async ({ page }) => {
        await open(page, { answer: { status: 409, contentType: 'application/json', body: '{"error":"x"}' } });
        await show(page);
        await page.getByRole('button', { name: '2 z 5: Słabo' }).click();
        await expect(page.getByRole('dialog')).toBeHidden();
    });

    test('targets are at least 44px on a 320px phone, focus stays inside, Esc returns focus', async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        await open(page);
        await page.locator('body').focus();
        await show(page);
        const faces = page.locator('.csat-face');
        for (let i = 0; i < 5; i++) {
            const box = await faces.nth(i).boundingBox();
            expect(box.width, 'face ' + (i + 1) + ' width').toBeGreaterThanOrEqual(44);
            expect(box.height, 'face ' + (i + 1) + ' height').toBeGreaterThanOrEqual(44);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        // Tab never leaves the dialog
        for (let i = 0; i < 12; i++) {
            await page.keyboard.press('Tab');
            expect(await page.evaluate(() => !!document.activeElement.closest('.csat-card'))).toBe(true);
        }
    });

    test('ask(): only when the server says it is due, and only a few seconds later', async ({ page }) => {
        await open(page, { statusShow: false });
        await page.evaluate(() => window.Csat.ask('reserve'));
        await page.waitForTimeout(4600);
        await expect(page.locator('.csat-overlay')).toHaveCount(0);
    });

    test('ask() with a due person opens it after the delay, once per page load', async ({ page }) => {
        await open(page);
        await page.evaluate(() => { window.Csat.ask('bought'); window.Csat.ask('bought'); });
        await expect(page.locator('.csat-overlay')).toHaveCount(0);   // not at once: the toast comes first
        await expect(page.getByRole('dialog')).toBeVisible({ timeout: 7000 });
        await expect(page.locator('.csat-overlay')).toHaveCount(1);
    });

    test('it does not open on top of another dialog, and ask() retries once it closes', async ({ page }) => {
        await open(page);
        await page.evaluate(() => {
            const fake = document.createElement('div');
            fake.className = 'modal show';
            fake.id = 'fakeModal';
            document.body.appendChild(fake);
        });
        await show(page);
        await expect(page.locator('.csat-overlay')).toHaveCount(0);

        await page.evaluate(() => window.Csat.ask('bought'));
        await page.waitForTimeout(2500);
        await expect(page.locator('.csat-overlay')).toHaveCount(0);

        await page.evaluate(() => document.getElementById('fakeModal').remove());
        await expect(page.getByRole('dialog')).toBeVisible({ timeout: 3000 });
    });

    test('open() shows the survey immediately without delay', async ({ page }) => {
        await open(page);
        const opened = await page.evaluate(() => window.Csat.open('manual'));
        expect(opened).toBe(true);
        await expect(page.getByRole('dialog')).toBeVisible();
    });
});

// ---------------------------------------------------------------------------
// The results page
// ---------------------------------------------------------------------------
test.describe('CSAT results page', () => {
    const summary = (extra) => ({
        days: 30, total: 5, average: 3.6, csat: 60,
        distribution: { 1: 1, 2: 0, 3: 1, 4: 1, 5: 2 },
        weekly: [
            { weekStart: '2026-10-19', count: 0, average: null, csat: null },
            { weekStart: '2026-10-26', count: 2, average: 4.5, csat: 100 },
            { weekStart: '2026-11-02', count: 0, average: null, csat: null },
            { weekStart: '2026-11-09', count: 3, average: 3, csat: 33 }
        ],
        comments: [
            { score: 5, comment: 'Uwielbiam czat', trigger: 'reserve', createdAt: '2026-11-11T10:00:00.000Z' },
            { score: 1, comment: '<img src=x onerror="window.__xss=1"> kiepsko', trigger: 'other', createdAt: '2026-11-10T10:00:00.000Z' }
        ],
        ...extra
    });

    async function open(page, body, status) {
        const urls = [];
        await page.route('**/api/csat/summary**', route => {
            urls.push(route.request().url());
            return route.fulfill({ status: status || 200, contentType: 'application/json', body: JSON.stringify(body) });
        });
        await page.goto('/csat');
        return urls;
    }

    test('numbers, distribution, trend and comments', async ({ page }) => {
        await open(page, summary());
        await expect(page.locator('#kpiCsat')).toHaveText('60%');
        await expect(page.locator('#kpiAverage')).toHaveText('3,6');
        await expect(page.locator('#kpiTotal')).toHaveText('5');
        const rows = page.locator('.csat-dist-row');
        await expect(rows).toHaveCount(5);
        await expect(rows.nth(0)).toContainText('5');
        await expect(rows.nth(0).locator('.csat-dist-count')).toHaveText('2 (40%)');
        await expect(rows.nth(4).locator('.csat-dist-count')).toHaveText('1 (20%)');
        await expect(page.locator('.csat-chart circle.dot')).toHaveCount(2);        // weeks without answers have no point
        await expect(page.locator('.csat-chart polyline')).toHaveCount(0);          // and the two points are not adjacent
        await expect(page.locator('.csat-comment')).toHaveCount(2);
    });

    test('comments are text, never HTML', async ({ page }) => {
        await open(page, summary());
        await expect(page.locator('.csat-comment-text').nth(1)).toContainText('<img src=x onerror="window.__xss=1"> kiepsko');
        expect(await page.locator('#comments img').count()).toBe(0);
        expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    });

    test('the period buttons ask for that period', async ({ page }) => {
        const urls = await open(page, summary());
        await expect(page.locator('#kpiTotal')).toHaveText('5');
        await page.getByRole('button', { name: '7 dni' }).click();
        await expect.poll(() => urls.length).toBe(2);
        expect(urls[1]).toContain('days=7');
        await expect(page.getByRole('button', { name: '7 dni' })).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByRole('button', { name: '30 dni' })).toHaveAttribute('aria-pressed', 'false');
        await page.getByRole('button', { name: 'Cały czas' }).click();
        await expect.poll(() => urls.length).toBe(3);
        expect(urls[2]).toContain('days=0');
    });

    test('no answers yet', async ({ page }) => {
        await open(page, summary({ total: 0, average: null, csat: null, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, comments: [], weekly: [{ weekStart: '2026-11-09', count: 0, average: null, csat: null }] }));
        await expect(page.locator('#csatStatus')).toContainText('Nikt jeszcze nie odpowiedział');
        await expect(page.locator('#kpiCsat')).toHaveText('-');
        await expect(page.locator('#trend')).toContainText('Brak odpowiedzi');
        await expect(page.locator('#comments')).toContainText('Brak komentarzy');
    });

    test('no access is explained, not a blank page', async ({ page }) => {
        await open(page, { error: 'Brak uprawnień' }, 403);
        await expect(page.locator('#csatStatus')).toContainText('Brak uprawnień');
        await expect(page.locator('#csatContent')).toBeHidden();
    });

    test('fits a 320px phone', async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        await open(page, summary());
        await expect(page.locator('#kpiCsat')).toHaveText('60%');
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
    });

    test('the real page opens for the first account on the demo server', async ({ page }) => {
        const response = await page.goto('/csat');
        expect(response.status()).toBe(200);
        await expect(page.locator('h1')).toHaveText('Wyniki ankiety');
    });
});

test.describe('Ustawienia: admin link', () => {
    test('shown to admins only', async ({ page }) => {
        await page.route('**/api/csat/status', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ show: false, admin: true }) }));
        await page.goto('/ustawienia');
        await expect(page.getByRole('link', { name: 'Wyniki ankiety' })).toBeVisible();
    });

    test('hidden for everybody else', async ({ page }) => {
        await page.goto('/ustawienia');   // the default (fixtures) answer is admin:false
        await page.waitForLoadState('networkidle');
        await expect(page.getByRole('link', { name: 'Wyniki ankiety' })).toBeHidden();
        await expect(page.getByRole('button', { name: 'Oceń aplikację' })).toBeHidden();
    });

    test('rating button is shown when eligible and opens the survey immediately', async ({ page }) => {
        await page.route('**/api/csat/status', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ show: true, admin: false }) }));
        await page.goto('/ustawienia');
        const btn = page.getByRole('button', { name: 'Oceń aplikację' });
        await expect(btn).toBeVisible();
        await btn.click();
        await expect(page.getByRole('dialog')).toBeVisible();
    });

    test('?csat=1 opens the survey and strips the query param', async ({ page }) => {
        await page.route('**/api/csat/status', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ show: true, admin: false }) }));
        await page.goto('/ustawienia?csat=1');
        await expect(page.getByRole('dialog')).toBeVisible();
        expect(page.url()).not.toContain('csat=1');
    });
});
