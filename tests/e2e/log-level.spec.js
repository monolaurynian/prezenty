'use strict';
/**
 * lib/log.js: the server is quiet by default.
 *  - log.info always prints; log.debug only with LOG_LEVEL=debug;
 *  - a normal run of the demo server does not log who is signed in on every
 *    request any more (that line made the production journal unreadable).
 * Pure: runs the module in a child process, no browser.
 */
const { execFileSync } = require('child_process');
const path = require('path');
const { test, expect } = require('../fixtures');

const ROOT = path.join(__dirname, '..', '..');
const run = level => execFileSync(process.execPath, ['-e',
    "const log = require('./lib/log'); log.debug('DEBUG-LINE'); log.info('INFO-LINE');"
], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, LOG_LEVEL: level } }).trim().split(/\r?\n/);

test.describe('log levels', () => {
    test('default and "info": debug lines are dropped', () => {
        expect(run('')).toEqual(['INFO-LINE']);
        expect(run('info')).toEqual(['INFO-LINE']);
        expect(run('nonsense')).toEqual(['INFO-LINE']);
    });

    test('"debug" prints both, in order', () => {
        expect(run('debug')).toEqual(['DEBUG-LINE', 'INFO-LINE']);
        expect(run('DEBUG')).toEqual(['DEBUG-LINE', 'INFO-LINE']);
    });
});
