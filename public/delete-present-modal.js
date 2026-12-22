// Shared confirmation popup for deleting presents.
// Replaces native confirm() with a retention-oriented dialog (bottom sheet on
// phones, centered card on wider screens) that nudges users to edit instead of
// deleting and visually de-emphasizes the destructive action.
//
// Usage:
//   window.confirmDeletePresent({
//       title: 'Present title',      // optional; omitted when masked/unknown
//       isBought: false,             // optional; intensifies warning copy
//       message: '...',              // optional override for warning body (delete-only)
//       onEdit: function () {},      // optional; shows prominent "Edytuj zamiast usuwać" CTA
//       onDelete: function () {}     // called only after explicit confirmation
//   });
(function () {
    'use strict';

    const SVG_NS = 'http://www.w3.org/2000/svg';
    let overlay = null;
    let previousFocus = null;

    function node(tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined) el.textContent = text;
        return el;
    }

    function svgIcon(size, paths) {
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('width', String(size));
        svg.setAttribute('height', String(size));
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        paths.forEach(d => {
            const path = document.createElementNS(SVG_NS, 'path');
            path.setAttribute('d', d);
            svg.appendChild(path);
        });
        return svg;
    }

    function warningIcon() {
        return svgIcon(26, [
            'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z',
            'M12 9v4',
            'M12 17h.01'
        ]);
    }

    function editIcon() {
        return svgIcon(18, [
            'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7',
            'M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z'
        ]);
    }

    function close(restoreFocus) {
        if (!overlay) return;
        document.removeEventListener('keydown', onKeydown, true);
        overlay.remove();
        overlay = null;
        const target = previousFocus;
        previousFocus = null;
        if (restoreFocus && target && document.contains(target) && typeof target.focus === 'function') {
            target.focus();
        }
    }

    function onKeydown(event) {
        if (!overlay) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close(true);
            return;
        }
        if (event.key !== 'Tab') return;
        const focusables = Array.prototype.filter.call(
            overlay.querySelectorAll('button'),
            el => !el.disabled
        );
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    window.confirmDeletePresent = function confirmDeletePresent(options) {
        const opts = options || {};
        const titleText = typeof opts.title === 'string' ? opts.title.trim() : '';
        const canEdit = typeof opts.onEdit === 'function';
        const onDelete = typeof opts.onDelete === 'function' ? opts.onDelete : null;
        const isBought = !!opts.isBought;

        if (overlay) {
            close(false);
        }
        previousFocus = document.activeElement;

        const root = node('div', 'dp-modal-overlay');
        root.addEventListener('click', event => {
            if (event.target === root) close(true);
        });

        const card = node('div', 'dp-modal-card');
        card.setAttribute('role', 'dialog');
        card.setAttribute('aria-modal', 'true');
        card.setAttribute('aria-labelledby', 'dpModalTitle');
        card.setAttribute('aria-describedby', 'dpModalDesc');
        card.tabIndex = -1;

        card.appendChild(node('div', 'dp-modal-handle'));

        const closeBtn = node('button', 'dp-modal-close', '×');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', 'Zamknij i zostaw prezent');
        closeBtn.addEventListener('click', () => close(true));
        card.appendChild(closeBtn);

        const iconWrap = node('div', 'dp-modal-icon' + (isBought ? ' is-bought' : ''));
        iconWrap.appendChild(warningIcon());
        card.appendChild(iconWrap);

        const heading = node(
            'h2',
            'dp-modal-title',
            canEdit ? 'Zanim usuniesz prezent...' : 'Na pewno usunąć prezent?'
        );
        heading.id = 'dpModalTitle';
        card.appendChild(heading);

        if (titleText) {
            card.appendChild(node('div', 'dp-modal-item', '„' + titleText + '”'));
        }

        const warning = node('div', 'dp-modal-warning' + (isBought ? ' is-bought' : ''));
        warning.id = 'dpModalDesc';
        warning.appendChild(node(
            'p',
            'dp-modal-warning-heading',
            isBought
                ? 'Ten prezent jest już oznaczony jako kupiony!'
                : 'Ktoś mógł już go kupić lub zarezerwować!'
        ));

        if (canEdit) {
            const reasons = node('ul', 'dp-modal-reasons');
            reasons.appendChild(node(
                'li',
                '',
                'Edycja zachowuje rezerwację — kupujący zobaczy zaktualizowaną wersję.'
            ));
            reasons.appendChild(node(
                'li',
                '',
                'Usunięcia nie można cofnąć — prezent zniknie też z powiadomień.'
            ));
            warning.appendChild(reasons);
        } else {
            warning.appendChild(node(
                'p',
                'dp-modal-warning-text',
                typeof opts.message === 'string' && opts.message.trim()
                    ? opts.message.trim()
                    : 'Tej operacji nie można cofnąć — prezent zniknie na stałe.'
            ));
        }
        card.appendChild(warning);

        const actions = node('div', 'dp-modal-actions');

        let initialFocusEl;
        if (canEdit) {
            const editBtn = node('button', 'dp-modal-btn-primary');
            editBtn.type = 'button';
            editBtn.appendChild(editIcon());
            editBtn.appendChild(document.createTextNode('Edytuj zamiast usuwać'));
            editBtn.addEventListener('click', () => {
                // Restore focus before opening edit UI so closing edit returns to the list item
                close(true);
                opts.onEdit();
            });
            actions.appendChild(editBtn);
            initialFocusEl = editBtn;

            const keepBtn = node('button', 'dp-modal-btn-keep', 'Zostaw prezent');
            keepBtn.type = 'button';
            keepBtn.addEventListener('click', () => close(true));
            actions.appendChild(keepBtn);
        } else {
            const keepBtn = node('button', 'dp-modal-btn-primary', 'Zostaw prezent');
            keepBtn.type = 'button';
            keepBtn.addEventListener('click', () => close(true));
            actions.appendChild(keepBtn);
            initialFocusEl = keepBtn;
        }

        const deleteWrap = node('div', 'dp-modal-delete-wrap');
        const deleteBtn = node('button', 'dp-modal-btn-delete', 'Mimo to usuń prezent');
        deleteBtn.type = 'button';
        deleteBtn.addEventListener('click', () => {
            close(true);
            if (onDelete) onDelete();
        });
        deleteWrap.appendChild(deleteBtn);
        actions.appendChild(deleteWrap);

        card.appendChild(actions);
        root.appendChild(card);
        document.body.appendChild(root);
        overlay = root;

        document.addEventListener('keydown', onKeydown, true);
        if (initialFocusEl) {
            initialFocusEl.focus();
        } else {
            card.focus();
        }
    };
})();
