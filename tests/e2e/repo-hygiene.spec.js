'use strict';
/**
 * Repository hygiene: things that went wrong quietly before.
 *
 *  - A UTF-8 byte-order mark at the start of a source file (an editor or a
 *    Windows PowerShell "-Encoding UTF8" write adds one): a stray first
 *    character, and a whole-file change in git.
 *  - Carriage returns in the scripts that run on the Linux VM (bash stops at
 *    "\r" with a baffling "command not found").
 * Only tracked files are looked at, and .agents/ (workflow notes) is skipped.
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { test, expect } = require('../fixtures');

const ROOT = path.join(__dirname, '..', '..');
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter(Boolean).filter(file => !file.startsWith('.agents/') && fs.existsSync(path.join(ROOT, file)));

test.describe('repository hygiene', () => {
    test('no tracked source file starts with a byte-order mark', () => {
        const textual = /\.(js|css|html|json|md|sh|yml|yaml|txt|svg|service|timer|example)$|^\.(gitignore|gitattributes|editorconfig)$/;
        const offenders = tracked.filter(file => textual.test(file)).filter(file => {
            const fd = fs.openSync(path.join(ROOT, file), 'r');
            const head = Buffer.alloc(3);
            fs.readSync(fd, head, 0, 3, 0);
            fs.closeSync(fd);
            return head[0] === 0xEF && head[1] === 0xBB && head[2] === 0xBF;
        });

        expect(offenders, 'files that start with a BOM (re-save as UTF-8 without BOM)').toEqual([]);
    });

    test('scripts that run on the Linux VM have LF line endings', () => {
        const scripts = tracked.filter(file => /^deploy\/oracle\/.*\.(sh|service|timer)$/.test(file));
        expect(scripts.length).toBeGreaterThan(0);
        const offenders = scripts.filter(file => fs.readFileSync(path.join(ROOT, file)).includes(13));
        expect(offenders, 'files with CR characters').toEqual([]);
    });

    test('UI libraries are loaded from local vendor assets', () => {
        const publicFiles = tracked.filter(file => /^public\/.*\.(html|js|css)$/.test(file));
        const externalAssets = publicFiles.filter(file =>
            /https:\/\/(?:cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)\//.test(
                fs.readFileSync(path.join(ROOT, file), 'utf8')
            )
        );
        expect(externalAssets).toEqual([]);
        [
            'public/vendor/bootstrap/css/bootstrap.min.css',
            'public/vendor/bootstrap/js/bootstrap.bundle.min.js',
            'public/vendor/fontawesome/css/all.min.css',
            'public/vendor/remixicon/fonts/remixicon.css'
        ].forEach(file => expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true));
    });
});