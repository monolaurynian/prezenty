'use strict';
/**
 * Pictures in named group chats (lib/chat-images.js, lib/chat-groups.js, routes/chat-groups.js,
 * public/chat-photos.js).
 *
 *  - what is stored is never the sender's own file: decoded and re-encoded as WebP, at most
 *    1600 px, upright, with no EXIF; only JPG, PNG, WebP and GIF are accepted (no SVG), and an
 *    animated GIF stays animated;
 *  - only members can fetch a picture, and not the ones sent before they joined; a group that
 *    disappears takes its pictures with it; a failed save leaves no orphan file;
 *  - the API on the demo server (upload, fetch, limits, signed out);
 *  - the page: the button only in named groups, the preview, sending with and without a
 *    caption, the full-screen viewer.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { test, expect } = require('../fixtures');
const ROOT = path.join(__dirname, '..', '..');
const DB = require.resolve(path.join(ROOT, 'lib', 'db.js'));
const GROUPS = require.resolve(path.join(ROOT, 'lib', 'chat-groups.js'));
const IMAGES = require.resolve(path.join(ROOT, 'lib', 'chat-images.js'));
const saved = {};
let lib;
let images;
test.beforeAll(() => {
    saved.db = require.cache[DB]; saved.groups = require.cache[GROUPS]; saved.images = require.cache[IMAGES];
    delete require.cache[GROUPS]; delete require.cache[IMAGES];
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: { DEMO_MODE: true, pool: {} } };
    lib = require(GROUPS);
    images = require(IMAGES);
});
test.afterAll(() => {
    if (saved.db) require.cache[DB] = saved.db; else delete require.cache[DB];
    if (saved.groups) require.cache[GROUPS] = saved.groups; else delete require.cache[GROUPS];
    if (saved.images) require.cache[IMAGES] = saved.images; else delete require.cache[IMAGES];
});

const USERS = ['Mati', 'Janek', 'Gosia', 'Marta'].map((username, i) => ({ id: i + 1, username }));
const NOW = Date.parse('2026-11-12T12:00:00Z');
const solid = (width, height, background = '#cc00aa') => sharp({ create: { width, height, channels: 3, background } });
const jpeg = (width, height) => solid(width, height).jpeg().toBuffer();
const png = (width, height) => solid(width, height).png().toBuffer();
async function animatedGif() {
    const raw = Buffer.concat([Buffer.alloc(1200, 10), Buffer.alloc(1200, 120), Buffer.alloc(1200, 240)]);
    return sharp(raw, { raw: { width: 20, height: 60, channels: 3, pageHeight: 20 } }).gif({ loop: 0, delay: [100, 100, 100] }).toBuffer();
}
async function reject(promise, code) {
    let error = null;
    try { await promise; } catch (err) { error = err; }
    expect(error, 'should have been refused').not.toBeNull();
    expect(error.code).toBe(code);
}

// A picture store that keeps names in memory, so the logic can be checked without a disk
function fakeImages() {
    const files = new Map();
    let counter = 0;
    return {
        files,
        async save(buffer) { const name = 'pic' + (++counter) + '.webp'; files.set(name, buffer); return name; },
        filePath: name => (files.has(name) ? '/fake/' + name : null),
        async remove(names) { names.forEach(name => files.delete(name)); }
    };
}
function fresh(overrides = {}) {
    const pushes = [];
    const fake = fakeImages();
    const store = lib.createMemoryStore(() => USERS);
    Object.assign(store, overrides);
    const groups = lib.createChatGroups(store, { notify: async push => { pushes.push(push); }, images: fake });
    return { groups, pushes, fake };
}
const PIC = { buffer: Buffer.from('webp-bytes'), width: 800, height: 600 };

// ---------------------------------------------------------------------------
test.describe('lib/chat-images: what is stored', () => {
    test('a big picture is shrunk to 1600 px on the long side and becomes a WebP', async () => {
        const out = await images.processUpload(await jpeg(3000, 2000));
        expect([out.width, out.height]).toEqual([1600, 1067]);
        const meta = await sharp(out.buffer).metadata();
        expect(meta.format).toBe('webp');
        expect([meta.width, meta.height]).toEqual([1600, 1067]);
        const small = await images.processUpload(await png(120, 80));
        expect([small.width, small.height]).toEqual([120, 80]);          // never enlarged
    });
    test('EXIF (camera, position) does not survive, and a turned photo is turned upright', async () => {
        const withExif = await solid(300, 100, '#00aa00').withExif({ IFD0: { Copyright: 'SECRET-CAMERA' } }).jpeg().toBuffer();
        expect(withExif.toString('latin1')).toContain('SECRET-CAMERA');
        const out = await images.processUpload(withExif);
        expect(out.buffer.toString('latin1')).not.toContain('SECRET-CAMERA');
        expect((await sharp(out.buffer).metadata()).exif).toBeUndefined();
        const sideways = await solid(300, 100, '#0000ff').jpeg().withMetadata({ orientation: 6 }).toBuffer();
        const upright = await images.processUpload(sideways);
        expect([upright.width, upright.height]).toEqual([100, 300]);
    });
    test('an animated GIF stays animated', async () => {
        const out = await images.processUpload(await animatedGif());
        const meta = await sharp(out.buffer, { animated: true }).metadata();
        expect(meta.format).toBe('webp');
        expect(meta.pages).toBe(3);
        expect([out.width, out.height]).toEqual([20, 20]);
    });
    test('SVG, plain text, empty and damaged files are refused', async () => {
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
        const damaged = (await jpeg(200, 200)).subarray(0, 300);
        for (const bad of [svg, Buffer.from('hello'), Buffer.alloc(0), damaged, null, 'text']) {
            await reject(images.processUpload(bad), 'bad_image');
        }
    });
});

test.describe('lib/chat-images: files and limits', () => {
    test('files get random names, no half-written file is left, and only our own names resolve', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prezenty-img-test-'));
        try {
            const disk = images.createDiskStorage(path.join(dir, 'sub'));
            const name = await disk.save(Buffer.from('abc'));
            expect(name).toMatch(images.FILE_NAME);
            expect(fs.readFileSync(disk.filePath(name)).toString()).toBe('abc');
            expect(fs.readdirSync(path.join(dir, 'sub'))).toEqual([name]);
            for (const bad of ['../x.webp', 'abc.webp', name + '.tmp', '', null, undefined, 42, '/etc/passwd', name.replace('.webp', '.php')]) {
                expect(disk.filePath(bad)).toBeNull();
            }
            await disk.remove([name, 'nope.webp', '../../etc/passwd', null]);
            expect(fs.readdirSync(path.join(dir, 'sub'))).toEqual([]);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
    test('12 uploads a minute per person, counted separately, and the window slides', async () => {
        const t0 = 1_000_000;
        for (let i = 0; i < images.UPLOADS_PER_MINUTE; i++) expect(images.uploadRateAllows(9001, t0 + i)).toBe(true);
        expect(images.uploadRateAllows(9001, t0 + 100)).toBe(false);
        expect(images.uploadRateAllows(9002, t0 + 100)).toBe(true);
        expect(images.uploadRateAllows(9001, t0 + 61000)).toBe(true);
    });
});

// ---------------------------------------------------------------------------
test.describe('lib/chat-groups: pictures', () => {
    test('a picture (with or without a caption) is a message: shown to members, counted as unread, pushed', async () => {
        const { groups, pushes, fake } = fresh();
        const { id } = await groups.create(1, { name: 'Zdjęcia', memberIds: [2, 3] }, NOW);
        const bare = await groups.sendImage(1, id, PIC, undefined, NOW + 1000);
        const captioned = await groups.sendImage(1, id, PIC, '  Tak wygląda  ', NOW + 2000);
        expect(fake.files.size).toBe(2);
        const opened = await groups.open(2, id);
        expect(opened.messages.map(m => [m.id, m.body, m.image && m.image.width, m.image && m.image.height]))
            .toEqual([[bare.id, '', 800, 600], [captioned.id, 'Tak wygląda', 800, 600]]);
        expect(opened.messages[0].image.url).toBe('/api/wiadomosci/groups/' + id + '/images/' + bare.id);
        expect(JSON.stringify(opened)).not.toMatch(/pic\d+\.webp/);                    // the file name stays on the server
        expect(pushes.map(p => p.preview)).toEqual(['📷 Zdjęcie', '📷 Tak wygląda']);
        expect(await groups.unreadTotal(3)).toBe(2);
        const row = (await groups.listForUser(3))[0];
        expect(row.lastBody).toBe('Mati: 📷 Tak wygląda');
        expect(row.unreadCount).toBe(2);
    });
    test('somebody outside the group cannot send; nothing is stored; a long caption is refused before any file is saved', async () => {
        const { groups, fake } = fresh();
        const { id } = await groups.create(1, { name: 'Tajne', memberIds: [2] }, NOW);
        await reject(groups.sendImage(3, id, PIC, '', NOW), 'not_found');
        await reject(groups.sendImage(1, id, PIC, 'x'.repeat(lib.MAX_BODY + 1), NOW), 'bad_body');
        await reject(groups.sendImage(1, id, PIC, 42, NOW), 'bad_body');
        await reject(groups.sendImage(1, 'g999', PIC, '', NOW), 'not_found');
        expect(fake.files.size).toBe(0);
    });
    test('when the message cannot be saved the file is not left behind', async () => {
        const { groups, fake } = fresh({ addMessage: async () => { throw new Error('db down'); } });
        const { id } = await groups.create(1, { name: 'Awaria', memberIds: [2] }, NOW);
        let error = null;
        try { await groups.sendImage(1, id, PIC, '', NOW); } catch (err) { error = err; }
        expect(error && error.message).toBe('db down');
        expect(fake.files.size).toBe(0);
    });
    test('only members get the file, and not for pictures sent before they joined', async () => {
        const { groups } = fresh();
        const { id } = await groups.create(1, { name: 'Prezent', memberIds: [2] }, NOW);
        const early = await groups.sendImage(1, id, PIC, '', NOW + 1000);
        await groups.addMembers(1, id, [3], NOW + 2000);
        const late = await groups.sendImage(1, id, PIC, '', NOW + 3000);
        expect((await groups.imageFile(2, id, early.id)).file).toMatch(/^\/fake\/pic1/);
        expect((await groups.imageFile(3, id, late.id)).file).toMatch(/^\/fake\/pic2/);
        await reject(groups.imageFile(3, id, early.id), 'not_found');     // Gosia joined after it
        await reject(groups.imageFile(4, id, early.id), 'not_found');     // not in the group at all
        await reject(groups.imageFile(2, 'g999', early.id), 'not_found');
        await reject(groups.imageFile(2, 'zzz', early.id), 'not_found');
        await reject(groups.imageFile(2, id, 9999), 'not_found');
        const text = await groups.send(1, id, 'tylko tekst', NOW + 4000);
        await reject(groups.imageFile(2, id, text.id), 'not_found');      // a text message has no picture
    });
    test('a picture is only reachable through its own group', async () => {
        const { groups } = fresh();
        const a = await groups.create(1, { name: 'A', memberIds: [2] }, NOW);
        const b = await groups.create(1, { name: 'B', memberIds: [3] }, NOW);
        const sent = await groups.sendImage(1, a.id, PIC, '', NOW + 1000);
        expect((await groups.imageFile(1, a.id, sent.id)).file).toBeTruthy();
        await reject(groups.imageFile(1, b.id, sent.id), 'not_found');
    });
    test('when the last person leaves, the group and its pictures go', async () => {
        const { groups, fake } = fresh();
        const { id } = await groups.create(1, { name: 'Kończy się', memberIds: [2] }, NOW);
        await groups.sendImage(1, id, PIC, '', NOW + 1000);
        await groups.sendImage(2, id, PIC, '', NOW + 2000);
        expect(fake.files.size).toBe(2);
        expect((await groups.removeMember(1, id, 1)).deleted).toBe(false);
        expect(fake.files.size).toBe(2);
        expect((await groups.removeMember(2, id, 2)).deleted).toBe(true);
        expect(fake.files.size).toBe(0);
    });
    test('without a picture store, a picture is refused', async () => {
        const groups = lib.createChatGroups(lib.createMemoryStore(() => USERS), {});
        const { id } = await groups.create(1, { name: 'Bez', memberIds: [2] }, NOW);
        await reject(groups.sendImage(1, id, PIC, '', NOW), 'no_images');
    });
});

// ---------------------------------------------------------------------------
// The API on the demo server
// ---------------------------------------------------------------------------
const { E2E_IMAGES_DIR: DEMO_IMAGES_DIR } = require('../helpers/start-demo-server');
const fileCount = () => (fs.existsSync(DEMO_IMAGES_DIR) ? fs.readdirSync(DEMO_IMAGES_DIR).length : 0);
async function newGroup(request, name = 'Zdjęcia API') {
    const created = await request.post('/api/wiadomosci/groups', { data: { name, memberIds: [2] } });
    expect(created.status()).toBe(201);
    return (await created.json()).id;
}
const upload = (request, id, buffer, extra = {}) => request.post('/api/wiadomosci/groups/' + id + '/images', {
    multipart: { image: { name: extra.name || 'foto.jpg', mimeType: extra.mimeType || 'image/jpeg', buffer }, ...(extra.caption !== undefined ? { caption: extra.caption } : {}) }
});

test.describe('named groups: pictures API', () => {
    test('upload, list, fetch: a shrunk WebP that only the group can get', async ({ request, playwright, baseURL }) => {
        const id = await newGroup(request);
        const sent = await upload(request, id, await jpeg(3000, 2000), { caption: 'Co sądzicie?' });
        expect(sent.status()).toBe(201);
        const { id: messageId } = await sent.json();

        const data = await (await request.get('/api/wiadomosci/groups/' + id)).json();
        expect(data.messages).toHaveLength(1);
        expect(data.messages[0]).toMatchObject({ id: messageId, body: 'Co sądzicie?', fromMe: true });
        expect(data.messages[0].image).toEqual({ url: '/api/wiadomosci/groups/' + id + '/images/' + messageId, width: 1600, height: 1067 });
        expect(JSON.stringify(data)).not.toMatch(/\.webp/);

        const file = await request.get(data.messages[0].image.url);
        expect(file.status()).toBe(200);
        expect(file.headers()['content-type']).toBe('image/webp');
        expect(file.headers()['x-content-type-options']).toBe('nosniff');
        expect(file.headers()['cache-control']).toMatch(/private/);
        const meta = await sharp(await file.body()).metadata();
        expect([meta.format, meta.width, meta.height]).toEqual(['webp', 1600, 1067]);

        const list = await (await request.get('/api/wiadomosci/threads')).json();
        expect(list.threads.find(t => t.id === id).lastBody).toBe('Ty: 📷 Co sądzicie?');

        const anonymous = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
        expect((await anonymous.get(data.messages[0].image.url)).status()).toBe(401);
        expect((await anonymous.post('/api/wiadomosci/groups/' + id + '/images', { multipart: { image: { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(10, 10) } } })).status()).toBe(401);
        await anonymous.dispose();
    });

    test('a picture without a caption; a missing file; things that are not pictures; too big', async ({ request }) => {
        const id = await newGroup(request);
        expect((await upload(request, id, await png(40, 30), { name: 'a.png', mimeType: 'image/png' })).status()).toBe(201);
        expect((await request.post('/api/wiadomosci/groups/' + id + '/images', { multipart: { caption: 'bez pliku' } })).status()).toBe(400);
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
        const refused = await upload(request, id, svg, { name: 'x.png', mimeType: 'image/png' });   // the label lies
        expect(refused.status()).toBe(400);
        expect((await refused.json()).error).toMatch(/zdjęci/);
        expect((await upload(request, id, Buffer.from('to nie jest zdjęcie'), { name: 'x.jpg' })).status()).toBe(400);
        const huge = await upload(request, id, crypto.randomBytes(images.MAX_UPLOAD_BYTES + 1024), { name: 'big.png', mimeType: 'image/png' });
        expect(huge.status()).toBe(413);
        expect((await huge.json()).error).toMatch(/max 8 MB/);
        expect((await upload(request, id, await png(40, 30), { name: 'a.png', mimeType: 'image/png', caption: 'x'.repeat(2001) })).status()).toBe(400);
        const messages = (await (await request.get('/api/wiadomosci/groups/' + id)).json()).messages;
        expect(messages).toHaveLength(1);                                           // only the first one went through
    });

    test('a group or message that is not there, or has no picture, is a 404', async ({ request }) => {
        const id = await newGroup(request);
        const text = await (await request.post('/api/wiadomosci/groups/' + id + '/messages', { data: { body: 'tekst' } })).json();
        const other = await newGroup(request, 'Druga');
        const sent = await (await upload(request, id, await jpeg(50, 50))).json();
        expect((await upload(request, 'g999999', await jpeg(50, 50))).status()).toBe(404);
        expect((await upload(request, 'x', await jpeg(50, 50))).status()).toBe(404);
        for (const url of [
            '/api/wiadomosci/groups/' + id + '/images/' + text.id,       // text only
            '/api/wiadomosci/groups/' + id + '/images/99999',
            '/api/wiadomosci/groups/' + id + '/images/abc',
            '/api/wiadomosci/groups/' + id + '/images/0',
            '/api/wiadomosci/groups/' + other + '/images/' + sent.id,    // wrong group
            '/api/wiadomosci/groups/g999999/images/' + sent.id
        ]) {
            expect((await request.get(url)).status(), url).toBe(404);
        }
    });

    test('an uploader who is not in the group is turned away before the file is read', async ({ request }) => {
        const response = await request.post('/api/wiadomosci/groups/g999999/images', { multipart: { image: { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(20, 20) } } });
        expect(response.status()).toBe(404);
    });

    test('when the group disappears its picture files are deleted', async ({ request }) => {
        const id = await newGroup(request, 'Do usunięcia');
        const before = fileCount();
        expect((await upload(request, id, await jpeg(60, 40))).status()).toBe(201);
        expect((await upload(request, id, await jpeg(60, 40))).status()).toBe(201);
        expect(fileCount()).toBe(before + 2);
        expect((await request.delete('/api/wiadomosci/groups/' + id + '/members/2')).status()).toBe(200);   // the admin removes the other person
        expect((await (await request.delete('/api/wiadomosci/groups/' + id + '/members/1')).json())).toMatchObject({ deleted: true });
        expect(fileCount()).toBe(before);
    });
});

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------
test.describe('pictures on /wiadomosci', () => {
    test('the button is only in named groups; pick, preview, send with a caption, zoom, close', async ({ page, request }) => {
        const id = await newGroup(request, 'Zdjęcia UI');
        await page.goto('/wiadomosci?rozmowa=' + id);
        await expect(page.locator('#chatTitle')).toContainText('Zdjęcia UI');
        const attach = page.locator('#attachBtn');
        await expect(attach).toBeVisible();
        await expect(attach).toHaveAccessibleName('Dodaj zdjęcie');

        // a wrong kind of file is turned away on the spot
        await page.setInputFiles('#attachInput', { name: 'notatki.txt', mimeType: 'text/plain', buffer: Buffer.from('hej') });
        await expect(page.locator('#attachPreview')).toBeHidden();

        // pick one: a small preview, and Send works without any text
        await page.setInputFiles('#attachInput', { name: 'Choinka.png', mimeType: 'image/png', buffer: await png(900, 600) });
        await expect(page.locator('#attachPreview')).toBeVisible();
        await expect(page.locator('#attachName')).toHaveText('Choinka.png');
        await expect(page.locator('#replyBtn')).toBeEnabled();

        // take it back
        await page.locator('#attachRemove').click();
        await expect(page.locator('#attachPreview')).toBeHidden();
        await expect(page.locator('#replyBtn')).toBeDisabled();

        // pick again and send it with a caption
        await page.setInputFiles('#attachInput', { name: 'Choinka.png', mimeType: 'image/png', buffer: await png(900, 600) });
        await page.locator('#replyBody').fill('Taka choinka?');
        await page.locator('#replyBtn').click();
        const bubble = page.locator('#chatMessages .chat-bubble--photo');
        await expect(bubble).toHaveCount(1);
        await expect(bubble.locator('.chat-photo-caption')).toHaveText('Taka choinka?');
        await expect(page.locator('#attachPreview')).toBeHidden();
        await expect(page.locator('#replyBody')).toHaveValue('');
        const photo = bubble.locator('img');
        await expect(photo).toHaveAttribute('alt', /Zdjęcie od/);
        await expect.poll(() => photo.evaluate(img => img.complete && img.naturalWidth)).toBe(900);

        // a picture without a caption
        await page.setInputFiles('#attachInput', { name: 'Bez.png', mimeType: 'image/png', buffer: await png(200, 300) });
        await page.locator('#replyBtn').click();
        await expect(page.locator('#chatMessages .chat-bubble--photo')).toHaveCount(2);
        await expect(page.locator('#chatMessages .chat-bubble--photo').nth(1).locator('.chat-photo-caption')).toHaveCount(0);

        // zoom: full screen, closes with Escape, focus goes back to the picture
        const first = page.locator('#chatMessages .chat-photo').first();
        await first.click();
        const viewer = page.locator('.photo-viewer');
        await expect(viewer).toBeVisible();
        await expect(viewer.locator('img')).toHaveAttribute('src', /\/images\/\d+$/);
        await expect(viewer.getByRole('button', { name: 'Zamknij' })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(viewer).toBeHidden();
        await expect(first).toBeFocused();
        await first.click();
        await viewer.getByRole('button', { name: 'Zamknij' }).click();
        await expect(viewer).toBeHidden();
        await first.click();
        await viewer.click({ position: { x: 5, y: 5 } });                       // the dark area closes it as well
        await expect(viewer).toBeHidden();

        // the conversation list shows what it was
        await page.locator('#chatView button[title="Wróć do listy rozmów"]').click();
        await expect(page.locator('#threadsList .thread-row--named', { hasText: 'Zdjęcia UI' })).toContainText('📷 Zdjęcie');
    });

    test('a picture you picked stays with its group and is dropped when you leave it', async ({ page, request }) => {
        const id = await newGroup(request, 'Pierwsza UI');
        await page.goto('/wiadomosci?rozmowa=' + id);
        await expect(page.locator('#attachBtn')).toBeVisible();
        await page.setInputFiles('#attachInput', { name: 'a.png', mimeType: 'image/png', buffer: await png(50, 50) });
        await expect(page.locator('#attachPreview')).toBeVisible();
        await page.locator('#chatView button[title="Wróć do listy rozmów"]').click();
        await expect(page.locator('#attachPreview')).toBeHidden();
        await page.locator('#threadsList .thread-row--named', { hasText: 'Pierwsza UI' }).click();
        await expect(page.locator('#chatTitle')).toContainText('Pierwsza UI');
        await expect(page.locator('#attachPreview')).toBeHidden();
        await expect(page.locator('#replyBtn')).toBeDisabled();
    });

    test('the anonymous chats have no picture button', async ({ page }) => {
        await page.goto('/wiadomosci?rozmowa=group');
        await expect(page.locator('#chatView')).toBeVisible();
        await expect(page.locator('#replyBody')).toBeVisible();
        await expect(page.locator('#attachBtn')).toBeHidden();
    });

    test('a failed upload keeps the picture so it can be sent again, and says why', async ({ page, request }) => {
        const id = await newGroup(request, 'Awaria UI');
        await page.goto('/wiadomosci?rozmowa=' + id);
        await expect(page.locator('#attachBtn')).toBeVisible();
        await page.route('**/api/wiadomosci/groups/*/images', route => route.fulfill({ status: 413, contentType: 'application/json', body: JSON.stringify({ error: 'Zdjęcie jest za duże (max 8 MB)' }) }));
        await page.setInputFiles('#attachInput', { name: 'a.png', mimeType: 'image/png', buffer: await png(50, 50) });
        await page.locator('#replyBtn').click();
        await expect(page.locator('#errorToast')).toBeVisible();
        await expect(page.locator('#attachPreview')).toBeVisible();
        await expect(page.locator('#replyBtn')).toBeEnabled();
        await page.unroute('**/api/wiadomosci/groups/*/images');
        await page.locator('#replyBtn').click();
        await expect(page.locator('#chatMessages .chat-bubble--photo')).toHaveCount(1);
    });
});
