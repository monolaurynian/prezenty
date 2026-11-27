// CSAT popup: "Jak oceniasz Prezenty?" with five faces. One tap sends the
// score; an optional comment can follow. Pages call
//   window.Csat.ask('reserve' | 'bought')
// after a meaningful action. The server decides whether this person is due
// (at most once every 30 days; "Później" waits 3 days; "Nie pytaj więcej"
// stops it) - see lib/csat.js. The popup is offered at most once per page
// load, a few seconds after the action (so the "Cofnij" toast stays clear),
// and never on top of another dialog.
(function () {
    'use strict';

    const SHOW_AFTER_MS = 4000;
    const FACES = [
        { score: 1, emoji: '😠', label: 'Bardzo słabo' },
        { score: 2, emoji: '🙁', label: 'Słabo' },
        { score: 3, emoji: '😐', label: 'Średnio' },
        { score: 4, emoji: '🙂', label: 'Dobrze' },
        { score: 5, emoji: '😍', label: 'Świetnie' }
    ];

    let asked = false;          // one check per page load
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
        const neverButton = node('button', 'csat-link', 'Nie pytaj więcej');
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
        // A tap outside the card is "Później"
        root.addEventListener('click', event => {
            if (event.target === root) (answerId !== null ? close() : later());
        });
        return root;
    }

    function show(trigger) {
        if (overlay || document.hidden || anotherDialogIsOpen()) return;
        previousFocus = document.activeElement;
        answerId = null;
        overlay = build(trigger);
        document.body.appendChild(overlay);
        document.addEventListener('keydown', onKeydown, true);
        overlay.querySelector('.csat-card').focus();
    }

    function ask(trigger) {
        if (asked) return;
        asked = true;
        fetch('/api/csat/status', { credentials: 'same-origin', cache: 'no-store' })
            .then(response => (response.ok ? response.json() : null))
            .then(status => {
                if (status && status.show) setTimeout(() => show(trigger), SHOW_AFTER_MS);
            })
            .catch(() => { /* the survey must never get in the way */ });
    }

    window.Csat = { ask: ask, _show: show };
})();
