// Polls in the group chats on /wiadomosci: the poll card under a message, voting,
// closing, and the "Nowa ankieta" dialog. Used in the named groups (votes are
// shown with names) and in the anonymous group (counts only: the server never
// sends who voted, so there is nothing here that could show it).
// wiadomosci-page.js draws the conversation and asks this file for the card
// (ChatPolls.html), its change signature and its repaint.
(function () {
    'use strict';
    const MAX_OPTIONS = 8;
    const MIN_OPTIONS = 2;
    let thread = null;       // the open conversation: 'group', 'g12' or null
    let creating = false;

    const byId = id => document.getElementById(id);
    const isNamed = id => typeof id === 'string' && /^g\d{1,9}$/.test(id);
    const supported = id => id === 'group' || isNamed(id);
    function esc(value) {
        return String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    }
    function toast(message, type) {
        if (typeof showToast === 'function') showToast(message, type || 'error');
    }
    function endpoint(suffix) {
        const base = thread === 'group' ? '/api/wiadomosci/group' : '/api/wiadomosci/groups/' + encodeURIComponent(thread);
        return base + suffix;
    }
    function post(url, body) {
        return fetch(url, {
            method: 'POST', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        }).then(response => response.json().catch(() => ({})).then(data => ({ ok: response.ok, data })));
    }
    function reload(forceScroll) {
        if (typeof reloadConversation === 'function') reloadConversation(!!forceScroll);
    }

    // ---------- the card ----------
    function html(poll) {
        const hint = poll.closed ? 'Ankieta zamknięta' : (poll.multi ? 'Możesz wybrać kilka odpowiedzi' : 'Wybierz jedną odpowiedź');
        const options = poll.options.map(option => {
            const share = poll.voters ? Math.round(option.count * 100 / poll.voters) : 0;
            const names = poll.showNames && option.voters && option.voters.length
                ? `<div class="poll-voters">${esc(option.voters.join(', '))}</div>` : '';
            return `<button type="button" class="poll-option${option.mine ? ' is-mine' : ''}" data-option-id="${Number(option.id)}" ` +
                `aria-pressed="${option.mine ? 'true' : 'false'}"${poll.closed ? ' disabled' : ''}>` +
                `<span class="poll-bar" style="width:${share}%"></span>` +
                `<span class="poll-mark" aria-hidden="true">${option.mine ? '✓' : ''}</span>` +
                `<span class="poll-label">${esc(option.label)}</span>` +
                `<span class="poll-count">${Number(option.count)}</span></button>${names}`;
        }).join('');
        const who = poll.showNames ? '' : ' · Głosy są anonimowe';
        const close = poll.canClose ? '<button type="button" class="poll-close">Zamknij ankietę</button>' : '';
        return `<div class="poll${poll.closed ? ' is-closed' : ''}" data-poll-id="${Number(poll.id)}" data-multi="${poll.multi ? 1 : 0}">` +
            `<div class="poll-question">${esc(poll.question)}</div>` +
            `<div class="poll-hint">${hint}</div>` +
            `<div class="poll-options" role="group" aria-label="${esc('Opcje ankiety: ' + poll.question)}">${options}</div>` +
            `<div class="poll-foot"><span>Zagłosowało: ${Number(poll.voters)}${who}</span>${close}</div></div>`;
    }

    // Changes whenever something a card shows changes (so the conversation can repaint just the cards)
    function signature(messages) {
        return (messages || []).filter(m => m && m.poll).map(m => {
            const p = m.poll;
            return p.id + ':' + (p.closed ? 1 : 0) + ':' + (p.canClose ? 1 : 0) + ':' + p.options.map(o =>
                o.count + (o.mine ? '*' : '') + (o.voters ? '[' + o.voters.join('|') + ']' : '')).join(',');
        }).join(';');
    }

    // Replace the cards in place: no scroll jump, and keyboard focus stays on the same option
    function repaint(box, messages) {
        (messages || []).forEach(m => {
            if (!m || !m.poll) return;
            const node = box.querySelector('.poll[data-poll-id="' + Number(m.poll.id) + '"]');
            if (!node) return;
            const focused = document.activeElement && node.contains(document.activeElement) ? document.activeElement : null;
            const optionId = focused ? focused.getAttribute('data-option-id') : null;
            const closeFocused = !!(focused && focused.classList.contains('poll-close'));
            node.outerHTML = html(m.poll);
            if (optionId) {
                const again = box.querySelector('.poll[data-poll-id="' + Number(m.poll.id) + '"] .poll-option[data-option-id="' + optionId + '"]');
                if (again && !again.disabled) again.focus({ preventScroll: true });
            } else if (closeFocused) {
                const again = box.querySelector('.poll[data-poll-id="' + Number(m.poll.id) + '"] .poll-close');
                if (again) again.focus({ preventScroll: true });
            }
        });
    }

    // ---------- voting and closing ----------
    function vote(button) {
        const card = button.closest('.poll');
        if (!card || card.getAttribute('data-busy') === '1' || !supported(thread)) return;
        const optionId = Number(button.getAttribute('data-option-id'));
        const mine = Array.from(card.querySelectorAll('.poll-option[aria-pressed="true"]')).map(b => Number(b.getAttribute('data-option-id')));
        let next;
        if (card.getAttribute('data-multi') === '1') next = mine.includes(optionId) ? mine.filter(id => id !== optionId) : mine.concat(optionId);
        else next = mine.includes(optionId) ? [] : [optionId];           // tap your choice again to take it back
        card.setAttribute('data-busy', '1');
        post(endpoint('/polls/' + Number(card.getAttribute('data-poll-id')) + '/votes'), { optionIds: next })
            .then(({ ok, data }) => { if (!ok) toast(data.error || 'Nie udało się zagłosować'); })
            .catch(() => toast('Błąd połączenia'))
            .finally(() => { card.removeAttribute('data-busy'); reload(false); });
    }
    function closePoll(button) {
        const card = button.closest('.poll');
        if (!card || !supported(thread)) return;
        if (!confirm('Zamknąć ankietę? Nikt nie będzie mógł już głosować.')) return;
        post(endpoint('/polls/' + Number(card.getAttribute('data-poll-id')) + '/close'))
            .then(({ ok, data }) => { if (!ok) toast(data.error || 'Nie udało się zamknąć ankiety'); })
            .catch(() => toast('Błąd połączenia'))
            .finally(() => reload(false));
    }
    document.addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        const option = event.target.closest('.poll-option');
        if (option && !option.disabled) { vote(option); return; }
        const close = event.target.closest('.poll-close');
        if (close) closePoll(close);
    });

    // ---------- the "Nowa ankieta" dialog ----------
    function optionRows() { return Array.from(byId('pollOptions').querySelectorAll('.poll-form-row')); }
    function renumber() {
        const rows = optionRows();
        rows.forEach((row, index) => {
            row.querySelector('input').setAttribute('aria-label', 'Opcja ' + (index + 1));
            row.querySelector('input').placeholder = 'Opcja ' + (index + 1);
            row.querySelector('button').hidden = rows.length <= MIN_OPTIONS;
        });
        byId('pollAddOption').hidden = rows.length >= MAX_OPTIONS;
    }
    function addRow(value, focus) {
        const row = document.createElement('div');
        row.className = 'poll-form-row';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'form-control';
        input.maxLength = 100;
        input.autocomplete = 'off';
        input.value = value || '';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'poll-form-remove';
        remove.setAttribute('aria-label', 'Usuń opcję');
        remove.title = 'Usuń opcję';
        remove.textContent = '×';
        remove.addEventListener('click', () => { row.remove(); renumber(); });
        row.appendChild(input);
        row.appendChild(remove);
        byId('pollOptions').appendChild(row);
        renumber();
        if (focus) input.focus();
    }
    function showError(message) {
        const box = byId('pollError');
        box.textContent = message || '';
        box.hidden = !message;
    }
    function openNew() {
        if (!supported(thread)) return;
        byId('pollQuestion').value = '';
        byId('pollMulti').checked = false;
        byId('pollOptions').textContent = '';
        addRow('', false);
        addRow('', false);
        showError('');
        byId('pollNote').textContent = thread === 'group'
            ? 'Głosy są anonimowe: widać tylko, ile osób wybrało daną opcję. Ankietę możesz zamknąć tylko Ty.'
            : 'Wszyscy w grupie widzą, kto jak głosował. Ankietę możesz zamknąć tylko Ty.';
        const dialog = byId('pollModal');
        bootstrap.Modal.getOrCreateInstance(dialog).show();
        // Put the cursor in the question once the dialog is up, unless the person already clicked into a field
        dialog.addEventListener('shown.bs.modal', () => {
            const active = document.activeElement;
            if (!active || active === dialog || !dialog.contains(active)) byId('pollQuestion').focus();
        }, { once: true });
    }
    function create() {
        if (creating || !supported(thread)) return;
        const button = byId('pollCreate');
        creating = true;
        button.disabled = true;
        showError('');
        post(endpoint('/polls'), {
            question: byId('pollQuestion').value,
            options: optionRows().map(row => row.querySelector('input').value),
            multi: byId('pollMulti').checked
        }).then(({ ok, data }) => {
            if (ok && data.success) {
                bootstrap.Modal.getOrCreateInstance(byId('pollModal')).hide();
                reload(true);
            } else {
                showError(data.error || 'Nie udało się utworzyć ankiety');
            }
        }).catch(() => showError('Błąd połączenia'))
            .finally(() => { creating = false; button.disabled = false; });
    }

    // The page says which conversation is open; only the groups can have polls
    function setThread(id) {
        thread = id || null;
        const button = byId('pollBtn');
        if (button) button.style.display = supported(thread) ? '' : 'none';
    }

    document.addEventListener('DOMContentLoaded', () => {
        if (!byId('pollModal')) return;
        byId('pollAddOption').addEventListener('click', () => { if (optionRows().length < MAX_OPTIONS) addRow('', true); });
        byId('pollCreate').addEventListener('click', create);
        byId('pollQuestion').addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); const first = byId('pollOptions').querySelector('input'); if (first) first.focus(); }
        });
    });

    window.ChatPolls = { setThread, openNew, html, signature, repaint };
})();
