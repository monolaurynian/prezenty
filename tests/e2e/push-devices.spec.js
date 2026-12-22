'use strict';
/**
 * "Twoje urządzenia z powiadomieniami" (Ustawienia): the person's own push
 * devices, with a way to remove them.
 *  - lib/push-devices.js turns stored subscriptions into something safe to
 *    show: a friendly name and a date, never the endpoint (a per-device secret);
 *  - GET /api/notifications/devices and DELETE .../:id are signed-in only;
 *  - the page lists the devices, marks this one, and removes one or all others.
 */
const path = require('path');
const { test, expect } = require('../fixtures');

const ROOT = path.join(__dirname, '..', '..');
const STUBBED = ['lib/db.js', 'lib/webpush-config.js'].map(rel => require.resolve(path.join(ROOT, rel)));
const PUSH = require.resolve(path.join(ROOT, 'lib', 'push.js'));
const DEVICES = require.resolve(path.join(ROOT, 'lib', 'push-devices.js'));
const saved = {};
let lib;

test.beforeAll(() => {
    STUBBED.concat(PUSH, DEVICES).forEach(file => { saved[file] = require.cache[file]; delete require.cache[file]; });
    const stub = (file, exports) => { require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
    stub(STUBBED[0], { DEMO_MODE: true, pool: {} });
    stub(STUBBED[1], { webpush: null });
    lib = require(DEVICES);
});

test.afterAll(() => {
    STUBBED.concat(PUSH, DEVICES).forEach(file => {
        if (saved[file]) require.cache[file] = saved[file]; else delete require.cache[file];
    });
});

test.describe('lib/push-devices', () => {
    test('push service host -> a friendly name', () => {
        expect(lib.deviceLabel('fcm.googleapis.com')).toBe('Chrome / Android');
        expect(lib.deviceLabel('web.push.apple.com')).toBe('Safari / iPhone lub Mac');
        expect(lib.deviceLabel('updates.push.services.mozilla.com')).toBe('Firefox');
        expect(lib.deviceLabel('wns2-par02p.notify.windows.com')).toBe('Edge / Windows');
        expect(lib.deviceLabel('something.example')).toBe('Inne urządzenie');
        expect(lib.deviceLabel(undefined)).toBe('Inne urządzenie');
    });

    test('describeDevices: no endpoint leaves, this device is marked, newest first', () => {
        const rows = [
            { id: 1, endpoint: 'https://fcm.googleapis.com/fcm/send/SECRET-ONE', created_at: '2026-01-01T10:00:00Z' },
            { id: 2, endpoint: 'https://web.push.apple.com/SECRET-TWO', created_at: '2026-03-01T10:00:00Z' },
            { id: 3, endpoint: 'https://fcm.googleapis.com/fcm/send/SECRET-THREE', created_at: '2026-02-01T10:00:00Z' }
        ];
        const devices = lib.describeDevices(rows, 'https://fcm.googleapis.com/fcm/send/SECRET-THREE');
        expect(devices.map(d => d.id)).toEqual([2, 3, 1]);
        expect(devices.find(d => d.id === 3).current).toBe(true);
        expect(devices.filter(d => d.current)).toHaveLength(1);
        expect(JSON.stringify(devices)).not.toContain('SECRET');
        expect(Object.keys(devices[0]).sort()).toEqual(['current', 'id', 'label', 'registeredAt']);
        expect(lib.describeDevices(rows, null).some(d => d.current)).toBe(false);
        expect(lib.describeDevices(undefined, null)).toEqual([]);
    });
});

test.describe('devices API (demo server: no database)', () => {
    test('signed in: an empty list, never cached', async ({ request }) => {
        const response = await request.get('/api/notifications/devices');
        expect(response.status()).toBe(200);
        expect(response.headers()['cache-control']).toContain('no-store');
        expect(await response.json()).toEqual({ devices: [] });
    });

    test('a bad id is rejected before anything else', async ({ request }) => {
        expect((await request.delete('/api/notifications/devices/abc')).status()).toBe(400);
        expect((await request.delete('/api/notifications/devices/0')).status()).toBe(400);
        expect((await request.delete('/api/notifications/devices/-3')).status()).toBe(400);
    });

    test('signed out: 401 for both', async ({ playwright, baseURL }) => {
        const anonymous = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
        expect((await anonymous.get('/api/notifications/devices')).status()).toBe(401);
        expect((await anonymous.delete('/api/notifications/devices/1')).status()).toBe(401);
        await anonymous.dispose();
    });
});

test.describe('Ustawienia: the devices list', () => {
    const devices = [
        { id: 11, label: 'Chrome / Android', registeredAt: '2026-03-01T10:00:00.000Z', current: true },
        { id: 12, label: 'Safari / iPhone lub Mac', registeredAt: '2026-02-01T10:00:00.000Z', current: false },
        { id: 13, label: 'Safari / iPhone lub Mac', registeredAt: '2026-01-01T10:00:00.000Z', current: false }
    ];

    async function open(page, expandAccordion = true) {
        const calls = [];
        await page.route('**/api/notifications/devices', route => route.fulfill({
            status: 200, contentType: 'application/json', body: JSON.stringify({ devices })
        }));
        await page.route('**/api/notifications/devices/*', route => {
            calls.push(route.request().method() + ' ' + new URL(route.request().url()).pathname + new URL(route.request().url()).search);
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, removed: 1 }) });
        });
        await page.goto('/ustawienia');
        await expect(page.locator('#notifDevices .device-row')).toHaveCount(3);
        if (expandAccordion) await page.locator('#notifDevices .device-title').click();
        return calls;
    }

    test('lists every device, marks this one, newest first', async ({ page }) => {
        await open(page, false);
        const accordion = page.locator('#notifDevices details.device-accordion');
        await expect(accordion).not.toHaveAttribute('open', '');
        await expect(accordion.locator('.device-title')).toContainText('(3)');
        await accordion.locator('.device-title').click();
        const rows = page.locator('#notifDevices .device-row');
        await expect(rows.first()).toBeVisible();
        await expect(rows.nth(0)).toContainText('Chrome / Android');
        await expect(rows.nth(0).locator('.device-badge')).toHaveText('to urządzenie');
        await expect(page.locator('#notifDevices .device-badge')).toHaveCount(1);
        await expect(rows.nth(1)).toContainText('dodano');
    });

    test('settings links to the deployments status page', async ({ page }) => {
        await page.goto('/ustawienia');
        await expect(page.getByRole('link', { name: /Otwórz status wdrożeń/ })).toHaveAttribute('href', '/deploy');
    });

    test('removing one device asks first, then calls DELETE for that id', async ({ page }) => {
        const calls = await open(page);
        page.once('dialog', dialog => dialog.dismiss());
        await page.locator('#notifDevices .device-row').nth(1).getByRole('button', { name: /Usuń/ }).click();
        expect(calls).toEqual([]);   // dismissed: nothing sent

        page.once('dialog', dialog => dialog.accept());
        await page.locator('#notifDevices .device-row').nth(1).getByRole('button', { name: /Usuń/ }).click();
        await expect.poll(() => calls).toEqual(['DELETE /api/notifications/devices/12']);
    });

    test('"remove the others" keeps this device', async ({ page }) => {
        const calls = await open(page);
        page.once('dialog', dialog => dialog.accept());
        await page.getByRole('button', { name: 'Usuń pozostałe urządzenia' }).click();
        await expect.poll(() => calls).toEqual(['DELETE /api/notifications/devices/11?others=1']);
    });

    test('fits a 320px phone', async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        await open(page);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
    });
});
