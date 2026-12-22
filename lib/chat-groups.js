// Named group chats: a group of chosen people where everybody sees who writes
// (unlike the anonymous chats in lib/chat.js).
//
// Rules (agreed with the user):
//  - anyone can create a group and pick its members (2 to 20 people in all);
//  - the creator is the admin: renames the group, adds and removes people;
//    anybody can leave (the oldest remaining member then becomes admin when the
//    last admin leaves; an empty group disappears);
//  - a person added later does NOT see what was said before (a gift plan for
//    them must not leak): messages before they joined stay hidden;
//  - everybody can mute a group for themselves (no push, unread still counts);
//  - the existing anonymous chats are untouched.
//
// The logic works on a "store" so it runs the same way over MariaDB
// (production) and in memory (demo mode and the tests).
const { DEMO_MODE, pool } = require('./db');
const { buildReactionList, groupReactionsByMessage, isAllowedReactionEmoji, toggleAction } = require('../public/chat-reactions');
const { gifPreviewText } = require('../public/gif-message');

const MAX_MEMBERS = 20;
const MAX_NAME = 60;
const MAX_BODY = 2000;
const MESSAGES_SHOWN = 100;

class GroupError extends Error {
    constructor(code, message) { super(message || code); this.code = code; }
}

// ---------- validation ----------
function cleanName(value) {
    if (typeof value !== 'string') throw new GroupError('bad_name', 'Podaj nazwę grupy');
    // eslint-disable-next-line no-control-regex
    const name = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name) throw new GroupError('bad_name', 'Podaj nazwę grupy');
    if (name.length > MAX_NAME) throw new GroupError('bad_name', 'Nazwa grupy jest za długa (max ' + MAX_NAME + ' znaków)');
    return name;
}

function cleanBody(value) {
    if (typeof value !== 'string' || !value.trim()) throw new GroupError('bad_body', 'Wpisz wiadomość');
    const body = value.trim();
    if (body.length > MAX_BODY) throw new GroupError('bad_body', 'Wiadomość jest za długa (max ' + MAX_BODY + ' znaków)');
    return body;
}

function cleanIds(values) {
    if (!Array.isArray(values)) throw new GroupError('bad_members', 'Wybierz osoby');
    const ids = [];
    values.forEach(value => {
        const id = Number(value);
        if (!Number.isInteger(id) || id <= 0) throw new GroupError('bad_members', 'Nieprawidłowa osoba');
        if (!ids.includes(id)) ids.push(id);
    });
    return ids;
}

// "g12" (as the page and the URLs name it) -> 12
function parseGroupId(raw) {
    const match = /^g?(\d{1,9})$/.exec(String(raw));
    return match ? Number(match[1]) : null;
}

const publicId = id => 'g' + id;
const imageUrl = (groupId, messageId) => '/api/wiadomosci/groups/' + publicId(groupId) + '/images/' + messageId;

// The caption under a picture is optional
function cleanCaption(value) {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') throw new GroupError('bad_body', 'Nieprawidłowy podpis');
    const caption = value.trim();
    if (caption.length > MAX_BODY) throw new GroupError('bad_body', 'Podpis jest za długi (max ' + MAX_BODY + ' znaków)');
    return caption;
}

// What the conversation list and the push show for a message
function previewOf(body, hasImage, max) {
    const text = gifPreviewText(body) || body;
    const full = hasImage ? '📷 ' + (text || 'Zdjęcie') : text;
    return max ? full.slice(0, max) : full;
}

// ---------- stores ----------
function createMemoryStore(getUsers) {
    const groups = [];            // { id, name, createdBy, createdAt }
    const members = [];           // { groupId, userId, role, joinedAt, lastReadId, firstVisibleId, muted }
    const messages = [];          // { id, groupId, senderId, body, createdAt }
    const reactions = [];         // { messageId, userId, emoji }
    let nextGroupId = 1;
    let nextMessageId = 1;
    const nameOf = id => { const u = getUsers().find(x => Number(x.id) === Number(id)); return u ? u.username : null; };
    const maxMessageId = groupId => messages.filter(m => m.groupId === groupId).reduce((max, m) => Math.max(max, m.id), 0);
    const member = (groupId, userId) => members.find(m => m.groupId === groupId && m.userId === userId) || null;
    return {
        async usersByIds(ids) { return getUsers().filter(u => ids.includes(Number(u.id))).map(u => ({ id: Number(u.id), username: u.username })); },
        async createGroup({ name, createdBy, memberIds, now }) {
            const id = nextGroupId++;
            groups.push({ id, name, createdBy, createdAt: now });
            memberIds.forEach(userId => members.push({
                groupId: id, userId, role: userId === createdBy ? 'admin' : 'member', joinedAt: now, lastReadId: 0, firstVisibleId: 0, muted: false
            }));
            return id;
        },
        async getGroup(id) { return groups.find(g => g.id === id) || null; },
        async renameGroup(id, name) { const g = groups.find(x => x.id === id); if (g) g.name = name; },
        async deleteGroup(id) {
            [members, messages, reactions].forEach(list => {
                for (let i = list.length - 1; i >= 0; i--) {
                    const row = list[i];
                    const belongs = list === reactions
                        ? !messages.some(m => m.id === row.messageId)
                        : row.groupId === id;
                    if (belongs) list.splice(i, 1);
                }
            });
            const index = groups.findIndex(g => g.id === id);
            if (index >= 0) groups.splice(index, 1);
        },
        async getMembership(groupId, userId) { const m = member(groupId, userId); return m ? { ...m } : null; },
        async listMembers(groupId) {
            return members.filter(m => m.groupId === groupId)
                .map(m => ({ ...m, username: nameOf(m.userId) || '?' }))
                .sort((a, b) => a.joinedAt - b.joinedAt || a.userId - b.userId);
        },
        async addMembers(groupId, userIds, now) {
            const visibleFrom = maxMessageId(groupId);
            userIds.forEach(userId => {
                if (!member(groupId, userId)) members.push({ groupId, userId, role: 'member', joinedAt: now, lastReadId: visibleFrom, firstVisibleId: visibleFrom, muted: false });
            });
        },
        async removeMember(groupId, userId) { const i = members.findIndex(m => m.groupId === groupId && m.userId === userId); if (i >= 0) members.splice(i, 1); },
        async setRole(groupId, userId, role) { const m = member(groupId, userId); if (m) m.role = role; },
        async setMuted(groupId, userId, muted) { const m = member(groupId, userId); if (m) m.muted = !!muted; },
        async addMessage({ groupId, senderId, body, now, image }) { const id = nextMessageId++; messages.push({ id, groupId, senderId, body, createdAt: now, image: image || null }); return id; },
        async listMessages(groupId, afterId, limit) {
            return messages.filter(m => m.groupId === groupId && m.id > afterId)
                .sort((a, b) => a.id - b.id).slice(-limit)
                .map(m => ({ id: m.id, senderId: m.senderId, senderName: nameOf(m.senderId), body: m.body, createdAt: m.createdAt, image: m.image }));
        },
        async getMessage(messageId) { const m = messages.find(x => x.id === messageId); return m ? { id: m.id, groupId: m.groupId, image: m.image } : null; },
        async listImageNames(groupId) { return messages.filter(m => m.groupId === groupId && m.image).map(m => m.image.name); },
        async markRead(groupId, userId, upToId) { const m = member(groupId, userId); if (m) m.lastReadId = Math.max(m.lastReadId, upToId); },
        async listGroupsForUser(userId) {
            return members.filter(m => m.userId === userId).map(m => {
                const group = groups.find(g => g.id === m.groupId);
                const own = messages.filter(x => x.groupId === m.groupId && x.id > m.firstVisibleId);
                const last = own.length ? own[own.length - 1] : null;
                return {
                    id: group.id, name: group.name, createdAt: group.createdAt, muted: m.muted,
                    memberCount: members.filter(x => x.groupId === m.groupId).length,
                    unread: own.filter(x => x.id > m.lastReadId && x.senderId !== userId).length,
                    last: last ? { body: last.body, hasImage: !!last.image, createdAt: last.createdAt, senderId: last.senderId, senderName: nameOf(last.senderId) } : null
                };
            });
        },
        async unreadTotal(userId) {
            return members.filter(m => m.userId === userId).reduce((sum, m) =>
                sum + messages.filter(x => x.groupId === m.groupId && x.id > Math.max(m.lastReadId, m.firstVisibleId) && x.senderId !== userId).length, 0);
        },
        async toggleReaction(messageId, userId, emoji) {
            const i = reactions.findIndex(r => r.messageId === messageId && r.userId === userId && r.emoji === emoji);
            if (i >= 0) { reactions.splice(i, 1); return 1; }
            reactions.push({ messageId, userId, emoji });
            return 0;
        },
        // rows shaped like the SQL aggregate: { message_id, emoji, cnt, mine }
        async reactionRows(messageIds, userId) {
            const byKey = new Map();
            reactions.filter(r => messageIds.includes(r.messageId)).forEach(r => {
                const key = r.messageId + '|' + r.emoji;
                const row = byKey.get(key) || { message_id: r.messageId, emoji: r.emoji, cnt: 0, mine: 0 };
                row.cnt++; if (r.userId === userId) row.mine = 1;
                byKey.set(key, row);
            });
            return [...byKey.values()];
        },
        async reactionPeople(messageId) {
            return reactions.filter(r => r.messageId === messageId)
                .map(r => ({ emoji: r.emoji, username: nameOf(r.userId) || 'Były użytkownik' }));
        }
    };
}

function createSqlStore(db) {
    let ready = null;
    const ensure = () => {
        if (!ready) {
            ready = (async () => {
                const tail = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
                await db.execute(`CREATE TABLE IF NOT EXISTS chat_groups (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    name VARCHAR(60) NOT NULL,
                    created_by INT NULL,
                    created_at DATETIME(3) NOT NULL,
                    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
                ) ${tail}`);
                await db.execute(`CREATE TABLE IF NOT EXISTS chat_group_members (
                    group_id INT NOT NULL,
                    user_id INT NOT NULL,
                    role VARCHAR(10) NOT NULL DEFAULT 'member',
                    joined_at DATETIME(3) NOT NULL,
                    last_read_id INT NOT NULL DEFAULT 0,
                    first_visible_id INT NOT NULL DEFAULT 0,
                    muted TINYINT(1) NOT NULL DEFAULT 0,
                    PRIMARY KEY (group_id, user_id),
                    INDEX idx_cgm_user (user_id),
                    FOREIGN KEY (group_id) REFERENCES chat_groups(id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ${tail}`);
                await db.execute(`CREATE TABLE IF NOT EXISTS chat_group_messages (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    group_id INT NOT NULL,
                    sender_user_id INT NULL,
                    body TEXT NOT NULL,
                    created_at DATETIME(3) NOT NULL,
                    INDEX idx_cgmsg_group (group_id, id),
                    FOREIGN KEY (group_id) REFERENCES chat_groups(id) ON DELETE CASCADE,
                    FOREIGN KEY (sender_user_id) REFERENCES users(id) ON DELETE SET NULL
                ) ${tail}`);
                // Pictures (added after the first release of this table): the file name and the
                // size the picture will have, so the chat can reserve room before it loads
                const [hasImage] = await db.execute(
                    `SELECT 1 FROM information_schema.COLUMNS
                     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'chat_group_messages' AND COLUMN_NAME = 'image'`
                );
                if (!hasImage.length) {
                    await db.execute('ALTER TABLE chat_group_messages ADD COLUMN image VARCHAR(40) NULL, ADD COLUMN image_w SMALLINT NULL, ADD COLUMN image_h SMALLINT NULL');
                }
                // Same privacy contract as the other reaction tables: user_id is stored
                // for the toggle only and never emitted (clients see { emoji, count, mine }).
                await db.execute(`CREATE TABLE IF NOT EXISTS chat_group_reactions (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    message_id INT NOT NULL,
                    user_id INT NOT NULL,
                    emoji VARCHAR(16) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE KEY uniq_cg_message_user_emoji (message_id, user_id, emoji),
                    INDEX idx_cg_reaction_message (message_id),
                    FOREIGN KEY (message_id) REFERENCES chat_group_messages(id) ON DELETE CASCADE,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ${tail}`);
            })().catch(err => { ready = null; throw err; });
        }
        return ready;
    };
    const rows = async (sql, params) => { await ensure(); const [result] = await db.execute(sql, params || []); return result; };
    const toMember = r => ({
        groupId: r.group_id, userId: r.user_id, username: r.username, role: r.role, muted: !!r.muted,
        joinedAt: new Date(r.joined_at).getTime(), lastReadId: r.last_read_id, firstVisibleId: r.first_visible_id
    });
    return {
        async usersByIds(ids) {
            if (!ids.length) return [];
            return (await rows(`SELECT id, username FROM users WHERE id IN (${ids.map(() => '?').join(',')})`, ids))
                .map(r => ({ id: Number(r.id), username: r.username }));
        },
        async createGroup({ name, createdBy, memberIds, now }) {
            const created = await rows('INSERT INTO chat_groups (name, created_by, created_at) VALUES (?, ?, ?)', [name, createdBy, new Date(now)]);
            const id = created.insertId;
            for (const userId of memberIds) {
                await rows(
                    'INSERT INTO chat_group_members (group_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)',
                    [id, userId, userId === createdBy ? 'admin' : 'member', new Date(now)]
                );
            }
            return id;
        },
        async getGroup(id) {
            const result = await rows('SELECT id, name, created_by, created_at FROM chat_groups WHERE id = ?', [id]);
            return result.length ? { id: result[0].id, name: result[0].name, createdBy: result[0].created_by, createdAt: new Date(result[0].created_at).getTime() } : null;
        },
        async renameGroup(id, name) { await rows('UPDATE chat_groups SET name = ? WHERE id = ?', [name, id]); },
        async deleteGroup(id) { await rows('DELETE FROM chat_groups WHERE id = ?', [id]); },
        async getMembership(groupId, userId) {
            const result = await rows(
                'SELECT group_id, user_id, role, joined_at, last_read_id, first_visible_id, muted, NULL AS username FROM chat_group_members WHERE group_id = ? AND user_id = ?',
                [groupId, userId]
            );
            return result.length ? toMember(result[0]) : null;
        },
        async listMembers(groupId) {
            const result = await rows(
                `SELECT m.group_id, m.user_id, m.role, m.joined_at, m.last_read_id, m.first_visible_id, m.muted, u.username
                 FROM chat_group_members m JOIN users u ON u.id = m.user_id
                 WHERE m.group_id = ? ORDER BY m.joined_at, m.user_id`,
                [groupId]
            );
            return result.map(toMember);
        },
        async addMembers(groupId, userIds, now) {
            const top = await rows('SELECT COALESCE(MAX(id), 0) AS top FROM chat_group_messages WHERE group_id = ?', [groupId]);
            const visibleFrom = Number(top[0].top);
            for (const userId of userIds) {
                await rows(
                    'INSERT IGNORE INTO chat_group_members (group_id, user_id, role, joined_at, last_read_id, first_visible_id) VALUES (?, ?, ?, ?, ?, ?)',
                    [groupId, userId, 'member', new Date(now), visibleFrom, visibleFrom]
                );
            }
        },
        async removeMember(groupId, userId) { await rows('DELETE FROM chat_group_members WHERE group_id = ? AND user_id = ?', [groupId, userId]); },
        async setRole(groupId, userId, role) { await rows('UPDATE chat_group_members SET role = ? WHERE group_id = ? AND user_id = ?', [role, groupId, userId]); },
        async setMuted(groupId, userId, muted) { await rows('UPDATE chat_group_members SET muted = ? WHERE group_id = ? AND user_id = ?', [muted ? 1 : 0, groupId, userId]); },
        async addMessage({ groupId, senderId, body, now, image }) {
            const result = await rows(
                'INSERT INTO chat_group_messages (group_id, sender_user_id, body, created_at, image, image_w, image_h) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [groupId, senderId, body, new Date(now), image ? image.name : null, image ? image.width : null, image ? image.height : null]
            );
            return result.insertId;
        },
        async listMessages(groupId, afterId, limit) {
            const result = await rows(
                `SELECT m.id, m.sender_user_id, u.username, m.body, m.created_at, m.image, m.image_w, m.image_h
                 FROM chat_group_messages m LEFT JOIN users u ON u.id = m.sender_user_id
                 WHERE m.group_id = ? AND m.id > ? ORDER BY m.id DESC LIMIT ?`,
                [groupId, afterId, limit]
            );
            return result.reverse().map(r => ({
                id: r.id, senderId: r.sender_user_id, senderName: r.username, body: r.body, createdAt: new Date(r.created_at).getTime(),
                image: r.image ? { name: r.image, width: r.image_w, height: r.image_h } : null
            }));
        },
        async getMessage(messageId) {
            const result = await rows('SELECT id, group_id, image, image_w, image_h FROM chat_group_messages WHERE id = ?', [messageId]);
            return result.length
                ? { id: result[0].id, groupId: result[0].group_id, image: result[0].image ? { name: result[0].image, width: result[0].image_w, height: result[0].image_h } : null }
                : null;
        },
        async listImageNames(groupId) {
            return (await rows('SELECT image FROM chat_group_messages WHERE group_id = ? AND image IS NOT NULL', [groupId])).map(r => r.image);
        },
        async markRead(groupId, userId, upToId) {
            await rows('UPDATE chat_group_members SET last_read_id = GREATEST(last_read_id, ?) WHERE group_id = ? AND user_id = ?', [upToId, groupId, userId]);
        },
        async listGroupsForUser(userId) {
            const result = await rows(
                `SELECT g.id, g.name, g.created_at, m.muted, m.last_read_id, m.first_visible_id,
                    (SELECT COUNT(*) FROM chat_group_members x WHERE x.group_id = g.id) AS member_count,
                    (SELECT COUNT(*) FROM chat_group_messages u
                        WHERE u.group_id = g.id AND u.id > GREATEST(m.last_read_id, m.first_visible_id)
                          AND (u.sender_user_id IS NULL OR u.sender_user_id <> ?)) AS unread,
                    lm.body AS last_body, (lm.image IS NOT NULL) AS last_has_image, lm.created_at AS last_at, lm.sender_user_id AS last_sender, su.username AS last_sender_name
                 FROM chat_group_members m
                 JOIN chat_groups g ON g.id = m.group_id
                 LEFT JOIN chat_group_messages lm ON lm.id = (
                     SELECT MAX(id) FROM chat_group_messages WHERE group_id = g.id AND id > m.first_visible_id)
                 LEFT JOIN users su ON su.id = lm.sender_user_id
                 WHERE m.user_id = ?`,
                [userId, userId]
            );
            return result.map(r => ({
                id: r.id, name: r.name, createdAt: new Date(r.created_at).getTime(), muted: !!r.muted,
                memberCount: Number(r.member_count), unread: Number(r.unread),
                last: r.last_at ? { body: r.last_body, hasImage: !!r.last_has_image, createdAt: new Date(r.last_at).getTime(), senderId: r.last_sender, senderName: r.last_sender_name } : null
            }));
        },
        async unreadTotal(userId) {
            const result = await rows(
                `SELECT COUNT(*) AS count FROM chat_group_messages msg
                 JOIN chat_group_members m ON m.group_id = msg.group_id AND m.user_id = ?
                 WHERE msg.id > GREATEST(m.last_read_id, m.first_visible_id)
                   AND (msg.sender_user_id IS NULL OR msg.sender_user_id <> ?)`,
                [userId, userId]
            );
            return Number(result[0].count);
        },
        // Toggle: delete first, insert only when nothing was removed. INSERT IGNORE
        // swallows the duplicate key a racing double tap causes.
        async toggleReaction(messageId, userId, emoji) {
            const removed = await rows('DELETE FROM chat_group_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?', [messageId, userId, emoji]);
            if (!removed.affectedRows) await rows('INSERT IGNORE INTO chat_group_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)', [messageId, userId, emoji]);
            return removed.affectedRows;
        },
        async reactionRows(messageIds, userId) {
            if (!messageIds.length) return [];
            return rows(
                `SELECT message_id, emoji, COUNT(*) AS cnt, MAX(user_id = ?) AS mine
                 FROM chat_group_reactions WHERE message_id IN (${messageIds.map(() => '?').join(',')})
                 GROUP BY message_id, emoji`,
                [userId, ...messageIds]
            );
        },
        async reactionPeople(messageId) {
            return rows(
                `SELECT r.emoji, u.username
                 FROM chat_group_reactions r
                 LEFT JOIN users u ON u.id = r.user_id
                 WHERE r.message_id = ?
                 ORDER BY r.created_at, r.id`,
                [messageId]
            ).then(result => result.map(r => ({ emoji: r.emoji, username: r.username || 'Były użytkownik' })));
        }
    };
}

// ---------- the groups ----------
// notify({ groupId, groupName, senderName, preview, recipientIds }) sends the push
// images = { save(buffer) -> name, filePath(name), remove(names) }: where the pictures live
// polls = lib/chat-polls.js (votes here are shown with names)
function createChatGroups(store, { notify, images, polls } = {}) {
    async function requireMember(groupId, userId) {
        const membership = await store.getMembership(groupId, userId);
        // A group you are not in does not exist, as far as you are concerned
        if (!membership) throw new GroupError('not_found', 'Nie znaleziono grupy');
        return membership;
    }
    async function requireAdmin(groupId, userId) {
        const membership = await requireMember(groupId, userId);
        if (membership.role !== 'admin') throw new GroupError('forbidden', 'Tylko administrator grupy może to zrobić');
        return membership;
    }
    async function checkUsers(ids) {
        const found = await store.usersByIds(ids);
        if (found.length !== ids.length) throw new GroupError('bad_members', 'Nie znaleziono wybranej osoby');
        return found;
    }
    // Sending counts as having read everything up to your own message; then the push
    async function afterSend(groupId, userId, messageId, preview) {
        await store.markRead(groupId, userId, messageId);
        if (!notify) return;
        try {
            const [group, members] = await Promise.all([store.getGroup(groupId), store.listMembers(groupId)]);
            const sender = members.find(m => m.userId === userId);
            await notify({
                groupId: publicId(groupId),
                groupName: group.name,
                senderName: sender ? sender.username : 'Ktoś',
                senderId: userId,
                preview,
                recipientIds: members.filter(m => m.userId !== userId && !m.muted).map(m => m.userId)
            });
        } catch (err) { /* the message is sent; a failed push must not undo it */ }
    }

    return {
        // The conversation-list rows for this person
        async listForUser(userId) {
            const groups = await store.listGroupsForUser(userId);
            return groups.map(group => ({
                id: publicId(group.id),
                isNamedGroup: true,
                otherLabel: group.name,
                memberCount: group.memberCount,
                muted: group.muted,
                unreadCount: group.unread,
                lastBody: group.last ? (group.last.senderId === userId ? 'Ty' : (group.last.senderName || 'Ktoś')) + ': ' + previewOf(group.last.body, group.last.hasImage) : null,
                lastAt: new Date(group.last ? group.last.createdAt : group.createdAt).toISOString()
            }));
        },

        async unreadTotal(userId) { return store.unreadTotal(userId); },

        async create(userId, { name, memberIds }, now = Date.now()) {
            const cleanedName = cleanName(name);
            const others = cleanIds(memberIds).filter(id => id !== userId);
            if (others.length < 1) throw new GroupError('bad_members', 'Wybierz przynajmniej jedną osobę');
            if (others.length + 1 > MAX_MEMBERS) throw new GroupError('too_many', 'W grupie może być najwyżej ' + MAX_MEMBERS + ' osób');
            await checkUsers(others);
            const id = await store.createGroup({ name: cleanedName, createdBy: userId, memberIds: [userId, ...others], now });
            return { id: publicId(id) };
        },

        // The open conversation: who is in, the messages (only those since this person joined),
        // reactions. Opening it marks everything read.
        async open(userId, rawId) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            const membership = await requireMember(groupId, userId);
            const group = await store.getGroup(groupId);
            if (!group) throw new GroupError('not_found', 'Nie znaleziono grupy');
            const [members, messages] = await Promise.all([
                store.listMembers(groupId),
                store.listMessages(groupId, membership.firstVisibleId, MESSAGES_SHOWN)
            ]);
            const reactionMap = groupReactionsByMessage(await store.reactionRows(messages.map(m => m.id), userId));
            // Polls on these messages; voters are shown by name (current members only)
            const pollViews = polls
                ? await polls.viewsFor(publicId(groupId), messages.map(m => m.id), userId, { names: new Map(members.map(m => [m.userId, m.username])) })
                : new Map();
            if (messages.length) await store.markRead(groupId, userId, messages[messages.length - 1].id);
            return {
                group: { id: publicId(group.id), name: group.name, role: membership.role, muted: membership.muted, memberCount: members.length },
                members: members.map(m => ({ id: m.userId, name: m.username, role: m.role, you: m.userId === userId })),
                messages: messages.map(m => ({
                    id: m.id,
                    body: m.body,
                    createdAt: new Date(m.createdAt).toISOString(),
                    senderId: m.senderId,
                    senderName: m.senderName || 'Były użytkownik',
                    image: m.image ? { url: imageUrl(group.id, m.id), width: m.image.width, height: m.image.height } : null,
                    fromMe: m.senderId === userId,
                    poll: pollViews.get(Number(m.id)) || null,
                    reactions: reactionMap.get(Number(m.id)) || []
                }))
            };
        },

        // A poll is a chat message ("📊 question") with the poll attached
        async createPoll(userId, rawId, input, now = Date.now()) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            await requireMember(groupId, userId);
            if (!polls) throw new GroupError('no_polls', 'Ankiety są wyłączone');
            const clean = polls.clean(input);
            const body = polls.pollMessageBody(clean.question);
            const id = await store.addMessage({ groupId, senderId: userId, body, now });
            await polls.create(publicId(groupId), id, userId, clean, now);
            await afterSend(groupId, userId, id, body.slice(0, 100));
            return { id };
        },

        // The poll of a message this person can see (not one from before they joined)
        async visiblePoll(userId, rawId, rawPollId) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            const membership = await requireMember(groupId, userId);
            if (!polls) throw new GroupError('no_polls', 'Ankiety są wyłączone');
            const poll = await polls.get(publicId(groupId), Number(rawPollId));
            const message = await store.getMessage(poll.messageId);
            if (!message || message.groupId !== groupId || message.id <= membership.firstVisibleId) throw new GroupError('not_found', 'Nie znaleziono ankiety');
            return poll;
        },
        async votePoll(userId, rawId, rawPollId, optionIds) {
            const poll = await this.visiblePoll(userId, rawId, rawPollId);
            await polls.vote(poll, userId, optionIds);
        },
        async closePoll(userId, rawId, rawPollId) {
            const poll = await this.visiblePoll(userId, rawId, rawPollId);
            await polls.close(poll, userId);
        },

        async send(userId, rawId, rawBody, now = Date.now()) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            const body = cleanBody(rawBody);
            await requireMember(groupId, userId);
            const id = await store.addMessage({ groupId, senderId: userId, body, now });
            await afterSend(groupId, userId, id, previewOf(body, false, 100));
            return { id };
        },

        // The route checks this before it takes the upload in: a picture costs real work
        async assertMember(userId, rawId) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            await requireMember(groupId, userId);
        },

        // `image` is what lib/chat-images.js made: { buffer, width, height }. The caption may be empty.
        async sendImage(userId, rawId, image, rawCaption, now = Date.now()) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            const caption = cleanCaption(rawCaption);
            await requireMember(groupId, userId);
            if (!images) throw new GroupError('no_images', 'Zdjęcia są wyłączone');
            const name = await images.save(image.buffer);
            let id;
            try {
                id = await store.addMessage({ groupId, senderId: userId, body: caption, now, image: { name, width: image.width, height: image.height } });
            } catch (err) {
                await images.remove([name]);          // no message, so no file either
                throw err;
            }
            await afterSend(groupId, userId, id, previewOf(caption, true, 100));
            return { id };
        },

        // The file behind a picture: only for members, only for messages they can see
        async imageFile(userId, rawId, messageId) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            const membership = await requireMember(groupId, userId);
            const message = await store.getMessage(Number(messageId));
            if (!message || message.groupId !== groupId || message.id <= membership.firstVisibleId || !message.image) {
                throw new GroupError('not_found', 'Nie znaleziono zdjęcia');
            }
            const file = images ? images.filePath(message.image.name) : null;
            if (!file) throw new GroupError('not_found', 'Nie znaleziono zdjęcia');
            return { file };
        },

        async rename(userId, rawId, name) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            await requireAdmin(groupId, userId);
            await store.renameGroup(groupId, cleanName(name));
        },

        async addMembers(userId, rawId, userIds, now = Date.now()) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            await requireAdmin(groupId, userId);
            const ids = cleanIds(userIds);
            if (!ids.length) throw new GroupError('bad_members', 'Wybierz osoby');
            await checkUsers(ids);
            const current = await store.listMembers(groupId);
            const fresh = ids.filter(id => !current.some(m => m.userId === id));
            if (current.length + fresh.length > MAX_MEMBERS) throw new GroupError('too_many', 'W grupie może być najwyżej ' + MAX_MEMBERS + ' osób');
            if (fresh.length) await store.addMembers(groupId, fresh, now);
            return { added: fresh.length };
        },

        // The admin removes somebody, or anybody leaves (targetId = themselves)
        async removeMember(userId, rawId, targetId) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            const target = Number(targetId);
            const me = await requireMember(groupId, userId);
            if (target !== userId && me.role !== 'admin') throw new GroupError('forbidden', 'Tylko administrator grupy może usuwać osoby');
            const targetMembership = await store.getMembership(groupId, target);
            if (!targetMembership) throw new GroupError('not_found', 'Tej osoby nie ma w grupie');
            await store.removeMember(groupId, target);
            if (polls) await polls.removeVotesOf(publicId(groupId), target);   // whoever leaves takes their votes with them
            const remaining = await store.listMembers(groupId);
            if (remaining.length === 0) {
                const files = await store.listImageNames(groupId);
                await store.deleteGroup(groupId);
                if (polls) await polls.deleteScope(publicId(groupId));
                if (images && files.length) await images.remove(files);   // the pictures go with the group
                return { deleted: true };
            }
            // the last admin left: the person who has been here longest takes over
            if (!remaining.some(m => m.role === 'admin')) await store.setRole(groupId, remaining[0].userId, 'admin');
            return { deleted: false };
        },

        async setMuted(userId, rawId, muted) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            await requireMember(groupId, userId);
            await store.setMuted(groupId, userId, !!muted);
        },

        // Same contract as the other chats: allowlisted emoji, idempotent toggle, aggregate-only reply
        async toggleReaction(userId, rawId, messageId, emoji) {
            const groupId = parseGroupId(rawId);
            if (groupId === null) throw new GroupError('not_found', 'Nie znaleziono grupy');
            if (!isAllowedReactionEmoji(emoji)) throw new GroupError('bad_reaction', 'Nieprawidłowa reakcja');
            const membership = await requireMember(groupId, userId);
            const message = await store.getMessage(Number(messageId));
            if (!message || message.groupId !== groupId || message.id <= membership.firstVisibleId) throw new GroupError('not_found', 'Nie znaleziono wiadomości');
            const action = toggleAction(await store.toggleReaction(message.id, userId, emoji));
            const rows = (await store.reactionRows([message.id], userId)).filter(row => Number(row.message_id) === message.id);
            return { action, messageId: message.id, emoji, reactions: buildReactionList(rows) };
        },

        async reactionParticipants(userId, rawId, rawMessageId) {
            const groupId = parseGroupId(rawId);
            const messageId = Number(rawMessageId);
            if (groupId === null || !Number.isInteger(messageId) || messageId <= 0) {
                throw new GroupError('not_found', 'Nie znaleziono wiadomości');
            }
            const membership = await requireMember(groupId, userId);
            const message = await store.getMessage(messageId);
            if (!message || message.groupId !== groupId || message.id <= membership.firstVisibleId) {
                throw new GroupError('not_found', 'Nie znaleziono wiadomości');
            }
            const [reactionRows, people] = await Promise.all([
                store.reactionRows([message.id], userId),
                store.reactionPeople(message.id)
            ]);
            const namesByEmoji = new Map();
            people.forEach(person => {
                const names = namesByEmoji.get(person.emoji) || [];
                names.push(person.username);
                namesByEmoji.set(person.emoji, names);
            });
            return {
                messageId: message.id,
                reactions: buildReactionList(reactionRows).map(reaction => ({
                    emoji: reaction.emoji,
                    names: namesByEmoji.get(reaction.emoji) || []
                }))
            };
        }
    };
}

// "Ola · Rodzina: tekst" as a push to the other, un-muted members. Never to the
// sender's own devices (see sendPushToUsers).
async function pushNotify({ groupId, groupName, senderName, senderId, preview, recipientIds }) {
    const { sendPushToUsers } = require('./push');
    const text = preview.length > 90 ? preview.slice(0, 87) + '...' : preview;
    await sendPushToUsers(
        recipientIds,
        senderName + ' · ' + groupName,
        text,
        { url: '/wiadomosci?rozmowa=' + groupId, threadId: groupId, isNamedGroup: true },
        { excludeUserId: senderId }
    );
}

// The one the app uses: MariaDB, or memory in demo mode (demo users from lib/demo-data.js)
let chatGroups = null;
function getChatGroups() {
    if (!chatGroups) {
        const store = DEMO_MODE ? createMemoryStore(() => require('./demo-data').demoChat.users) : createSqlStore(pool);
        chatGroups = createChatGroups(store, { notify: pushNotify, images: require('./chat-images').getImageStorage(), polls: require('./chat-polls').getPolls() });
    }
    return chatGroups;
}

module.exports = {
    getChatGroups, createChatGroups, createMemoryStore, createSqlStore, GroupError, parseGroupId,
    MAX_MEMBERS, MAX_NAME, MAX_BODY, MESSAGES_SHOWN
};
