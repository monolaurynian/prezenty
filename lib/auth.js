const log = require('./log');
// Moved verbatim from server.js (Phase 2 split)

// Authentication middleware
function requireAuth(req, res, next) {
    log.debug('Auth check - session:', { userId: req.session.userId, username: req.session.username });
    if (req.session.userId) {
        log.debug('Auth successful for user:', req.session.username);
        next();
    } else {
        log.debug('Auth failed: no session');
        res.status(401).json({ error: 'Wymagana autoryzacja' });
    }
}

module.exports = { requireAuth };
