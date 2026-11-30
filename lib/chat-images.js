// Pictures in named group chats: checking, shrinking and keeping the files.
//
// What comes in is untrusted. Whatever the sender uploads is decoded and
// re-encoded as WebP (at most 1600 px on the long side), so the stored file is
// never the sender's own bytes: no EXIF (GPS position, camera), no embedded
// scripts, no SVG, and it is always served as image/webp. Animated GIFs stay
// animated. Files live on the machine's disk (not in the database); the names
// are random, and the only way to a file is the members-only route.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { DEMO_MODE } = require('./db');

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_SIDE = 1600;
const MAX_FRAMES = 300;
const MAX_INPUT_PIXELS = 60e6;                       // guards against decompression bombs
const ALLOWED_FORMATS = ['jpeg', 'png', 'webp', 'gif'];
const FILE_NAME = /^[0-9a-f]{32}\.webp$/;

class ImageError extends Error {
    constructor(message) { super(message); this.code = 'bad_image'; }
}

// buffer in, { buffer, width, height } out (a WebP no wider or taller than MAX_SIDE)
async function processUpload(buffer) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw new ImageError('Wybierz zdjęcie');
    let meta;
    try {
        meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
    } catch (err) {
        throw new ImageError('To nie wygląda na zdjęcie');
    }
    if (!ALLOWED_FORMATS.includes(meta.format)) throw new ImageError('Dozwolone są zdjęcia JPG, PNG, WebP i GIF');
    const animated = (meta.pages || 1) > 1;
    if (animated && meta.pages > MAX_FRAMES) throw new ImageError('Ta animacja jest za długa');
    try {
        let pipeline = sharp(buffer, { animated, limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' });
        if (!animated) pipeline = pipeline.rotate();                 // turn it upright, then the EXIF is dropped
        const { data, info } = await pipeline
            .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 82, effort: 4 })
            .toBuffer({ resolveWithObject: true });
        return { buffer: data, width: info.width, height: info.pageHeight || info.height };
    } catch (err) {
        throw new ImageError('Nie udało się przetworzyć zdjęcia');
    }
}

function defaultDir() {
    if (process.env.CHAT_IMAGES_DIR) return path.resolve(process.env.CHAT_IMAGES_DIR);
    if (DEMO_MODE) return path.join(os.tmpdir(), 'prezenty-demo-chat-images');
    return path.join(__dirname, '..', 'data', 'chat-images');
}

// Files on disk under `dir`. Names are 32 random hex characters + ".webp".
function createDiskStorage(dir) {
    return {
        dir,
        async save(buffer) {
            await fs.promises.mkdir(dir, { recursive: true });
            const name = crypto.randomBytes(16).toString('hex') + '.webp';
            const tmp = path.join(dir, name + '.tmp');
            await fs.promises.writeFile(tmp, buffer, { mode: 0o640 });
            await fs.promises.rename(tmp, path.join(dir, name));
            return name;
        },
        // null for anything that is not a name this module made (no path tricks)
        filePath(name) {
            return typeof name === 'string' && FILE_NAME.test(name) ? path.join(dir, name) : null;
        },
        async remove(names) {
            for (const name of names || []) {
                const file = this.filePath(name);
                if (!file) continue;
                try { await fs.promises.unlink(file); } catch (err) { /* already gone */ }
            }
        }
    };
}

let shared = null;
function getImageStorage() {
    if (!shared) shared = createDiskStorage(defaultDir());
    return shared;
}

// Uploads per person per minute: a picture costs the server real work to shrink
const UPLOADS_PER_MINUTE = 12;
const uploadsPerMinute = () => Number(process.env.CHAT_UPLOADS_PER_MINUTE) || UPLOADS_PER_MINUTE;
const recentUploads = new Map();
function uploadRateAllows(userId, now = Date.now()) {
    const fresh = (recentUploads.get(userId) || []).filter(at => now - at < 60000);
    if (fresh.length >= uploadsPerMinute()) { recentUploads.set(userId, fresh); return false; }
    fresh.push(now);
    recentUploads.set(userId, fresh);
    return true;
}

module.exports = {
    processUpload, createDiskStorage, getImageStorage, uploadRateAllows, ImageError,
    MAX_UPLOAD_BYTES, MAX_SIDE, MAX_FRAMES, UPLOADS_PER_MINUTE, FILE_NAME
};
