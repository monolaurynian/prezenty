'use strict';
/**
 * Presence dots on a person's avatar (recipients-list.js presenceDot):
 * green = online (seen within 5 min), yellow = seen within the last hour,
 * red = offline. The server sends `presence` ('online' | 'recent' | 'offline')
 * and still sends the boolean `online`, which is the fallback for older answers.
 *
 * The persistent cache (localStorage, recipients-sync.js) does not keep who is
 * online. A page drawn from that cache used to show every dot red ("offline")
 * until something redrew the list, which never happened. Now an unknown state
 * draws nothing, and the background refresh paints the real one.
 */
const { test, expect } = require('../fixtures');
const { openPage } = require('../helpers/pages');

test.describe('presence dots', () => {
    test('three states, each with its colour and tooltip', async ({ page }) => {
        await openPage(page, { path: '/recipients', name: 'recipients', ready: '.present-name' });
        const dots = await page.evaluate(() => ({
            online: presenceDot({ presence: 'online', online: true }),
            recent: presenceDot({ presence: 'recent', online: false }),
            offline: presenceDot({ presence: 'offline', online: false }),
            legacyOnline: presenceDot({ online: true }),
            legacyOffline: presenceDot({ online: false }),
            unknown: presenceDot({})
        }));
        expect(dots.online).toEqual({ color: '#4CAF50', title: 'Online' });
        expect(dots.recent).toEqual({ color: '#FFC107', title: 'Ostatnia aktywność w ciągu godziny' });
        expect(dots.offline).toEqual({ color: '#F44336', title: 'Offline' });
        expect(dots.legacyOnline).toEqual(dots.online);
        expect(dots.legacyOffline).toEqual(dots.offline);
        expect(dots.unknown, 'no data is not "offline"').toBeNull();
    });

    test('a list drawn from the persistent cache shows no red dot, then the refresh paints the real state', async ({ page }) => {
        const person = { id: 7, name: 'Ala Testowa', identified_by: 5, identified_by_username: 'ala', profile_picture: null };
        // What saveToPersistentCache keeps: no online / presence
        await page.addInitScript((cached) => {
            localStorage.setItem('recipientsCache', JSON.stringify({
                timestamp: Date.now(),
                data: { recipients: [cached], presents: [], identificationStatus: { isIdentified: false, userId: 1, username: 'e2e', name: null } }
            }));
        }, person);
        // The light presence request that every cache-drawn list makes (delayed, so
        // the "from cache" moment is observable)
        await page.route('**/api/recipients', async route => {
            await new Promise(resolve => setTimeout(resolve, 1200));
            await route.fulfill({
                status: 200, contentType: 'application/json',
                body: JSON.stringify([{ ...person, online: false, presence: 'recent' }])
            });
        });
        await page.goto('/recipients');

        const dot = page.locator('.presence-dot[data-presence-id="7"]');
        await expect(dot).toBeAttached();
        // From the cache: nothing is claimed about this person
        expect(await dot.evaluate(el => getComputedStyle(el).display)).toBe('none');

        // The fresh answer arrives: yellow (seen within the hour), visible
        await expect.poll(() => dot.evaluate(el => getComputedStyle(el).display), { timeout: 8000 }).toBe('block');
        expect(await dot.evaluate(el => el.style.background)).toContain('rgb(255, 193, 7)');
        await expect(dot).toHaveAttribute('title', 'Ostatnia aktywność w ciągu godziny');
    });

    test('updatePresenceDots recolours dots in place and leaves unknown ones alone', async ({ page }) => {
        await openPage(page, { path: '/recipients', name: 'recipients', ready: '.present-name' });
        const result = await page.evaluate(() => {
            const host = document.createElement('div');
            host.innerHTML = presenceDotHTML({ id: 91, online: false, presence: 'offline' }) + presenceDotHTML({ id: 92 });
            document.body.appendChild(host);
            updatePresenceDots([{ id: 91, presence: 'online' }, { id: 92 }]);
            const read = id => { const el = host.querySelector('[data-presence-id="' + id + '"]'); return { display: el.style.display, title: el.title }; };
            return { first: read(91), second: read(92) };
        });
        expect(result.first).toEqual({ display: 'block', title: 'Online' });
        expect(result.second.display).toBe('none');
    });
});