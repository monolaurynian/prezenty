// Named group chats API (lib/chat-groups.js). Every route is for signed-in
// people and only ever touches groups the caller belongs to: a group you are
// not in answers 404, as if it did not exist.
const express = require('express');
const router = express.Router();
const { requireAuth } = require('../lib/auth');
const multer = require('multer');
const { getChatGroups, GroupError } = require('../lib/chat-groups');
const { processUpload, uploadRateAllows, ImageError, MAX_UPLOAD_BYTES } = require('../lib/chat-images');
const { PollError } = require('../lib/chat-polls');
const { reactionRateAllows } = require('../lib/chat');
const { handleDbError, badRequest, forbidden, notFound } = require('../lib/http-errors');

function fail(err, res) {
    if (err instanceof PollError) {
        if (err.code === 'not_found') return notFound(res, err.message);
        if (err.code === 'forbidden') return forbidden(res, err.message);
        return badRequest(res, err.message);
    }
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

// A picture (JPG, PNG, WebP or GIF, up to 8 MB) with an optional caption. Members only; the upload
// is not even read for anybody else. What is stored is a re-encoded WebP (see lib/chat-images.js).
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 4, fieldSize: 8 * 1024 }
});
router.post('/api/wiadomosci/groups/:id/images', requireAuth, async (req, res) => {
    const groups = getChatGroups();
    try { await groups.assertMember(req.session.userId, req.params.id); } catch (err) { return fail(err, res); }
    if (!uploadRateAllows(req.session.userId)) return res.status(429).json({ error: 'Zbyt wiele zdjęć naraz. Odczekaj chwilę' });
    upload.single('image')(req, res, async (uploadError) => {
        if (uploadError) {
            if (uploadError.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'Zdjęcie jest za duże (max 8 MB)' });
            return badRequest(res, 'Nie udało się odebrać zdjęcia');
        }
        if (!req.file) return badRequest(res, 'Wybierz zdjęcie');
        try {
            const image = await processUpload(req.file.buffer);
            const result = await groups.sendImage(req.session.userId, req.params.id, image, req.body && req.body.caption);
            res.status(201).json({ success: true, id: result.id });
        } catch (err) {
            if (err instanceof ImageError) return badRequest(res, err.message);
            fail(err, res);
        }
    });
});

router.get('/api/wiadomosci/groups/:id/images/:messageId', requireAuth, async (req, res) => {
    const messageId = Number(req.params.messageId);
    if (!Number.isInteger(messageId) || messageId <= 0) return notFound(res, 'Nie znaleziono zdjęcia');
    try {
        const { file } = await getChatGroups().imageFile(req.session.userId, req.params.id, messageId);
        // Always a WebP we made ourselves; a picture never changes, but only its members may keep it
        res.set({ 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=31536000, immutable' });
        res.sendFile(file, err => {
            if (err && !res.headersSent) notFound(res, 'Nie znaleziono zdjęcia');
        });
    } catch (err) { fail(err, res); }
});

// Polls (lib/chat-polls.js). Here the votes are shown with names.
router.post('/api/wiadomosci/groups/:id/polls', requireAuth, async (req, res) => {
    try {
        const result = await getChatGroups().createPoll(req.session.userId, req.params.id, req.body || {});
        res.status(201).json({ success: true, id: result.id });
    } catch (err) { fail(err, res); }
});
router.post('/api/wiadomosci/groups/:id/polls/:pollId/votes', requireAuth, async (req, res) => {
    // Same per-person tap limit as the reactions
    if (!reactionRateAllows(req.session.userId)) return res.status(429).json({ error: 'Zbyt wiele kliknięć. Odczekaj chwilę' });
    try {
        await getChatGroups().votePoll(req.session.userId, req.params.id, Number(req.params.pollId), req.body && req.body.optionIds);
        res.json({ success: true });
    } catch (err) { fail(err, res); }
});
router.post('/api/wiadomosci/groups/:id/polls/:pollId/close', requireAuth, async (req, res) => {
    try {
        await getChatGroups().closePoll(req.session.userId, req.params.id, Number(req.params.pollId));
        res.json({ success: true });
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

router.get('/api/wiadomosci/groups/:id/messages/:messageId/reactions', requireAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        res.json(await getChatGroups().reactionParticipants(req.session.userId, req.params.id, req.params.messageId));
    } catch (err) { fail(err, res); }
});

module.exports = router;
