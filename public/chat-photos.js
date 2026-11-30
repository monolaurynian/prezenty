// Pictures in named group chats (/wiadomosci): the "add a picture" button, the
// small preview above the field, the upload, and the full-screen viewer.
// The conversation itself is drawn by wiadomosci-page.js; chat-groups-page.js
// tells this file which group is open (setGroup). Only named groups have the button.
// Nothing from the server is put into the page as HTML here: property writes only.
(function () {
    'use strict';
    const MAX_BYTES = 8 * 1024 * 1024;      // the server's limit
    const SHRINK_ABOVE = 4 * 1024 * 1024;   // big phone photos are shrunk in the browser first
    const SHRINK_TO = 2400;
    const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

    let groupId = null;      // the open named group, or null
    let pending = null;      // the chosen picture: { file, url }
    let busy = false;
    let viewer = null;       // built on first use

    const byId = id => document.getElementById(id);
    function toast(message, type) {
        if (typeof showToast === 'function') showToast(message, type || 'error');
    }
    function resync() {
        if (typeof syncComposer === 'function') syncComposer();
    }

    function render() {
        const button = byId('attachBtn');
        const box = byId('attachPreview');
        if (!button || !box) return;
        button.hidden = !groupId;
        box.hidden = !pending;
        box.classList.toggle('is-sending', busy);
        if (pending) {
            byId('attachThumb').src = pending.url;
            byId('attachName').textContent = busy ? 'Wysyłanie…' : (pending.file.name || 'Zdjęcie');
            byId('attachRemove').disabled = busy;
        }
    }

    function clear() {
        if (pending) URL.revokeObjectURL(pending.url);
        pending = null;
        busy = false;
        const input = byId('attachInput');
        if (input) input.value = '';
        render();
        resync();
    }

    // Another conversation (or the list) replaces the picture you had picked
    function setGroup(id) {
        const next = id || null;
        if (next !== groupId) {
            groupId = next;
            clear();
        } else {
            render();
        }
    }

    // A photo straight from a phone can be 10 MB or more: draw it smaller first. The server
    // still checks and re-encodes whatever arrives. Animated GIFs go as they are.
    function shrink(file) {
        if (file.type === 'image/gif' || file.size <= SHRINK_ABOVE || !window.createImageBitmap) return Promise.resolve(file);
        return createImageBitmap(file, { imageOrientation: 'from-image' }).then(bitmap => {
            const scale = Math.min(1, SHRINK_TO / Math.max(bitmap.width, bitmap.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            const context = canvas.getContext('2d');
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            if (bitmap.close) bitmap.close();
            return new Promise(resolve => canvas.toBlob(blob => {
                resolve(blob ? new File([blob], (file.name || 'zdjecie').replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' }) : file);
            }, 'image/jpeg', 0.88));
        }).catch(() => file);
    }

    function choose(file) {
        if (!file || !groupId) return;
        if (TYPES.indexOf(file.type) === -1) { toast('Wybierz zdjęcie JPG, PNG, WebP lub GIF'); return; }
        const forGroup = groupId;
        shrink(file).then(ready => {
            if (forGroup !== groupId) return;                      // the view moved on meanwhile
            if (ready.size > MAX_BYTES) { toast('Zdjęcie jest za duże (max 8 MB)'); return; }
            if (pending) URL.revokeObjectURL(pending.url);
            pending = { file: ready, url: URL.createObjectURL(ready) };
            render();
            resync();
            const field = byId('replyBody');
            if (field && field.focus) field.focus({ preventScroll: true });
        });
    }

    // POST the picture with what is typed as its caption. Resolves { ok, d } like the text send.
    function send(id, caption) {
        const picked = pending;
        if (!picked) return Promise.resolve({ ok: false, d: { error: 'Wybierz zdjęcie' } });
        const form = new FormData();
        form.append('image', picked.file, picked.file.name || 'zdjecie');
        if (caption) form.append('caption', caption);
        busy = true;
        render();
        return fetch('/api/wiadomosci/groups/' + encodeURIComponent(id) + '/images', {
            method: 'POST', credentials: 'same-origin', body: form
        }).then(response => response.json().catch(() => ({})).then(d => {
            if (response.ok && d.success) clear();
            return { ok: response.ok, d };
        })).finally(() => { busy = false; render(); });
    }

    // ---------- the full-screen viewer ----------
    function buildViewer() {
        const overlay = document.createElement('div');
        overlay.className = 'photo-viewer';
        overlay.hidden = true;
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', 'Zdjęcie');
        const image = document.createElement('img');
        image.alt = '';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'photo-viewer-close';
        close.setAttribute('aria-label', 'Zamknij');
        close.textContent = '×';
        overlay.appendChild(image);
        overlay.appendChild(close);
        document.body.appendChild(overlay);
        overlay.addEventListener('click', event => { if (event.target !== image) closeViewer(); });
        overlay.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); closeViewer(); }
            if (event.key === 'Tab') { event.preventDefault(); close.focus(); }   // the close button is the only stop
        });
        viewer = { overlay, image, close, trigger: null };
    }
    function openViewer(trigger) {
        const source = trigger.getAttribute('data-photo-url');
        if (!source) return;
        if (!viewer) buildViewer();
        viewer.trigger = trigger;
        viewer.image.alt = trigger.getAttribute('data-alt') || 'Zdjęcie';
        viewer.image.src = source;
        viewer.overlay.hidden = false;
        document.documentElement.classList.add('photo-viewer-open');
        viewer.close.focus();
    }
    function closeViewer() {
        if (!viewer || viewer.overlay.hidden) return;
        viewer.overlay.hidden = true;
        viewer.image.removeAttribute('src');
        document.documentElement.classList.remove('photo-viewer-open');
        const trigger = viewer.trigger;
        viewer.trigger = null;
        if (trigger && document.contains(trigger) && trigger.focus) trigger.focus();
    }

    document.addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        const photo = event.target.closest('.chat-photo');
        if (photo) openViewer(photo);
    });
    document.addEventListener('DOMContentLoaded', () => {
        const button = byId('attachBtn');
        const input = byId('attachInput');
        const remove = byId('attachRemove');
        if (button && input) {
            button.addEventListener('click', () => { if (!busy) input.click(); });
            input.addEventListener('change', () => { choose(input.files && input.files[0]); input.value = ''; });
        }
        if (remove) remove.addEventListener('click', () => { if (!busy) clear(); });
        render();
    });

    window.ChatPhotos = {
        setGroup,
        hasPending: () => !!pending,
        send,
        isOpen: () => !!(viewer && !viewer.overlay.hidden)
    };
})();
