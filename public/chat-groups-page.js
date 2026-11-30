// Named group chats on /wiadomosci: the "Nowa grupa" dialog and the group's
// "Członkowie i ustawienia" dialog. The conversation itself (messages, composer,
// reactions, GIFs) is drawn by wiadomosci-page.js (loadNamedGroupMessages), which
// hands the loaded group to setCurrent() below. Everything from the server
// (group names, people's names) is drawn with textContent only.
(function () {
    'use strict';

    let users = [];       // everybody but me: [{ id, username }]
    let current = null;   // the open group: { group, members }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function modal(id) {
        return bootstrap.Modal.getOrCreateInstance(document.getElementById(id));
    }

    function setUsers(list) {
        users = Array.isArray(list) ? list : [];
    }

    function api(method, url, body) {
        return fetch(url, {
            method,
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        }).then(response => response.json().catch(() => ({})).then(data => ({ ok: response.ok, data })));
    }

    function toast(message, type) {
        if (typeof showToast === 'function') showToast(message, type || 'success');
    }

    // A checklist of people. name = the input group name.
    function renderPicker(container, people, name) {
        container.textContent = '';
        if (!people.length) {
            container.appendChild(el('p', 'small text-muted mb-0', 'Nie ma nikogo więcej do dodania.'));
            return;
        }
        people.forEach(person => {
            const label = el('label', 'group-picker-row');
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.name = name;
            box.value = String(person.id);
            label.appendChild(box);
            label.appendChild(el('span', '', person.username));
            container.appendChild(label);
        });
    }

    const picked = container => Array.prototype.map.call(container.querySelectorAll('input:checked'), input => Number(input.value));

    // ---------- new group ----------
    function openNew() {
        document.getElementById('newGroupName').value = '';
        document.getElementById('newGroupError').hidden = true;
        renderPicker(document.getElementById('newGroupPeople'), users, 'newGroupMember');
        modal('newGroupModal').show();
        setTimeout(() => document.getElementById('newGroupName').focus(), 300);
    }

    function createGroup() {
        const name = document.getElementById('newGroupName').value.trim();
        const memberIds = picked(document.getElementById('newGroupPeople'));
        const error = document.getElementById('newGroupError');
        const fail = text => { error.textContent = text; error.hidden = false; };
        if (!name) return fail('Podaj nazwę grupy.');
        if (!memberIds.length) return fail('Wybierz przynajmniej jedną osobę.');
        error.hidden = true;
        const button = document.getElementById('newGroupCreate');
        button.disabled = true;
        api('POST', '/api/wiadomosci/groups', { name, memberIds })
            .then(({ ok, data }) => {
                if (!ok) { fail(data.error || 'Nie udało się utworzyć grupy.'); return; }
                modal('newGroupModal').hide();
                toast('Grupa utworzona');
                if (typeof openThread === 'function') openThread(data.id);
            })
            .catch(() => fail('Błąd połączenia.'))
            .finally(() => { button.disabled = false; });
    }

    // ---------- the open group ----------
    // Called every time the conversation is (re)loaded
    function setCurrent(data) {
        current = data || null;
        const infoButton = document.getElementById('groupInfoBtn');
        if (infoButton) infoButton.style.display = current ? '' : 'none';
        const title = document.getElementById('chatTitle');
        if (window.ChatPhotos) window.ChatPhotos.setGroup(current ? current.group.id : null);
        if (current && title) {
            title.textContent = '';
            const icon = el('i', 'fas fa-user-group');
            icon.style.color = '#7B1FA2';
            title.appendChild(icon);
            title.appendChild(document.createTextNode(current.group.name));
            title.appendChild(el('small', 'group-title-count', current.group.memberCount + ' os.'));
        }
        const dialog = document.getElementById('groupInfoModal');
        if (current && dialog && dialog.classList.contains('show')) renderInfo();
    }

    function renderInfo() {
        const { group, members } = current;
        const isAdmin = group.role === 'admin';
        document.getElementById('groupInfoTitle').textContent = group.name;
        const body = document.getElementById('groupInfoBody');
        body.textContent = '';

        if (isAdmin) {
            const row = el('div', 'group-info-section');
            row.appendChild(el('label', 'form-label fw-semibold', 'Nazwa grupy'));
            const line = el('div', 'd-flex gap-2');
            const input = document.createElement('input');
            input.type = 'text';
            input.className = 'form-control';
            input.id = 'groupRenameInput';
            input.maxLength = 60;
            input.value = group.name;
            input.setAttribute('aria-label', 'Nazwa grupy');
            const save = el('button', 'btn btn-light fw-semibold', 'Zapisz');
            save.type = 'button';
            save.addEventListener('click', () => {
                api('PUT', '/api/wiadomosci/groups/' + group.id, { name: input.value })
                    .then(({ ok, data }) => {
                        if (!ok) { toast(data.error || 'Nie udało się zmienić nazwy', 'error'); return; }
                        toast('Zapisano');
                        if (typeof loadNamedGroupMessages === 'function') loadNamedGroupMessages();
                    })
                    .catch(() => toast('Błąd połączenia', 'error'));
            });
            line.appendChild(input);
            line.appendChild(save);
            row.appendChild(line);
            body.appendChild(row);
        }

        const people = el('div', 'group-info-section');
        people.appendChild(el('div', 'fw-semibold mb-1', 'Członkowie (' + members.length + ')'));
        members.forEach(member => {
            const row = el('div', 'group-member');
            const name = el('span', 'group-member-name', member.name);
            row.appendChild(name);
            if (member.you) row.appendChild(el('span', 'group-badge', 'Ty'));
            if (member.role === 'admin') row.appendChild(el('span', 'group-badge group-badge--admin', 'administrator'));
            if (isAdmin && !member.you) {
                const remove = el('button', 'btn btn-outline-danger btn-sm group-remove', 'Usuń');
                remove.type = 'button';
                remove.setAttribute('aria-label', 'Usuń z grupy: ' + member.name);
                remove.addEventListener('click', () => removeMember(member));
                row.appendChild(remove);
            }
            people.appendChild(row);
        });
        body.appendChild(people);

        if (isAdmin) {
            const inGroup = new Set(members.map(m => m.id));
            const candidates = users.filter(u => !inGroup.has(Number(u.id)));
            const add = el('div', 'group-info-section');
            add.appendChild(el('div', 'fw-semibold mb-1', 'Dodaj osoby'));
            add.appendChild(el('p', 'small text-muted mb-2', 'Nowe osoby nie zobaczą wcześniejszych wiadomości.'));
            const picker = el('div', 'group-picker');
            picker.id = 'groupAddPeople';
            renderPicker(picker, candidates, 'groupAddMember');
            add.appendChild(picker);
            if (candidates.length) {
                const button = el('button', 'btn btn-light fw-semibold mt-2', 'Dodaj do grupy');
                button.type = 'button';
                button.addEventListener('click', () => {
                    const userIds = picked(picker);
                    if (!userIds.length) { toast('Wybierz osoby do dodania', 'error'); return; }
                    api('POST', '/api/wiadomosci/groups/' + group.id + '/members', { userIds })
                        .then(({ ok, data }) => {
                            if (!ok) { toast(data.error || 'Nie udało się dodać', 'error'); return; }
                            toast('Dodano');
                            if (typeof loadNamedGroupMessages === 'function') loadNamedGroupMessages();
                        })
                        .catch(() => toast('Błąd połączenia', 'error'));
                });
                add.appendChild(button);
            }
            body.appendChild(add);
        }

        const settings = el('div', 'group-info-section');
        const mute = el('label', 'group-picker-row');
        const muteBox = document.createElement('input');
        muteBox.type = 'checkbox';
        muteBox.id = 'groupMuteBox';
        muteBox.checked = !!group.muted;
        muteBox.addEventListener('change', () => {
            api('PUT', '/api/wiadomosci/groups/' + group.id + '/mute', { muted: muteBox.checked })
                .then(({ ok }) => {
                    if (!ok) { muteBox.checked = !muteBox.checked; toast('Nie udało się zapisać', 'error'); return; }
                    group.muted = muteBox.checked;
                    toast(muteBox.checked ? 'Powiadomienia wyciszone' : 'Powiadomienia włączone');
                })
                .catch(() => { muteBox.checked = !muteBox.checked; toast('Błąd połączenia', 'error'); });
        });
        mute.appendChild(muteBox);
        mute.appendChild(el('span', '', 'Wycisz powiadomienia z tej grupy'));
        settings.appendChild(mute);
        const leave = el('button', 'btn btn-outline-danger mt-3', 'Opuść grupę');
        leave.type = 'button';
        leave.addEventListener('click', leaveGroup);
        settings.appendChild(leave);
        body.appendChild(settings);
    }

    function removeMember(member) {
        if (!window.confirm('Usunąć osobę ' + member.name + ' z grupy?')) return;
        api('DELETE', '/api/wiadomosci/groups/' + current.group.id + '/members/' + member.id)
            .then(({ ok, data }) => {
                if (!ok) { toast(data.error || 'Nie udało się usunąć', 'error'); return; }
                toast('Usunięto');
                if (typeof loadNamedGroupMessages === 'function') loadNamedGroupMessages();
            })
            .catch(() => toast('Błąd połączenia', 'error'));
    }

    function leaveGroup() {
        const me = current.members.find(m => m.you);
        if (!window.confirm('Opuścić grupę „' + current.group.name + '”? Nie zobaczysz już jej wiadomości, dopóki ktoś Cię nie doda.')) return;
        api('DELETE', '/api/wiadomosci/groups/' + current.group.id + '/members/' + me.id)
            .then(({ ok, data }) => {
                if (!ok) { toast(data.error || 'Nie udało się opuścić grupy', 'error'); return; }
                modal('groupInfoModal').hide();
                toast('Opuszczono grupę');
                if (typeof showListView === 'function') showListView(true);
                if (typeof updateMessagesBadge === 'function') updateMessagesBadge();
            })
            .catch(() => toast('Błąd połączenia', 'error'));
    }

    function openInfo() {
        if (!current) return;
        renderInfo();
        modal('groupInfoModal').show();
    }

    document.addEventListener('DOMContentLoaded', () => {
        const create = document.getElementById('newGroupCreate');
        if (create) create.addEventListener('click', createGroup);
        const name = document.getElementById('newGroupName');
        if (name) name.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); createGroup(); } });
    });

    window.ChatGroups = { setUsers, openNew, openInfo, setCurrent, isNamedId: id => typeof id === 'string' && /^g\d{1,9}$/.test(id) };
})();
