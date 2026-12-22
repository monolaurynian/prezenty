'use strict';
/**
 * Home page: clicking a person's name opens ALL their presents, whatever
 * bucket (Dostępne / Moje rezerwacje / Kupione) they are in, with a status.
 *  - who reserved or bought somebody else's present is never named;
 *  - your own list never opens (it is a surprise);
 *  - reserving from the modal updates the row.
 * Plus: the anonymous-message button in the photo preview has a white icon on
 * the recipients page, like on the home page (it came out dark grey).
 */
const { test, expect } = require('../fixtures');

const ME = 1;
function makeData() {
    const recipients = [
        { id: 7, name: 'Ala Testowa', identified_by: 5, identified_by_username: 'ala', profile_picture: null, presence: 'offline', online: false },
        { id: 8, name: 'Bob Bez Konta', identified_by: null, identified_by_username: null, profile_picture: null },
        { id: 9, name: 'Ja Sam', identified_by: ME, identified_by_username: 'e2e', profile_picture: null, presence: 'online', online: true }
    ];
    const present = (id, recipient, title, extra) => ({
        id, title, recipient_id: recipient, comments: null, is_checked: 0, reserved_by: null,
        reserved_by_username: null, created_by: 1, recipient_name: recipients.find(r => r.id === recipient).name, ...extra
    });
    const presents = [
        present(901, 7, 'Dostępny prezent'),
        present(902, 7, 'Zajęty przez kogoś', { reserved_by: 6, reserved_by_username: 'tajny-uzytkownik' }),
        present(903, 7, 'Kupiony przeze mnie', { reserved_by: ME, is_checked: 1 }),
        present(904, 7, 'Zarezerwowany przeze mnie', { reserved_by: ME }),
        present(905, 7, 'Kupiony przez kogoś', { reserved_by: 6, is_checked: 1, reserved_by_username: 'tajny-uzytkownik' }),
        present(906, 8, 'Prezent Boba'),
        present(907, 9, 'Mój własny sekret')
    ];
    return { recipients, presents };
}

async function mockHome(page) {
    const data = makeData();
    await page.route('**/api/recipients-with-presents', route => route.fulfill({
        status: 200, contentType: 'application/json', body: JSON.stringify(data)
    }));
    await page.route('**/api/user/identification', route => route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ isIdentified: true, userId: ME, username: 'e2e', name: 'Ja Sam' })
    }));
    await page.route('**/api/presents/*/reserve', route => {
        const id = Number(route.request().url().match(/presents\/(\d+)\/reserve/)[1]);
        const found = data.presents.find(p => p.id === id);
        if (found && route.request().method() === 'POST') found.reserved_by = ME;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
    });
    return data;
}

test.describe('cumulative progress in settings', () => {
    test('progress rings are on settings, not the home page', async ({ page }) => {
        await page.route('**/api/leaderboard', route => route.fulfill({
            status: 200, contentType: 'application/json',
            body: JSON.stringify({ users: [], cumulativeStats: { totalPresents: 8, boughtPresents: 3, reservedPresents: 2 } })
        }));
        await mockHome(page);
        await page.goto('/');
        await expect(page.locator('#cumulativeProgressSection')).toHaveCount(0);
        await page.goto('/ustawienia');
        const progressFollowsProfile = await page.evaluate(() => {
            const profile = document.getElementById('profileSection');
            const progress = document.getElementById('cumulativeProgressSection');
            return Boolean(profile.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        expect(progressFollowsProfile).toBe(true);

        await expect(page.locator('#reservedStats')).toHaveText('25%');
        await expect(page.locator('#boughtStats')).toHaveText('38%');
        await expect(page.locator('#reservedProgressBar')).toHaveAttribute('aria-valuenow', '25');
        await expect(page.locator('#boughtProgressBar')).toHaveAttribute('aria-valuenow', '38');
        expect(await page.locator('#reservedProgressRing').evaluate(el => el.style.strokeDashoffset)).toBe('75');
        expect(await page.locator('#boughtProgressRing').evaluate(el => el.style.strokeDashoffset)).toBe('62');

        const reserved = await page.locator('#reservedProgressBar').boundingBox();
        const bought = await page.locator('#boughtProgressBar').boundingBox();
        const charts = page.locator('.cumulative-progress-card');
        await expect(charts.nth(0)).toContainText('Zarezerwowane prezenty');
        await expect(charts.nth(1)).toContainText('Kupione prezenty');
        expect(reserved.x).toBeLessThan(bought.x);
        expect(Math.abs(reserved.y - bought.y)).toBeLessThan(1);
    });
});

test.describe('home: a name opens all that person\'s presents', () => {
    test('every present of the person, grouped by status, nobody named', async ({ page }) => {
        await mockHome(page);
        await page.goto('/');
        // The Dostępne list only shows the available one for Ala
        const card = page.locator('#availablePresentsList .home-recipient-card', { hasText: 'Ala Testowa' });
        await expect(card.locator('.home-present-row')).toHaveCount(1);

        await card.locator('.home-name-link').click();
        const modal = page.locator('#personPresentsModal');
        await expect(modal).toBeVisible();
        await expect(modal.locator('.modal-title')).toHaveText('Ala Testowa');
        const rows = modal.locator('.home-present-row');
        await expect(rows).toHaveCount(5);
        // grouped: available, reserved by me, bought by me, reserved by someone, bought by someone
        await expect(rows.nth(0)).toContainText('Dostępny prezent');
        await expect(rows.nth(0).locator('.person-present-status')).toHaveText('Dostępny');
        await expect(rows.nth(1).locator('.person-present-status')).toHaveText('Zarezerwowany przez Ciebie');
        await expect(rows.nth(2).locator('.person-present-status')).toHaveText('Kupiony przez Ciebie');
        await expect(rows.nth(3)).toContainText('Zajęty przez kogoś');
        await expect(rows.nth(3).locator('.person-present-status')).toHaveText('Zarezerwowany');
        await expect(rows.nth(4).locator('.person-present-status')).toHaveText('Kupiony');
        // only the available one can be reserved from here
        await expect(modal.getByRole('button', { name: /Zarezerwuj/ })).toHaveCount(1);
        // who reserved/bought somebody else's present is not shown
        expect(await modal.innerText()).not.toContain('tajny-uzytkownik');
    });

    test('reserving from the modal updates the row', async ({ page }) => {
        await mockHome(page);
        await page.goto('/');
        await page.locator('#availablePresentsList .home-recipient-card', { hasText: 'Ala Testowa' }).locator('.home-name-link').click();
        const modal = page.locator('#personPresentsModal');
        await modal.getByRole('button', { name: /Zarezerwuj/ }).click();
        await expect(modal.getByRole('button', { name: /Zarezerwuj/ })).toHaveCount(0);
        const first = modal.locator('.home-present-row').first();
        await expect(first).toContainText('Dostępny prezent');
        await expect(first.locator('.person-present-status')).toHaveText('Zarezerwowany przez Ciebie');
    });

    test('a person without an account works too, and your own list never opens', async ({ page }) => {
        await mockHome(page);
        await page.goto('/');
        await page.locator('#availablePresentsList .home-recipient-card', { hasText: 'Bob Bez Konta' }).locator('.home-name-link').click();
        await expect(page.locator('#personPresentsModal .home-present-row')).toHaveCount(1);
        // Bootstrap closes on Escape only once focus is inside the dialog (after its fade-in)
        await expect.poll(() => page.evaluate(() => document.getElementById('personPresentsModal').contains(document.activeElement))).toBe(true);
        await page.keyboard.press('Escape');
        await expect(page.locator('#personPresentsModal')).toBeHidden();

        // Your own recipient has no name button in the lists, and asking for it directly does nothing
        await expect(page.locator('.home-name-link', { hasText: 'Ja Sam' })).toHaveCount(0);
        await page.evaluate(() => openPersonPresents(9));
        await expect(page.locator('#personPresentsModal')).toBeHidden();
        expect(await page.locator('body').innerText()).not.toContain('Mój własny sekret');
    });

    test('the name is a real button: reachable by keyboard, no sideways scroll at 320px', async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        await mockHome(page);
        await page.goto('/');
        await page.waitForLoadState('networkidle');
        const name = page.locator('#availablePresentsList .home-name-link', { hasText: 'Ala Testowa' });
        // The lists are redrawn when the data arrives (which drops focus): retry until the key lands
        await expect(async () => {
            await name.focus();
            await page.keyboard.press('Enter');
            await expect(page.locator('#personPresentsModal')).toBeVisible({ timeout: 1500 });
        }).toPass({ timeout: 15000 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
    });
});

test.describe('recipients page: the anonymous-message button in the photo preview', () => {
    test('its icon is white, like on the home page', async ({ page }) => {
        const { recipients, presents } = makeData();
        await page.route('**/api/recipients-with-presents', route => route.fulfill({
            status: 200, contentType: 'application/json', body: JSON.stringify({ recipients: recipients.slice(0, 2), presents: presents.slice(0, 6) })
        }));
        // The demo server's identification state is shared by every spec: pin it, so no
        // "who are you" dialog covers the page
        await page.route('**/api/user/identification', route => route.fulfill({
            status: 200, contentType: 'application/json',
            body: JSON.stringify({ isIdentified: true, userId: ME, username: 'e2e', name: 'Ja Sam' })
        }));
        await page.goto('/recipients');
        await page.locator('.profile-picture-placeholder, .recipient-avatar img').first().click();
        const link = page.locator('#profilePreviewMessageLink');
        await expect(link).toBeVisible();
        const colors = await link.evaluate(el => ({
            text: getComputedStyle(el).color,
            icon: getComputedStyle(el.querySelector('i')).color,
            shadow: getComputedStyle(el.querySelector('i')).textShadow
        }));
        expect(colors.text).toBe('rgb(255, 255, 255)');
        expect(colors.icon).toBe('rgb(255, 255, 255)');
        expect(colors.shadow).toBe('none');
    });
});
