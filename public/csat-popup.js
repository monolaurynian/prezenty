// CSAT popup: "Jak oceniasz Prezenty?" with five faces. One tap sends the
// score; an optional comment can follow. Pages call
//   window.Csat.ask('reserve' | 'bought' | 'present_added' | 'message_sent')
// after a meaningful action, or window.Csat.open('manual') on explicit user
// click (and ?csat=1 opens it on page load). The server decides whether this
// person is due (at most once every 30 days; "Później" waits 1 day;
// "Nie pytaj więcej" stops it) - see lib/csat.js. The popup is shown at most
// once per page load via ask(), a moment after the action (so the "Cofnij"
// toast stays clear), and waits if another dialog or hidden tab blocks it.
(function () {
    'use strict';

    const SHOW_AFTER_MS = 2000;
    const RETRY_INTERVAL_MS = 1000;
    const FACES = [
        { score: 1, emoji: '😠', label: 'Bardzo słabo' },
        { score: 2, emoji: '🙁', label: 'Słabo' },
        { score: 3, emoji: '😐', label: 'Średnio' },
        { score: 4, emoji: '🙂', label: 'Dobrze' },
        { score: 5, emoji: '😍', label: 'Świetnie' }
    ];

    let shown = false;          // ask() shows at most once per page load
    let pending = false;        // a status fetch or delay timer is in flight
    let waitingTrigger = null;  // due trigger waiting for a modal/hidden tab to clear
    let retryTimer = null;
    let visibilityBound = false;
    let overlay = null;
    let previousFocus = null;
    let answerId = null;

    function node(tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        return element;
    }

    function post(url, body) {
        return fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        });
    }

    function anotherDialogIsOpen() {
        return !!document.querySelector('.modal.show, #gifSheet.is-open, #notificationsPanel.open, .csat-overlay');
    }

    function close() {
        if (!overlay) return;
        document.removeEventListener('keydown', onKeydown, true);
        overlay.remove();
        overlay = null;
        if (previousFocus && document.contains(previousFocus) && previousFocus.focus) previousFocus.focus();
        previousFocus = null;
    }

    // Closing without answering counts as "Później"
    function later() {
        post('/api/csat/dismiss', { forever: false }).catch(() => {});
        close();
    }

    function never() {
        post('/api/csat/dismiss', { forever: true }).catch(() => {});
        close();
    }

    function onKeydown(event) {
        if (!overlay) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            if (answerId !== null) close(); else later();
            return;
        }
        if (event.key !== 'Tab') return;
        // keep Tab inside the dialog
        const items = Array.prototype.filter.call(
            overlay.querySelectorAll('button, textarea'),
            el => !el.disabled && !el.closest('[hidden]')
        );
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }

    function showStep(name) {
        overlay.querySelectorAll('.csat-step').forEach(step => { step.hidden = step.dataset.step !== name; });
    }

    function sendScore(button, score, trigger) {
        const faces = overlay.querySelectorAll('.csat-face');
        faces.forEach(face => { face.disabled = true; });
        button.classList.add('is-picked');
        const error = overlay.querySelector('.csat-error');
        error.hidden = true;
        post('/api/csat/answer', { score, trigger })
            .then(response => {
                if (response.status === 409) { close(); return null; }     // not due after all
                if (!response.ok) throw new Error('HTTP ' + response.status);
                return response.json();
            })
            .then(data => {
                if (!data) return;
                answerId = data.id;
                document.dispatchEvent(new CustomEvent('csat:answered'));
                const comment = overlay.querySelector('#csatComment');
                comment.placeholder = score <= 3 ? 'Co możemy poprawić?' : 'Co Ci się podoba?';
                showStep('thanks');
                overlay.querySelector('.csat-card').focus();
            })
            .catch(() => {
                faces.forEach(face => { face.disabled = false; });
                button.classList.remove('is-picked');
                error.hidden = false;
            });
    }

    function sendComment() {
        const field = overlay.querySelector('#csatComment');
        const text = field.value.trim();
        if (!text) { close(); return; }
        const send = overlay.querySelector('[data-act="send"]');
        send.disabled = true;
        post('/api/csat/answer/' + encodeURIComponent(answerId) + '/comment', { comment: text })
            .then(response => {
                if (!response.ok) throw new Error('HTTP ' + response.status);
                overlay.querySelector('.csat-thanks-title').textContent = 'Dziękujemy za komentarz! 🙏';
                overlay.querySelector('.csat-comment-box').hidden = true;
                setTimeout(close, 1200);
            })
            .catch(() => {
                send.disabled = false;
                overlay.querySelector('.csat-comment-error').hidden = false;
            });
    }

    function build(trigger) {
        const root = node('div', 'csat-overlay');
        const card = node('div', 'csat-card');
        card.setAttribute('role', 'dialog');
        card.setAttribute('aria-modal', 'true');
        card.setAttribute('aria-labelledby', 'csatTitle');
        card.tabIndex = -1;

        const closeButton = node('button', 'csat-close', '×');
        closeButton.type = 'button';
        closeButton.setAttribute('aria-label', 'Zamknij, zapytaj później');
        closeButton.addEventListener('click', () => (answerId !== null ? close() : later()));
        card.appendChild(closeButton);

        // Step 1: the faces
        const rate = node('div', 'csat-step');
        rate.dataset.step = 'rate';
        const title = node('h2', 'csat-title', 'Jak oceniasz Prezenty?');
        title.id = 'csatTitle';
        rate.appendChild(title);
        rate.appendChild(node('p', 'csat-sub', 'Stuknij buźkę. To zajmie sekundę.'));
        const faces = node('div', 'csat-faces');
        faces.setAttribute('role', 'group');
        faces.setAttribute('aria-label', 'Ocena od 1 do 5');
        FACES.forEach(face => {
            const button = node('button', 'csat-face');
            button.type = 'button';
            button.setAttribute('aria-label', face.score + ' z 5: ' + face.label);
            button.appendChild(node('span', 'csat-emoji', face.emoji));
            button.appendChild(node('span', 'csat-label', face.label));
            button.addEventListener('click', () => sendScore(button, face.score, trigger));
            faces.appendChild(button);
        });
        rate.appendChild(faces);
        const error = node('p', 'csat-error', 'Nie udało się wysłać. Spróbuj ponownie.');
        error.hidden = true;
        error.setAttribute('role', 'alert');
        rate.appendChild(error);
        const actions = node('div', 'csat-actions');
        const laterButton = node('button', 'csat-link', 'Później');
        laterButton.type = 'button';
        laterButton.addEventListener('click', later);
        const neverButton = node('button', 'csat-link csat-link-subtle', 'Nie pytaj więcej');
        neverButton.type = 'button';
        neverButton.addEventListener('click', never);
        actions.appendChild(laterButton);
        actions.appendChild(neverButton);
        rate.appendChild(actions);
        card.appendChild(rate);

        // Step 2: thanks + optional comment
        const thanks = node('div', 'csat-step');
        thanks.dataset.step = 'thanks';
        thanks.hidden = true;
        thanks.appendChild(node('h2', 'csat-title csat-thanks-title', 'Dziękujemy! 🙏'));
        const box = node('div', 'csat-comment-box');
        const label = node('label', 'csat-sub', 'Chcesz coś dodać? (nieobowiązkowo)');
        label.setAttribute('for', 'csatComment');
        const field = document.createElement('textarea');
        field.id = 'csatComment';
        field.rows = 3;
        field.maxLength = 1000;
        box.appendChild(label);
        box.appendChild(field);
        const commentError = node('p', 'csat-error csat-comment-error', 'Nie udało się wysłać komentarza.');
        commentError.hidden = true;
        commentError.setAttribute('role', 'alert');
        box.appendChild(commentError);
        const thanksActions = node('div', 'csat-actions');
        const send = node('button', 'csat-primary', 'Wyślij komentarz');
        send.type = 'button';
        send.dataset.act = 'send';
        send.addEventListener('click', sendComment);
        const done = node('button', 'csat-link', 'Gotowe');
        done.type = 'button';
        done.addEventListener('click', close);
        thanksActions.appendChild(send);
        thanksActions.appendChild(done);
        box.appendChild(thanksActions);
        thanks.appendChild(box);
        card.appendChild(thanks);

        root.appendChild(card);
        // Only dismiss on backdrop tap after answering, so accidental taps
        // don't snooze the survey before the user picks an option
        root.addEventListener('click', event => {
            if (event.target === root && answerId !== null) close();
        });
        return root;
    }

    function onVisibilityChange() {
        if (!document.hidden && waitingTrigger) tryShow(waitingTrigger);
    }

    function stopWaiting() {
        waitingTrigger = null;
        if (retryTimer) { clearInterval(retryTimer); retryTimer = null; }
        if (visibilityBound) {
            document.removeEventListener('visibilitychange', onVisibilityChange);
            visibilityBound = false;
        }
    }

    function scheduleRetry(trigger) {
        waitingTrigger = trigger;
        if (!visibilityBound) {
            document.addEventListener('visibilitychange', onVisibilityChange);
            visibilityBound = true;
        }
        if (!retryTimer) {
            retryTimer = setInterval(() => {
                if (!waitingTrigger) { stopWaiting(); return; }
                tryShow(waitingTrigger);
            }, RETRY_INTERVAL_MS);
        }
    }

    function tryShow(trigger) {
        if (shown || overlay) { stopWaiting(); return; }
        if (document.hidden || anotherDialogIsOpen()) {
            scheduleRetry(trigger);
            return;
        }
        show(trigger);
    }

    function show(trigger) {
        if (overlay || document.hidden || anotherDialogIsOpen()) return false;
        stopWaiting();
        pending = false;
        shown = true;
        previousFocus = document.activeElement;
        answerId = null;
        overlay = build(trigger);
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onKeydown, true);
        overlay.querySelector('.csat-card').focus();
        return true;
    }

    function ask(trigger) {
        if (shown || pending || waitingTrigger) return;
        pending = true;
        fetch('/api/csat/status', { credentials: 'same-origin', cache: 'no-store' })
            .then(response => (response.ok ? response.json() : null))
            .then(status => {
                if (status && status.show) {
                    setTimeout(() => {
                        pending = false;
                        tryShow(trigger);
                    }, SHOW_AFTER_MS);
                } else {
                    pending = false;
                }
            })
            .catch(() => {
                pending = false;
                /* the survey must never get in the way */
            });
    }

    // Explicit user open (e.g. Settings button or ?csat=1): no delay
    function open(trigger) {
        return fetch('/api/csat/status', { credentials: 'same-origin', cache: 'no-store' })
            .then(response => (response.ok ? response.json() : null))
            .then(status => {
                if (status && status.show) return show(trigger || 'manual');
                return false;
            })
            .catch(() => false);
    }

    // Deep link support (?csat=1) for announcements/push notifications
    function checkDeepLink() {
        try {
            const params = new URLSearchParams(window.location.search);
            if (params.get('csat') !== '1') return;
            params.delete('csat');
            const query = params.toString();
            const cleanUrl = window.location.pathname + (query ? '?' + query : '') + window.location.hash;
            window.history.replaceState(null, '', cleanUrl);
            open('manual');
        } catch (e) { /* ignore */ }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', checkDeepLink);
    } else {
        checkDeepLink();
    }

    window.Csat = { ask: ask, open: open, _show: show };
})();
