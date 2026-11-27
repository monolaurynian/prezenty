// Named group chats API (lib/chat-groups.js). Every route is for signed-in
// people and only ever touches groups the caller belongs to: a group you are
// not in answers 404, as if it did not exist.
const express = require('express');
const router = express.Router();
const { requireAuth } = require('../lib/auth');
const { getChatGroups, GroupError } = require('../lib/chat-groups');
const { reactionRateAllows } = require('../lib/chat');
const { handleDbError, badRequest, forbidden, notFound } = require('../lib/http-errors');

function fail(err, res) {
    if (err instanceof GroupError) {
        if (err.code === 'not_found') return notFound(res, err.message);
        if (err.code === 'forbidden') return forbidden(res, err.message);
        return badRequest(res, err.message);
    }
    return handleDbError(err, res, 'Błąd grupy');
}

router.post('/api/wiadomosci/groups', requireAuth, async (req, res) => {
    try {
        const result = await getChatGroups().create(req.session.userId, req.body || {});
        res.status(201).json(result);
    } catch (err) { fail(err, res); }
});

router.get('/api/wiadomosci/groups/:id', requireAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        res.json(await getChatGroups().open(req.session.userId, req.params.id));
    } catch (err) { fail(err, res); }
});

router.post('/api/wiadomosci/groups/:id/messages', requireAuth, async (req, res) => {
    try {
        const result = await getChatGroups().send(req.session.userId, req.params.id, req.body && req.body.body);
        res.status(201).json({ success: true, id: result.id });
    } catch (err) { fail(err, res); }
});

router.put('/api/wiadomosci/groups/:id', requireAuth, async (req, res) => {
    try {
        await getChatGroups().rename(req.session.userId, req.params.id, req.body && req.body.name);
        res.json({ success: true });
    } catch (err) { fail(err, res); }
});

router.post('/api/wiadomosci/groups/:id/members', requireAuth, async (req, res) => {
    try {
        const result = await getChatGroups().addMembers(req.session.userId, req.params.id, req.body && req.body.userIds);
        res.json({ success: true, added: result.added });
    } catch (err) { fail(err, res); }
});

// The admin removes somebody; anybody removes themselves (= leaves)
router.delete('/api/wiadomosci/groups/:id/members/:userId', requireAuth, async (req, res) => {
    try {
        const result = await getChatGroups().removeMember(req.session.userId, req.params.id, req.params.userId);
        res.json({ success: true, deleted: result.deleted });
    } catch (err) { fail(err, res); }
});

router.put('/api/wiadomosci/groups/:id/mute', requireAuth, async (req, res) => {
    try {
        await getChatGroups().setMuted(req.session.userId, req.params.id, !!(req.body && req.body.muted));
        res.json({ success: true });
    } catch (err) { fail(err, res); }
});

router.post('/api/wiadomosci/groups/:id/messages/:messageId/reactions', requireAuth, async (req, res) => {
    // Shares the per-user bucket with the other chats: the limit is about how fast one person taps
    if (!reactionRateAllows(req.session.userId)) {
        return res.status(429).json({ error: 'Zbyt wiele reakcji. Odczekaj chwilę' });
    }
    const messageId = Number(req.params.messageId);
    if (!Number.isInteger(messageId) || messageId <= 0) return badRequest(res, 'Nieprawidłowa wiadomość');
    try {
        const result = await getChatGroups().toggleReaction(req.session.userId, req.params.id, messageId, req.body && req.body.emoji);
        res.json({ success: true, ...result });
    } catch (err) { fail(err, res); }
});

module.exports = router;
