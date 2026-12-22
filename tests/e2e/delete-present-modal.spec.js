'use strict';
/**
 * Retention-oriented "delete present" confirmation popup.
 *
 * Replaces native confirm() with a dialog that warns someone may already have
 * bought/reserved the present, promotes editing ("Edytuj zamiast usuwać") as
 * the primary CTA, keeps "Zostaw prezent" easy to reach, and visually
 * de-emphasizes the actual delete action ("Mimo to usuń prezent").
 */
const { test, expect } = require('../fixtures');
const { openPage, setViewport } = require('../helpers/pages');
const { tabCycle } = require('../helpers/a11y');

const RECIPIENTS = { path: '/recipients', name: 'recipients', ready: '.present-title, .present-name' };

async function expandOwnPresents(page) {
    const toggle = page.locator('button.accordion-button[data-bs-target="#accordion-own-2-collapse"]');
    await expect(toggle).toBeVisible();
    if ((await toggle.getAttribute('class')).includes('collapsed')) {
        await toggle.click();
    }
    await expect(page.locator('#accordion-own-2-collapse')).toHaveClass(/show/);
}

test.describe('delete present confirmation modal', () => {
    test('recipients: discourages deleting, de-emphasizes delete, and shortcuts to edit', async ({ page }) => {
        let nativeDialogSeen = false;
        page.on('dialog', d => { nativeDialogSeen = true; d.dismiss(); });

        const deleteCalls = [];
        await page.route('**/api/presents/*', route => {
            if (route.request().method() === 'DELETE') {
                deleteCalls.push(route.request().url());
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
            }
            return route.continue();
        });

        await setViewport(page, 375, 740);
        await openPage(page, RECIPIENTS);
        await expandOwnPresents(page);

        const trigger = page.locator('button.delete-present-btn[data-present-id]').first();
        const editTrigger = page.locator('button.edit-present-btn[data-present-id]').first();
        const expectedTitle = await editTrigger.getAttribute('data-present-title');
        const expectedComments = (await editTrigger.getAttribute('data-present-comments')) || '';

        await trigger.evaluate(el => el.setAttribute('data-e2e-delete-trigger', '1'));
        await trigger.click();

        expect(nativeDialogSeen).toBe(false);

        const dialog = page.locator('.dp-modal-card[role="dialog"]');
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('Zanim usuniesz prezent');
        await expect(dialog).toContainText('Ktoś mógł już go kupić');
        await expect(dialog).toContainText(expectedTitle);

        const editBtn = dialog.getByRole('button', { name: 'Edytuj zamiast usuwać' });
        const keepBtn = dialog.getByRole('button', { name: 'Zostaw prezent', exact: true });
        const deleteBtn = dialog.getByRole('button', { name: 'Mimo to usuń prezent' });

        await expect(editBtn).toBeVisible();
        await expect(keepBtn).toBeVisible();
        await expect(deleteBtn).toBeVisible();

        // Initial focus lands on the safe primary CTA, never delete
        await expect(editBtn).toBeFocused();

        // Wait for the slide-up animation to settle before measuring geometry
        await dialog.evaluate(async el => {
            const animations = el.getAnimations ? el.getAnimations() : [];
            await Promise.all(animations.map(a => a.finished.catch(() => {})));
        });

        // Visual hierarchy: edit CTA is taller, bolder, filled, and above the de-emphasized delete link
        const metrics = await dialog.evaluate(() => {
            const edit = document.querySelector('.dp-modal-btn-primary');
            const keep = document.querySelector('.dp-modal-btn-keep');
            const del = document.querySelector('.dp-modal-btn-delete');
            const editRect = edit.getBoundingClientRect();
            const keepRect = keep.getBoundingClientRect();
            const delRect = del.getBoundingClientRect();
            const editStyle = getComputedStyle(edit);
            const delStyle = getComputedStyle(del);
            const cardRect = document.querySelector('.dp-modal-card').getBoundingClientRect();
            return {
                editTop: editRect.top,
                keepTop: keepRect.top,
                delTop: delRect.top,
                editHeight: editRect.height,
                delHeight: delRect.height,
                editFontSize: parseFloat(editStyle.fontSize),
                delFontSize: parseFloat(delStyle.fontSize),
                editFontWeight: parseInt(editStyle.fontWeight, 10),
                delFontWeight: parseInt(delStyle.fontWeight, 10),
                delBg: delStyle.backgroundColor,
                delBorderWidth: parseFloat(delStyle.borderTopWidth),
                cardBottom: cardRect.bottom,
                vh: window.innerHeight
            };
        });

        expect(metrics.editTop).toBeLessThan(metrics.keepTop);
        expect(metrics.keepTop).toBeLessThan(metrics.delTop);
        expect(metrics.editFontSize).toBeGreaterThan(metrics.delFontSize);
        expect(metrics.editFontWeight).toBeGreaterThan(metrics.delFontWeight);
        expect(metrics.delBg).toBe('rgba(0, 0, 0, 0)');
        expect(metrics.delBorderWidth).toBe(0);
        // Bottom sheet on mobile
        expect(Math.abs(metrics.cardBottom - metrics.vh)).toBeLessThanOrEqual(2);

        // Focus trap stays inside the dialog (4 buttons: close, edit, keep, delete)
        const cycle = await tabCycle(page, '.dp-modal-card', 8);
        expect(cycle.every(entry => entry.inside)).toBe(true);

        // Escape cancels without deleting and restores focus
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        expect(deleteCalls).toEqual([]);
        await expect(page.locator('[data-e2e-delete-trigger="1"]')).toBeFocused();

        // Backdrop click cancels without deleting
        await trigger.click();
        await expect(dialog).toBeVisible();
        await page.mouse.click(5, 5);
        await expect(dialog).toBeHidden();
        expect(deleteCalls).toEqual([]);

        // Edit shortcut opens the edit modal prefilled with this present
        await trigger.click();
        await expect(dialog).toBeVisible();
        await editBtn.click();
        await expect(dialog).toBeHidden();
        const editModal = page.locator('#editPresentModal');
        await expect(editModal).toHaveClass(/show/);
        await expect(page.locator('#editPresentTitle')).toHaveValue(expectedTitle);
        await expect(page.locator('#editPresentComments')).toHaveValue(expectedComments);
        expect(deleteCalls).toEqual([]);
    });

    test('recipients: explicit click on de-emphasized delete button calls DELETE API', async ({ page }) => {
        let deletedUrl = null;
        await page.route('**/api/presents/*', route => {
            if (route.request().method() === 'DELETE') {
                deletedUrl = route.request().url();
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
            }
            return route.continue();
        });

        await openPage(page, RECIPIENTS);
        await expandOwnPresents(page);

        const trigger = page.locator('button.delete-present-btn[data-present-id]').first();
        const presentId = await trigger.getAttribute('data-present-id');
        await trigger.click();

        const dialog = page.locator('.dp-modal-card[role="dialog"]');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Mimo to usuń prezent' }).click();
        await expect(dialog).toBeHidden();
        await expect.poll(() => deletedUrl).toContain('/api/presents/' + presentId);
    });

    test('formularz: edit shortcut opens edit modal for the present', async ({ page }) => {
        let nativeDialogSeen = false;
        page.on('dialog', d => { nativeDialogSeen = true; d.dismiss(); });

        await page.goto('/formularz');
        await page.evaluate(() => localStorage.setItem('openEditTab', 'true'));
        await page.goto('/formularz');

        const deleteBtn = page.locator('#myPresentsList button[aria-label="Usuń prezent"]').first();
        await expect(deleteBtn).toBeVisible({ timeout: 10000 });
        await deleteBtn.click();

        expect(nativeDialogSeen).toBe(false);
        const dialog = page.locator('.dp-modal-card[role="dialog"]');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Edytuj zamiast usuwać' }).click();
        await expect(dialog).toBeHidden();
        await expect(page.locator('#editPresentModal')).toHaveClass(/show/);
    });

    test('osoby: editable present offers edit shortcut; abandoned masked/bought stays delete-only', async ({ page }) => {
        let nativeDialogSeen = false;
        page.on('dialog', d => { nativeDialogSeen = true; d.dismiss(); });

        await page.route('**/api/recipients', route => route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify([{ id: 901, name: 'Test Osoba', identified_by: null }])
        }));
        await page.route('**/api/presents/all', route => route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify([{ id: 501, recipient_id: 901, title: 'Ksiazka kucharska', comments: 'Twarda oprawa' }])
        }));
        await page.route('**/api/presents/abandoned', route => route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
                presents: [
                    { id: 502, recipient_id: 999, recipient_missing: true, title: 'Prezent-niespodzianka', masked: true, bought: false, reserved: false },
                    { id: 503, recipient_id: 999, recipient_missing: true, title: 'Kubek termiczny', masked: false, bought: true, reserved: true }
                ],
                summary: null
            })
        }));

        await page.goto('/osoby');
        await expect(page.locator('[data-delete-present="501"]')).toBeVisible({ timeout: 10000 });

        // Regular present: offers edit shortcut and focuses title input
        await page.locator('[data-delete-present="501"]').click();
        expect(nativeDialogSeen).toBe(false);
        const dialog = page.locator('.dp-modal-card[role="dialog"]');
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('Ksiazka kucharska');
        await dialog.getByRole('button', { name: 'Edytuj zamiast usuwać' }).click();
        await expect(page.locator('#editTitle-501')).toBeFocused();

        // Masked abandoned present: no edit button, title never revealed
        await page.locator('[data-abandoned="502"] button').click();
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Edytuj zamiast usuwać' })).toHaveCount(0);
        await expect(dialog.getByRole('button', { name: 'Zostaw prezent', exact: true })).toBeFocused();
        await expect(dialog).not.toContainText('Prezent-niespodzianka');
        await page.keyboard.press('Escape');

        // Bought abandoned present: intensifies warning, no edit button
        await page.locator('[data-abandoned="503"] button').click();
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('oznaczony jako kupiony');
        await expect(dialog).toContainText('Kubek termiczny');
        await expect(dialog.getByRole('button', { name: 'Edytuj zamiast usuwać' })).toHaveCount(0);
        await page.keyboard.press('Escape');
    });
});
