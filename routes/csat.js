// CSAT survey API (lib/csat.js). The popup uses status / answer / comment /
// dismiss (any signed-in person); the results are for admins only.
const express = require('express');
const router = express.Router();
const { requireAuth } = require('../lib/auth');
const { csat, isAdmin, CsatError } = require('../lib/csat');
const { handleDbError, badRequest, forbidden, conflict, notFound } = require('../lib/http-errors');
const log = require('../lib/log');

function fail(err, res) {
    if (err instanceof CsatError) {
        if (err.code === 'not_eligible') return conflict(res, err.message);
        if (err.code === 'not_found') return notFound(res, err.message);
        if (err.code === 'too_late') return conflict(res, err.message);
        return badRequest(res, err.message);
    }
    return handleDbError(err, res, 'Błąd ankiety');
}

// { show: should the popup be offered now, admin: may this person see the results }
router.get('/api/csat/status', requireAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        res.json({ show: await csat.isEligible(req.session.userId), admin: isAdmin(req.session) });
    } catch (err) {
        // The survey is a nicety: never get in the way of the app
        log.debug('[CSAT] status failed:', err.message);
        res.json({ show: false, admin: isAdmin(req.session) });
    }
});

router.post('/api/csat/answer', requireAuth, async (req, res) => {
    try {
        const result = await csat.answer(req.session.userId, req.body || {});
        res.status(201).json(result);
    } catch (err) { fail(err, res); }
});

router.post('/api/csat/answer/:id/comment', requireAuth, async (req, res) => {
    try {
        await csat.addComment(req.session.userId, Number(req.params.id), req.body && req.body.comment);
        res.json({ success: true });
    } catch (err) { fail(err, res); }
});

router.post('/api/csat/dismiss', requireAuth, async (req, res) => {
    try {
        await csat.dismiss(req.session.userId, !!(req.body && req.body.forever));
        res.json({ success: true });
    } catch (err) { fail(err, res); }
});

router.get('/api/csat/summary', requireAuth, async (req, res) => {
    if (!isAdmin(req.session)) return forbidden(res, 'Brak uprawnień');
    res.set('Cache-Control', 'no-store');
    try {
        const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 0;
        res.json(await csat.summary(days));
    } catch (err) { fail(err, res); }
});

module.exports = router;
