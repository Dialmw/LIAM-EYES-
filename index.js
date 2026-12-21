// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// LIAM EYES Bot — index.js
// Only clear console for the main process; child instances log inline
if (!process.env.LIAM_INSTANCE_ID) if (!process.env.LIAM_APP) console.clear();

global._BUILD = 'r12-hub';
global._logRing = [];
for (const k of ['log', 'warn', 'error']) {
    const o = console[k].bind(console);
    console[k] = (...a) => {
        try {
            const line = a.map(x => typeof x === 'string' ? x : require('util').inspect(x, { depth: 1 })).join(' ').replace(/\x1b\[[0-9;]*m/g, '');
            global._logRing.push(new Date().toISOString().slice(11, 19) + ' ' + line.slice(0, 300));
            if (global._logRing.length > 500) global._logRing.shift();
        } catch (_) {}
        return o(...a);
    };
}

// ── Always run under the supervisor ─────────────────────────────────────────
// If the host starts "node index.js" directly, hand over to start.js so the bot can restart itself
// (.restart), recover from crashes and never stop. start.js re-launches this same file as its child.
if (!process.send && !process.env.LIAM_INSTANCE_ID && !process.env.LIAM_NO_SUPERVISOR) {
    __runSupervisor();
    return;
}

const fs       = require('fs');
const path     = require('path');
const pino     = require('pino');
const chalk    = require('chalk');
const readline = require('readline');
const FileType = require('file-type');
const { Boom } = require('@hapi/boom');
const os       = require('os');
// media engine (ffmpeg PATH fix, downloader chain, L.E.C. style) — bundled below as library/media, loaded on first use
const MEDIA    = new Proxy({}, { get: (_, k) => __bundleRequire('library/media')[k] });
// ── Resources: make sure data folders exist and the bot image is available to this bot's data dir ──
try {
    const __R = path.join(__dirname, 'Resources'); fs.mkdirSync(__R, { recursive: true });
    if (process.env.LIAM_DATA) {
        const __R2 = path.join(process.env.LIAM_DATA, 'files', 'Resources'); fs.mkdirSync(__R2, { recursive: true });
        const __i1 = path.join(__R, 'bot_image.jpg'), __i2 = path.join(__R2, 'bot_image.jpg');
        if (fs.existsSync(__i1) && !fs.existsSync(__i2)) fs.copyFileSync(__i1, __i2);
    }
} catch (_) {}


// ════════════════════════════════════════════════════════════
// Auto-bundled module registry — library/ and plugins/ folders
// have been merged directly into this file. Do not hand-edit
// the __BUNDLE section below; edit the source and re-bundle,
// or edit the wrapped function bodies directly — they are
// plain JS, just namespaced by id.
// ════════════════════════════════════════════════════════════

// ═══ Never-stop supervisor (was start.js) ═══════════════════════════════════
// Keeps the bot running forever: restarts it on crash / .restart / out-of-memory, kills it if it freezes
// (no heartbeat), sizes Node's memory to the host. Also co-hosts the optional Telegram bot.
function __runSupervisor() {
const { spawn } = require('child_process');
const path = require('path');
const fs   = require('fs');
const os   = require('os');

const ENTRY       = process.env.LIAM_ENTRY || __filename;
const MIN_DELAY   = 2000;
const MAX_DELAY   = 30000;
const LOGOUT_WAIT = 5 * 60 * 1000;
const STABLE_AFTER = 60000;
const BOOT_GRACE  = Number(process.env.HB_BOOT_MS)    || 90 * 1000;     // time allowed before the first heartbeat
const HB_TIMEOUT  = Number(process.env.HB_TIMEOUT_MS) || 4 * 60 * 1000; // silence longer than this = frozen

function memLimitMB() {
    try {
        for (const p of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
            const v = fs.readFileSync(p, 'utf8').trim(); const n = Number(v) / 1048576;
            if (v && v !== 'max' && n > 32 && n < 65536) return n;
        }
    } catch (_) {}
    return Math.min(os.totalmem() / 1048576, 4096);
}
// Node needs ~60-70 MB outside the JS heap (native buffers, sockets), so give the heap
// everything else: e.g. 256 MB container → 184 MB heap. Too small a heap = constant GC (slow) or crashes at boot.
const heapMB = () => Number(process.env.NODE_HEAP_MB) ||
    Math.max(128, Math.min(1536, Math.floor(Math.min(memLimitMB() * 0.72, memLimitMB() - 70))));

let restartDelay = MIN_DELAY;
let restarts = 0;
let shuttingDown = false;
let current = null;

function launch() {
    const startedAt = Date.now();
    let lastBeat = startedAt + BOOT_GRACE;
    console.log(`\x1b[36m[SUPERVISOR]\x1b[0m Starting index.js (restart #${restarts}, heap ${heapMB()}MB of ${Math.round(memLimitMB())}MB)`);

    const child = spawn(process.execPath, [`--max-old-space-size=${heapMB()}`, '--expose-gc', ENTRY], {
        stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
        env: process.env,
    });
    current = child;

    child.on('message', msg => { if (msg && msg.type === 'HEARTBEAT') lastBeat = Date.now(); });

    const watchdog = setInterval(() => {
        if (Date.now() - lastBeat > HB_TIMEOUT) {
            console.log(`\x1b[33m[SUPERVISOR]\x1b[0m No heartbeat for ${Math.round((Date.now() - lastBeat) / 1000)}s — bot is frozen, restarting it`);
            try { child.kill('SIGKILL'); } catch (_) {}
        }
    }, 15000);

    child.on('exit', (code, signal) => {
        clearInterval(watchdog);
        current = null;
        if (shuttingDown) return;
        const aliveFor = Date.now() - startedAt;
        console.log(`\x1b[33m[SUPERVISOR]\x1b[0m index.js exited (code=${code}, signal=${signal}) after ${Math.round(aliveFor / 1000)}s`);

        if (code === 3) {                                   // WhatsApp logged this session out
            restartDelay = LOGOUT_WAIT;
            console.log('\x1b[31m[SUPERVISOR]\x1b[0m Session was logged out — re-pair the number. Will retry in 5 min.');
        } else if (code === 0 || aliveFor > STABLE_AFTER) {   // 0 = intentional .restart → come back fast
            restartDelay = MIN_DELAY;                       // it was stable — restart fast
        } else {
            restartDelay = Math.min(restartDelay * 2, MAX_DELAY);
        }
        restarts++;
        console.log(`\x1b[36m[SUPERVISOR]\x1b[0m Restarting in ${restartDelay / 1000}s...`);
        setTimeout(launch, restartDelay);
    });

    child.on('error', err => {
        console.error('[SUPERVISOR] Failed to spawn index.js:', err.message);
    });
}

// The supervisor itself must never die from a stray error.
process.on('uncaughtException',  e => console.error('[SUPERVISOR] uncaught error (ignored):', e && e.message || e));
process.on('unhandledRejection', e => console.error('[SUPERVISOR] unhandled rejection (ignored):', e && e.message || e));

function shutdown(sig) {
    console.log(`[SUPERVISOR] ${sig} received, shutting down.`);
    shuttingDown = true;
    if (tgChild) { try { tgChild.kill('SIGTERM'); } catch (_) {} }
    if (current) { try { current.kill('SIGTERM'); } catch (_) {} setTimeout(() => process.exit(0), 4000); }
    else process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

// ── Telegram bot (co-hosted) — starts when tgBotToken / TG_BOT_TOKEN is set ──
function tgEnabled() {
    try { delete require.cache[require.resolve('./settings')]; return !!require('./settings').tgBotToken; } catch (_) { return !!(process.env.TG_BOT_TOKEN || process.env.BOT_TOKEN); }
}
let tgChild = null, tgDelay = 3000;
function launchTG() {
    if (shuttingDown) return;
    if (!tgEnabled()) { setTimeout(launchTG, 60000); return; }       // re-check: token may be added later
    if (!fs.existsSync(path.join(__dirname, 'tgbot', 'index.js'))) return;
    const t0 = Date.now();
    console.log('\x1b[36m[SUPERVISOR]\x1b[0m Starting Telegram bot');
    tgChild = spawn(process.execPath, [path.join(__dirname, 'tgbot', 'index.js')], {
        stdio: 'inherit', env: { ...process.env, LIAM_COHOST: '1' },
    });
    tgChild.on('exit', code => {
        tgChild = null; if (shuttingDown) return;
        tgDelay = (Date.now() - t0 > 60000) ? 3000 : Math.min(tgDelay * 2, 60000);
        console.log(`\x1b[33m[SUPERVISOR]\x1b[0m Telegram bot exited (code=${code}) — restart in ${tgDelay / 1000}s`);
        setTimeout(launchTG, tgDelay);
    });
    tgChild.on('error', e => console.error('[SUPERVISOR] TG spawn failed:', e.message));
}

launch();
setTimeout(launchTG, 8000);

}

const __ROOT_DIRNAME__ = process.env.LIAM_DATA ? path.join(process.env.LIAM_DATA, 'files') : __dirname;   // hub: every user's bot keeps its own data
const __bundleModules = {};
const __bundleCache = {};
function __bundleRequire(id) {
    if (__bundleCache[id]) return __bundleCache[id].exports;
    const mod = { exports: {} };
    __bundleCache[id] = mod;
    __bundleModules[id](mod, mod.exports);
    return mod.exports;
}
function __bundleReload(id) { delete __bundleCache[id]; }
const __pluginIds = ["plugins/advanced_features","plugins/ai_tools","plugins/alive","plugins/audio_tools","plugins/auto_features","plugins/bridge_run","plugins/cool_features","plugins/dominate","plugins/download_tools","plugins/ephoto_tools","plugins/extra_features","plugins/fun_boost","plugins/fun_extra","plugins/fun_games","plugins/group_tools","plugins/image_tools","plugins/keepalive","plugins/media_tools","plugins/multisession_tools","plugins/other_tools","plugins/others_extended","plugins/owner_controls","plugins/ping","plugins/play","plugins/presence_tools","plugins/reaction_tools","plugins/religion_tools","plugins/search_tools","plugins/settings_tools","plugins/song","plugins/sports_tools","plugins/status_tools","plugins/support_tools","plugins/tools_extended","plugins/tostatus_tools","plugins/translate_tools","plugins/video","plugins/video_tools"];

// ── module: library/hub (the app backend: accounts, per-user bots, /app + /hub/api) ──
__bundleModules["library/hub"] = function(module, exports) {
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES — hub  (the app backend)                                ║
// ════════════════════════════════════════════════════════════════════════════
//  Lives inside index.js. Host the bot once (Render / any host) and people use the app
//  (Android + PC, installable from the same URL):  /app
//    • open the app → "Get started" → pair a WhatsApp number → the bot runs on the server
//    • each user gets their own isolated bot process, session, settings and logs
//  API: /hub/api/*   (Bearer token)      App (PWA): /app
'use strict';
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const os     = require('os');
const { fork } = require('child_process');

const ENABLED = process.env.HUB !== '0';
const INDEX   = __filename;                                   // index.js — each user's bot is a fork of it
const ROOT    = process.env.HUB_DIR || path.join(process.env.LIAM_DATA || path.dirname(INDEX), 'hub');
const USERS_FILE = path.join(ROOT, 'users.json');

const log = (...a) => console.log('\x1b[35m[HUB]\x1b[0m', ...a);

// ── capacity (memory-aware) ───────────────────────────────────────────────
function memLimitMB() {
    try {
        for (const p of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
            const v = fs.readFileSync(p, 'utf8').trim(); const n = Number(v) / 1048576;
            if (v && v !== 'max' && n > 32 && n < 65536) return n;
        }
    } catch (_) {}
    return Math.min(os.totalmem() / 1048576, 8192);
}
const MAX_USERS = Number(process.env.HUB_MAX_USERS) || 100;
const MAX_BOTS  = Number(process.env.HUB_MAX_BOTS)  || Math.max(1, Math.floor((memLimitMB() - 130) / 150));
const HEAP_MB   = Math.max(96, Math.min(320, Math.floor(memLimitMB() * 0.45 / Math.max(1, MAX_BOTS))));

// ── users ─────────────────────────────────────────────────────────────────
let users = {};                                               // id → { id, name, th (token hash), created, run }
try { users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch (_) {}
const saveUsers = () => {
    try { fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(USERS_FILE + '.tmp', JSON.stringify(users, null, 1)); fs.renameSync(USERS_FILE + '.tmp', USERS_FILE); } catch (e) { log('could not save users:', e.message); }
};
const sha = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const userDir = id => path.join(ROOT, 'users', id);
const sessionDir = id => path.join(userDir(id), 'session');
const statusFile = id => path.join(userDir(id), 'app-status.json');
const readJSON = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const isPaired = id => { const c = readJSON(path.join(sessionDir(id), 'creds.json')); return !!(c && c.registered); };
const byToken = tok => { if (!tok) return null; const h = sha(tok); return Object.values(users).find(u => u.th === h) || null; };

// ── per-user bot processes ────────────────────────────────────────────────
const bots = new Map();
const getBot = id => { if (!bots.has(id)) bots.set(id, { id, proc: null, want: false, pairing: false, pairNumber: null, logs: [], seq: 0, lastBeat: 0, startedAt: 0, restarts: 0, timer: null, ob: '', eb: '' }); return bots.get(id); };
const strip = s => String(s).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\r/g, '');
function blog(b, line, src = 'bot') {
    const l = strip(line); if (!l.trim()) return;
    b.logs.push({ n: ++b.seq, t: Date.now(), s: src, l: l.slice(0, 400) });
    if (b.logs.length > 1500) b.logs.splice(0, b.logs.length - 1500);
}
const feed = (b, chunk, which) => {
    const k = which === 'out' ? 'ob' : 'eb';
    const parts = (b[k] + chunk.toString('utf8')).split('\n'); b[k] = parts.pop();
    for (const ln of parts) blog(b, ln, which === 'err' ? 'err' : 'bot');
};
const runningCount = () => [...bots.values()].filter(b => b.proc).length;

function startBot(id, { pair } = {}) {
    const b = getBot(id);
    if (b.proc) return;
    if (runningCount() >= MAX_BOTS) throw new Error(`The server is full right now (${MAX_BOTS} bot${MAX_BOTS === 1 ? '' : 's'} running). Please try again later.`);
    clearTimeout(b.timer);
    b.want = true; b.pairing = !!pair; if (pair) b.pairNumber = pair;
    fs.mkdirSync(sessionDir(id), { recursive: true });
    const env = {
        ...process.env, LIAM_APP: '1', LIAM_DATA: userDir(id), LIAM_SESSION_DIR: sessionDir(id), LIAM_APP_STATUS: statusFile(id),
        LIAM_NO_SERVER: '1', LIAM_HUB_USER: id, LIAM_BIN: path.join(ROOT, 'bin'), FORCE_COLOR: '0', NO_COLOR: '1',
        SESSION_ID: '', LIAM_SESSION_ID: '', PHONE_NUMBER: '', PAIR_NUMBER: pair || '', HUB: '0',
    };
    delete env.LIAM_INSTANCE_ID; delete env.PORT; delete env.SERVER_PORT;
    try { fs.unlinkSync(statusFile(id)); } catch (_) {}
    blog(b, pair ? `▶ Starting your bot to pair +${pair}…` : '▶ Starting your bot…', 'app');
    const proc = fork(INDEX, [], { env, silent: true, cwd: path.dirname(INDEX), execArgv: [`--max-old-space-size=${HEAP_MB}`, '--expose-gc'] });
    b.proc = proc; b.startedAt = Date.now(); b.lastBeat = Date.now() + 90000;
    proc.stdout.on('data', d => feed(b, d, 'out'));
    proc.stderr.on('data', d => feed(b, d, 'err'));
    proc.on('message', m => { if (m && m.type === 'HEARTBEAT') b.lastBeat = Date.now(); });
    proc.on('error', e => blog(b, 'process error: ' + e.message, 'err'));
    proc.on('exit', (code, sig) => {
        b.proc = null;
        blog(b, `■ Bot stopped (code=${code}${sig ? ', ' + sig : ''})`, 'app');
        if (Date.now() - b.startedAt > 120000) b.restarts = 0;
        if (code === 3) {                                       // WhatsApp logged this device out
            b.want = false; if (users[id]) { users[id].run = false; saveUsers(); }
            try { fs.rmSync(sessionDir(id), { recursive: true, force: true }); } catch (_) {}
            blog(b, '🔓 WhatsApp logged this device out — pair again to use the bot.', 'app');
            return;
        }
        if (b.want) {
            b.restarts++;
            const wait = Math.min(3000 * Math.pow(1.7, Math.min(b.restarts, 8)), 120000);
            blog(b, `↻ Restarting in ${Math.round(wait / 1000)}s…`, 'app');
            b.timer = setTimeout(() => { try { startBot(id, b.pairing && !isPaired(id) && b.pairNumber ? { pair: b.pairNumber } : {}); } catch (e) { blog(b, e.message, 'err'); } }, wait);
        }
    });
}

function stopBot(id) {
    const b = getBot(id);
    b.want = false; b.pairing = false; clearTimeout(b.timer);
    const p = b.proc;
    if (!p) return Promise.resolve();
    return new Promise(resolve => {
        const done = () => { b.proc = null; resolve(); };
        p.once('exit', done);
        try { p.kill('SIGTERM'); } catch (_) {}
        setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} setTimeout(done, 300); }, 4000);
    });
}

// frozen-bot watchdog + keep status fresh
setInterval(() => {
    for (const b of bots.values()) {
        if (b.proc && Date.now() - b.lastBeat > 4 * 60 * 1000) { blog(b, '⚠ Bot stopped responding — restarting it', 'app'); try { b.proc.kill('SIGKILL'); } catch (_) {} }
    }
}, 30000).unref();

// ── state / settings ──────────────────────────────────────────────────────
function stateOf(id) {
    const b = getBot(id);
    const st = readJSON(statusFile(id));
    const fresh = !!(st && Date.now() - st.ts < 9000);
    const paired = isPaired(id);
    let state;
    if (!b.proc)                         state = paired ? 'stopped' : 'unpaired';
    else if (fresh && st.connected)      state = 'online';
    else if (fresh && st.pairingCode)    state = 'pairing';
    else if (b.pairing && !paired)       state = 'pairing';
    else                                 state = 'connecting';
    const creds = readJSON(path.join(sessionDir(id), 'creds.json')) || {};
    return {
        state, paired, running: !!b.proc, status: (fresh && b.proc) ? st : null,
        number: (st && st.number) || (((creds.me || {}).id || '').split(':')[0].split('@')[0]),
        pairingCode: fresh ? st.pairingCode : null, build: (st && st.build) || global._BUILD || '',
        server: { bots: runningCount(), maxBots: MAX_BOTS, users: Object.keys(users).length, maxUsers: MAX_USERS },
    };
}
const SETTING_KEYS = ['prefix', 'botName', 'tagline', 'mode', 'lecUrl', 'lecStyle', 'lecButtonText', 'statusReactMode', 'statusAudience'];
function getSettings(id) {
    let cfg = {}; try { cfg = require('./settings'); } catch (_) {}
    const ov = readJSON(path.join(userDir(id), 'app-settings.json')) || {};
    const ft = readJSON(path.join(userDir(id), 'features.json')) || {};
    const s = {}; for (const k of SETTING_KEYS) s[k] = ov[k] !== undefined ? ov[k] : cfg[k];
    s.prefix = s.prefix || '.'; s.botName = s.botName || (cfg.settings && cfg.settings.title) || 'LIAM EYES';
    s.owner = ov.owner || ''; s.sudo = (ov.sudo || []).join(', ');
    return { settings: s, features: { ...(cfg.features || {}), ...ft } };
}
function saveSettings(id, { settings = {}, features = {} } = {}) {
    fs.mkdirSync(userDir(id), { recursive: true });
    const ovp = path.join(userDir(id), 'app-settings.json');
    const ov = readJSON(ovp) || {};
    for (const k of SETTING_KEYS) if (settings[k] !== undefined) ov[k] = String(settings[k]).slice(0, 200);
    if (settings.owner !== undefined) ov.owner = String(settings.owner).replace(/\D/g, '').slice(0, 15);
    if (settings.sudo !== undefined) ov.sudo = String(settings.sudo).split(/[,\s]+/).map(x => x.replace(/\D/g, '')).filter(x => x.length >= 7 && x.length <= 15).slice(0, 20);
    fs.writeFileSync(ovp, JSON.stringify(ov, null, 2));
    const fp = path.join(userDir(id), 'features.json');
    const cur = readJSON(fp) || {};
    const clean = {}; for (const [k, v] of Object.entries(features)) if (/^[a-z0-9_]{2,40}$/i.test(k)) clean[k] = !!v;
    fs.writeFileSync(fp, JSON.stringify({ ...cur, ...clean }, null, 2));
}

// ── rate limiting ─────────────────────────────────────────────────────────
const hits = new Map();
function limited(key, max, windowMs) {
    const now = Date.now(); const a = (hits.get(key) || []).filter(t => now - t < windowMs);
    a.push(now); hits.set(key, a);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
    return a.length > max;
}

// ── restore bots after a server restart ───────────────────────────────────
function restoreAll() {
    let slot = 0;
    for (const u of Object.values(users)) {
        if (u.run && isPaired(u.id)) {
            setTimeout(() => { try { startBot(u.id); log(`restored bot for ${u.name || u.id}`); } catch (e) { log('restore failed:', e.message); } }, 4000 * (slot++));
        }
    }
}

// ── PWA assets ────────────────────────────────────────────────────────────
let _icons = {};
async function iconPng(kind) {
    if (_icons[kind]) return _icons[kind];
    const { Jimp } = require('jimp');
    const src = path.join(path.dirname(INDEX), 'Resources', 'bot_image.jpg');
    const img = await Jimp.read(src);
    const W = img.bitmap.width, H = img.bitmap.height;
    // the poster is landscape: keep the central 80% (the LEC lettering) and fit it on a dark square
    const cx = Math.round(W * 0.10), cw = Math.round(W * 0.80);
    img.crop({ x: cx, y: 0, w: cw, h: H });
    const size = kind === 'icon-192' ? 192 : 512;
    const scale = kind === 'icon-maskable' ? 0.62 : 0.94;       // maskable icons need a safe zone
    img.scaleToFit({ w: Math.round(size * scale), h: Math.round(size * scale) });
    const canvas = new Jimp({ width: size, height: size, color: 0x030712ff });
    canvas.composite(img, Math.round((size - img.bitmap.width) / 2), Math.round((size - img.bitmap.height) / 2));
    _icons[kind] = await canvas.getBuffer('image/png');
    return _icons[kind];
}
const MANIFEST = JSON.stringify({
    name: 'LIAM EYES', short_name: 'LIAM EYES', description: 'Pair your WhatsApp and run the LIAM EYES bot.',
    start_url: '/app/', scope: '/app/', display: 'standalone', orientation: 'any',
    background_color: '#030712', theme_color: '#030712',
    icons: [
        { src: '/app/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/app/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: '/app/icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
});
const SW = `const V='liam-eyes-v1';
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(V).then(c=>c.addAll(['/app/','/app/icon-192.png'])).catch(()=>{}))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==V).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.pathname.startsWith('/hub/'))return;
 e.respondWith(fetch(e.request).then(r=>{if(r.ok&&u.pathname.startsWith('/app')){const c=r.clone();caches.open(V).then(x=>x.put(e.request,c))}return r}).catch(()=>caches.match(e.request).then(r=>r||caches.match('/app/'))))});`;
let UI_HTML = "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">\n<title>LIAM EYES</title>\n<link rel=\"manifest\" href=\"/app/manifest.webmanifest\">\n<meta name=\"theme-color\" content=\"#030712\">\n<meta name=\"apple-mobile-web-app-capable\" content=\"yes\"><meta name=\"mobile-web-app-capable\" content=\"yes\">\n<link rel=\"icon\" href=\"/app/icon-192.png\"><link rel=\"apple-touch-icon\" href=\"/app/icon-192.png\">\n<style>\n:root{--bg:#030712;--panel:#0a1224;--panel2:#0e1a33;--line:#16264a;--txt:#e9f0ff;--mut:#8b9bc2;--bl:#2f8bff;--bl2:#00b4ff;--ok:#2ee59d;--warn:#ffc857;--bad:#ff5d73}\n*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}html,body{margin:0;height:100%;background:var(--bg);color:var(--txt);font:14px/1.45 \"Segoe UI\",system-ui,-apple-system,sans-serif}\n.app{display:grid;grid-template-columns:230px 1fr;height:100vh;height:100dvh}\naside{background:linear-gradient(180deg,#071027,#030712);border-right:1px solid var(--line);padding:18px 14px;display:flex;flex-direction:column;gap:6px}\n.brand{display:flex;align-items:center;gap:10px;margin-bottom:14px}.brand img{width:46px;height:46px;border-radius:12px;object-fit:cover;box-shadow:0 0 18px #2f8bff66;background:#000}\n.brand b{font-size:16px;letter-spacing:.6px;background:linear-gradient(90deg,#e8f1ff,var(--bl2));-webkit-background-clip:text;color:transparent}.brand small{display:block;color:var(--mut);font-size:11px}\nnav button{all:unset;display:flex;gap:10px;align-items:center;padding:10px 12px;border-radius:10px;color:var(--mut);cursor:pointer;width:calc(100% - 24px)}\nnav button:hover{background:#0d1a36;color:var(--txt)}nav button.on{background:linear-gradient(90deg,#2f8bff2a,#00b4ff14);color:#fff;box-shadow:inset 0 0 0 1px #2f8bff55}\n.side-foot{margin-top:auto;font-size:11px;color:var(--mut);padding:8px}\nmain{overflow:auto;padding:22px 26px;-webkit-overflow-scrolling:touch}\nh1{margin:0 0 4px;font-size:20px}.sub{color:var(--mut);margin-bottom:18px}\n.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin-bottom:14px}\n.card h3{margin:0 0 10px;font-size:12px;text-transform:uppercase;letter-spacing:1px;color:var(--mut)}\n.hero{display:flex;gap:18px;align-items:center;flex-wrap:wrap;background:radial-gradient(900px 220px at 0% 0%,#2f8bff22,transparent),radial-gradient(700px 200px at 100% 100%,#00b4ff14,transparent),var(--panel)}\n.hero img{width:110px;height:75px;border-radius:12px;object-fit:cover;background:#000}\n.pill{display:inline-flex;align-items:center;gap:8px;padding:5px 12px;border-radius:999px;font-weight:600;font-size:13px;background:#13213f}\n.dot{width:10px;height:10px;border-radius:50%;background:var(--mut)}.online .dot{background:var(--ok);box-shadow:0 0 10px var(--ok)}.connecting .dot,.pairing .dot{background:var(--warn);animation:pulse 1s infinite}.stopped .dot,.unpaired .dot{background:var(--bad)}\n@keyframes pulse{50%{opacity:.3}}\n.big{font-size:22px;font-weight:700}.mut{color:var(--mut)}\n.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.grow{flex:1;min-width:180px}\nbutton.btn{background:#102042;color:var(--txt);border:1px solid var(--line);padding:10px 16px;border-radius:10px;cursor:pointer;font:inherit;font-weight:600}\nbutton.btn:hover{border-color:var(--bl)}button.btn.pri{background:linear-gradient(90deg,#1d6fe0,#00a8e8);border:0;color:#fff}button.btn.bad{border-color:#5a2230;color:var(--bad)}button.btn:disabled{opacity:.45;cursor:default}\n.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px}.stat{background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:12px}\n.stat b{display:block;font-size:20px}.stat span{color:var(--mut);font-size:12px}\ninput[type=text],input[type=tel],select,textarea{width:100%;background:#071023;border:1px solid var(--line);color:var(--txt);border-radius:10px;padding:11px 12px;font:inherit}\ninput:focus,select:focus,textarea:focus{outline:none;border-color:var(--bl)}label.f{display:block;margin:10px 0 4px;color:var(--mut);font-size:12px}\n.two{display:grid;grid-template-columns:1fr 1fr;gap:14px}\n.tg{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:10px 0;border-bottom:1px solid #12203f}.tg:last-child{border:0}.tg small{display:block;color:var(--mut)}\n.sw{position:relative;width:46px;height:26px;flex:none}.sw input{display:none}.sw i{position:absolute;inset:0;background:#26314f;border-radius:99px;transition:.2s;cursor:pointer}.sw i:after{content:\"\";position:absolute;left:3px;top:3px;width:20px;height:20px;border-radius:50%;background:#fff;transition:.2s}.sw input:checked+i{background:linear-gradient(90deg,#1d6fe0,#00a8e8)}.sw input:checked+i:after{left:23px}\n.code{font:700 40px/1 Consolas,monospace;letter-spacing:6px;text-align:center;padding:22px 8px;background:#071023;border:1px dashed var(--bl);border-radius:14px;color:var(--bl2);text-shadow:0 0 16px #00b4ff77;word-break:break-all}\nol.steps{padding-left:20px;color:#c2d0f2}ol.steps li{margin:5px 0}\n#logs{background:#02050d;border:1px solid var(--line);border-radius:12px;padding:10px;height:calc(100vh - 230px);height:calc(100dvh - 230px);overflow:auto;font:12px/1.5 Consolas,monospace;white-space:pre-wrap;word-break:break-word}\n#logs .l-err{color:var(--bad)}#logs .l-app{color:var(--bl2)}#logs .t{color:#4a5b85;margin-right:8px}\n.toast{position:fixed;left:50%;bottom:80px;transform:translate(-50%,10px);background:#0f2d55;border:1px solid var(--bl);padding:11px 16px;border-radius:12px;opacity:0;transition:.25s;pointer-events:none;z-index:50;max-width:90vw}.toast.show{opacity:1;transform:translate(-50%,0)}\n.hide{display:none!important}a{color:var(--bl2)}details summary{cursor:pointer;color:var(--bl2)}\n#welcome{position:fixed;inset:0;z-index:40;background:radial-gradient(900px 500px at 50% -10%,#123a7a55,transparent),var(--bg);display:flex;align-items:center;justify-content:center;padding:20px;overflow:auto}\n#welcome .box{max-width:460px;width:100%;text-align:center}#welcome img.logo{width:100%;max-width:420px;border-radius:16px;box-shadow:0 0 40px #2f8bff55;margin-bottom:18px}\n#welcome h1{font-size:26px;margin-bottom:6px}#welcome .btn{width:100%;margin-top:10px;padding:13px}\n.keybox{word-break:break-all;font:12px Consolas,monospace;background:#071023;border:1px solid var(--line);border-radius:10px;padding:10px}\n@media(max-width:780px){\n .app{grid-template-columns:1fr;grid-template-rows:1fr auto}\n aside{grid-row:2;flex-direction:row;padding:6px 6px calc(6px + env(safe-area-inset-bottom));border-right:0;border-top:1px solid var(--line);gap:2px;justify-content:space-around}\n .brand,.side-foot{display:none}nav{display:flex;width:100%;justify-content:space-around}\n nav button{flex-direction:column;gap:2px;font-size:10px;padding:6px 4px;width:auto;text-align:center}\n main{padding:16px 14px;grid-row:1}.two{grid-template-columns:1fr}.hero img{width:100%;height:auto;max-height:150px}\n #logs{height:calc(100dvh - 300px)}.code{font-size:30px;letter-spacing:4px}\n}\n</style></head><body>\n\n<div id=\"welcome\" class=\"hide\"><div class=\"box\">\n  <img class=\"logo\" src=\"/app/logo.jpg\" alt=\"LIAM EYES\">\n  <h1>LIAM EYES</h1><div class=\"mut\">Your WhatsApp bot — pair once and it runs by itself. No setup, no server to manage.</div>\n  <div id=\"w-msg\" class=\"mut\" style=\"margin-top:10px\"></div>\n  <button class=\"btn pri\" id=\"w-start\">Get started</button>\n  <details style=\"margin-top:14px\"><summary>I already have an account key</summary>\n    <label class=\"f\" style=\"text-align:left\">Paste your account key</label><input type=\"text\" id=\"w-key\" placeholder=\"Account key\">\n    <button class=\"btn\" id=\"w-login\">Sign in</button></details>\n  <div style=\"margin-top:14px\"><button class=\"btn\" id=\"w-install\" style=\"width:100%\" hidden>⬇ Install the app</button></div>\n</div></div>\n\n<div class=\"app\">\n<aside>\n  <div class=\"brand\"><img src=\"/app/logo.jpg\" alt=\"\"><div><b>LIAM EYES</b><small>by L.E.C.</small></div></div>\n  <nav>\n    <button data-p=\"dash\" class=\"on\">📊<span>&nbsp;Dashboard</span></button>\n    <button data-p=\"pair\">🔗<span>&nbsp;Pair</span></button>\n    <button data-p=\"settings\">⚙️<span>&nbsp;Settings</span></button>\n    <button data-p=\"logs\">🧾<span>&nbsp;Logs</span></button>\n    <button data-p=\"about\">ℹ️<span>&nbsp;About</span></button>\n  </nav>\n  <div class=\"side-foot\"><div id=\"sf-state\" class=\"pill stopped\"><span class=\"dot\"></span><span id=\"sf-text\">…</span></div><div style=\"margin-top:8px\" id=\"sf-build\"></div></div>\n</aside>\n<main>\n<section id=\"p-dash\">\n  <h1>Dashboard</h1><div class=\"sub\">Your bot runs on the server — you can close this app and it keeps working.</div>\n  <div class=\"card hero\">\n    <img src=\"/app/logo.jpg\" alt=\"\">\n    <div class=\"grow\"><div id=\"h-pill\" class=\"pill stopped\"><span class=\"dot\"></span><span id=\"h-text\">Loading…</span></div>\n      <div class=\"big\" id=\"h-num\" style=\"margin-top:8px\">—</div><div class=\"mut\" id=\"h-sub\"></div></div>\n    <div class=\"row\"><button class=\"btn pri\" id=\"b-start\">▶ Start</button><button class=\"btn\" id=\"b-restart\">↻ Restart</button><button class=\"btn bad\" id=\"b-stop\">■ Stop</button></div>\n  </div>\n  <div class=\"grid\" id=\"stats\"></div>\n  <div class=\"card\" style=\"margin-top:14px\"><h3>Quick switches</h3><div id=\"quick\"></div></div>\n  <div class=\"card\"><h3>Control it from WhatsApp too</h3><div class=\"mut\">Send <b>.menu</b> in any chat to see every command · <b>.diag</b> checks the bot's health · <b>.logs</b> shows recent activity. Everything you change here works instantly in WhatsApp, and the other way round.</div></div>\n</section>\n\n<section id=\"p-pair\" class=\"hide\">\n  <h1>Pair WhatsApp</h1><div class=\"sub\">Link your number once. The bot then starts by itself — even after the server restarts.</div>\n  <div class=\"card hide\" id=\"pair-done\"><h3>Linked</h3><div class=\"big\" id=\"pd-num\"></div><div class=\"mut\" style=\"margin:6px 0 12px\">The bot is linked to this WhatsApp account.</div>\n    <div class=\"row\"><button class=\"btn\" id=\"b-backup\">⬇ Backup (Session ID)</button><button class=\"btn bad\" id=\"b-unlink\">Unlink this number</button></div></div>\n  <div id=\"pair-form\">\n    <div class=\"card\"><h3>Step 1 — your number</h3>\n      <label class=\"f\">WhatsApp number with country code (digits only)</label>\n      <div class=\"row\"><input id=\"pn\" type=\"tel\" inputmode=\"numeric\" placeholder=\"254712345678\" style=\"max-width:300px\"><button class=\"btn pri\" id=\"b-getcode\">Get pairing code</button></div>\n      <div class=\"mut\" id=\"pair-msg\" style=\"margin-top:10px\"></div></div>\n    <div class=\"card hide\" id=\"code-card\"><h3>Step 2 — enter this code on your phone</h3>\n      <div class=\"code\" id=\"code\">— — — —</div>\n      <div class=\"row\" style=\"margin-top:12px\"><button class=\"btn\" id=\"b-copycode\">Copy code</button><button class=\"btn\" id=\"b-newcode\">New code</button></div>\n      <ol class=\"steps\"><li>Open <b>WhatsApp</b> on your phone</li><li><b>Settings → Linked devices → Link a device</b></li><li>Tap <b>Link with phone number instead</b></li><li>Type the code above</li></ol></div>\n    <div class=\"card\"><details><summary>I already have a Session ID (LIAM:~…)</summary>\n      <label class=\"f\">Paste Session ID</label><textarea id=\"sid\" rows=\"3\" placeholder=\"LIAM:~...\"></textarea><div style=\"margin-top:10px\"><button class=\"btn\" id=\"b-sid\">Use this session</button></div></details></div>\n  </div>\n</section>\n\n<section id=\"p-settings\" class=\"hide\">\n  <h1>Settings</h1><div class=\"sub\">Changes apply instantly — no restart.</div>\n  <div class=\"card\"><h3>Bot</h3><div class=\"two\">\n    <div><label class=\"f\">Bot name</label><input type=\"text\" id=\"s-botName\"></div>\n    <div><label class=\"f\">Command prefix</label><input type=\"text\" id=\"s-prefix\" maxlength=\"2\"></div>\n    <div><label class=\"f\">Who can use the bot</label><select id=\"s-mode\"><option value=\"public\">Everyone (public)</option><option value=\"private\">Only me (private)</option></select></div>\n    <div><label class=\"f\">Tagline</label><input type=\"text\" id=\"s-tagline\"></div>\n    <div><label class=\"f\">My number for alerts (optional)</label><input type=\"tel\" id=\"s-owner\" placeholder=\"default: the paired number\"></div>\n    <div><label class=\"f\">Extra admins (numbers, comma separated)</label><input type=\"text\" id=\"s-sudo\" placeholder=\"2547…, 2547…\"></div></div></div>\n  <div class=\"card\"><h3>L.E.C. card under replies</h3><div class=\"two\">\n    <div><label class=\"f\">\"VISIT\" link (your website)</label><input type=\"text\" id=\"s-lecUrl\" placeholder=\"https://…\"></div>\n    <div><label class=\"f\">Button text</label><input type=\"text\" id=\"s-lecButtonText\"></div>\n    <div><label class=\"f\">Style</label><select id=\"s-lecStyle\"><option value=\"card\">Small tappable card (always shows)</option><option value=\"button\">Real WhatsApp button (some phones only)</option></select></div></div></div>\n  <div class=\"card\"><h3>Status</h3><div class=\"two\">\n    <div><label class=\"f\">Status reactions</label><select id=\"s-statusReactMode\"><option value=\"react\">Emoji reaction</option><option value=\"reply\">Emoji reply (always visible)</option><option value=\"both\">Both</option></select></div>\n    <div><label class=\"f\">.tostatus is seen by</label><select id=\"s-statusAudience\"><option value=\"everyone\">Contacts + everyone in my groups</option><option value=\"contacts\">Contacts only</option></select></div></div></div>\n  <div id=\"feat-groups\"></div>\n  <div class=\"row\"><button class=\"btn pri\" id=\"b-save\">Save settings</button><span class=\"mut\" id=\"save-msg\"></span></div>\n</section>\n\n<section id=\"p-logs\" class=\"hide\">\n  <h1>Live logs</h1><div class=\"sub\">Everything your bot is doing, in real time.</div>\n  <div class=\"row\" style=\"margin-bottom:10px\"><input type=\"text\" id=\"lf\" placeholder=\"Filter (STATUS, VV, MEDIA…)\" style=\"max-width:260px\"><button class=\"btn\" id=\"b-pause\">⏸ Pause</button><button class=\"btn\" id=\"b-lcopy\">Copy</button><button class=\"btn\" id=\"b-lclear\">Clear</button></div>\n  <div id=\"logs\"></div>\n</section>\n\n<section id=\"p-about\" class=\"hide\">\n  <h1>About & account</h1><div class=\"sub\">LIAM EYES — made by Liam Eyes Creations (L.E.C.)</div>\n  <div class=\"card\"><h3>Install this app</h3><div class=\"mut\" id=\"install-tip\">Android: Chrome menu → <b>Install app</b> · PC: the install icon in the address bar (Chrome / Edge) · iPhone: Share → <b>Add to Home Screen</b>.</div>\n    <div style=\"margin-top:10px\"><button class=\"btn pri\" id=\"b-install\" hidden>⬇ Install LIAM EYES</button></div></div>\n  <div class=\"card\"><h3>Your account key</h3><div class=\"mut\" style=\"margin-bottom:8px\">This key is your login on this server. Keep it safe — it lets you sign in from another phone or PC.</div>\n    <div class=\"keybox\" id=\"keybox\">••••••••</div>\n    <div class=\"row\" style=\"margin-top:10px\"><button class=\"btn\" id=\"b-showkey\">Show / hide</button><button class=\"btn\" id=\"b-copykey\">Copy key</button><button class=\"btn\" id=\"b-signout\">Sign out</button><button class=\"btn bad\" id=\"b-delacc\">Delete my account & data</button></div></div>\n  <div class=\"card\"><h3>Server</h3><div class=\"mut\" id=\"about-info\"></div>\n    <div class=\"row\" style=\"margin-top:10px\"><button class=\"btn\" id=\"b-chan\">📡 Join channel</button></div></div>\n</section>\n</main></div>\n<div class=\"toast\" id=\"toast\"></div>\n\n<script>\nconst $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];\nlet S=null, curPage='dash', logPaused=false, featState={}, token=localStorage.getItem('liam_hub_token')||'', keyShown=false, pairWaiting=false;\nfunction toast(t){const e=$('#toast');e.textContent=t;e.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('show'),2600)}\nasync function http(method,path,body){\n  try{const r=await fetch(path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});\n    const j=await r.json().catch(()=>({ok:false,error:'Bad reply from server'}));\n    if(r.status===401&&token){signOut('Your account was not found on this server (it may have been reset). Create a new one.')}\n    return j}catch(e){return{ok:false,error:'Cannot reach the server — check your internet.'}}}\nconst copyText=async t=>{try{await navigator.clipboard.writeText(t)}catch(_){const a=document.createElement('textarea');a.value=t;document.body.appendChild(a);a.select();document.execCommand('copy');a.remove()}};\n\n/* ---------- welcome / account ---------- */\nfunction showWelcome(msg){$('#welcome').classList.remove('hide');$('#w-msg').textContent=msg||''}\nfunction signOut(msg){token='';localStorage.removeItem('liam_hub_token');S=null;showWelcome(msg||'');stopPolling()}\n$('#w-start').onclick=async()=>{$('#w-start').disabled=true;const r=await http('POST','/hub/api/register',{});$('#w-start').disabled=false;\n  if(!r.ok){$('#w-msg').textContent='⚠️ '+(r.error||'Could not create an account');return}\n  token=r.token;localStorage.setItem('liam_hub_token',token);$('#welcome').classList.add('hide');boot(true)};\n$('#w-login').onclick=async()=>{const k=$('#w-key').value.trim();if(!k)return;token=k;const r=await http('GET','/hub/api/state');\n  if(r&&r.ok){localStorage.setItem('liam_hub_token',token);$('#welcome').classList.add('hide');boot(false)}else{token='';$('#w-msg').textContent='⚠️ That key was not recognised.'}};\nlet deferred=null;window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e;$('#w-install').hidden=false;$('#b-install').hidden=false});\nfor(const id of ['#w-install','#b-install'])$(id).onclick=async()=>{if(!deferred)return;deferred.prompt();await deferred.userChoice;deferred=null;$('#w-install').hidden=true;$('#b-install').hidden=true};\nif('serviceWorker' in navigator)navigator.serviceWorker.register('/app/sw.js',{scope:'/app/'}).catch(()=>{});\n\n/* ---------- navigation ---------- */\nfunction show(p){curPage=p;$$('main section').forEach(s=>s.classList.toggle('hide',s.id!=='p-'+p));$$('nav button').forEach(b=>b.classList.toggle('on',b.dataset.p===p));if(p==='settings')loadSettings();if(p==='logs')renderLogs();if(p==='about')renderAbout()}\n$$('nav button').forEach(b=>b.onclick=()=>show(b.dataset.p));\n\nconst LABEL={online:'Online',connecting:'Connecting…',pairing:'Waiting for pairing',stopped:'Stopped',unpaired:'Not paired yet'};\nconst FEATS={\n 'Status':[['autoviewstatus','Auto-view statuses','Marks your contacts\\' statuses as seen'],['autoreactstatus','Auto-react to statuses','Reacts with a random emoji'],['autosavestatus','Save statuses to my chat','Sends every viewed status to you'],['antideletestatus','Catch deleted statuses','Alerts you when someone deletes a status']],\n 'Protection':[['antidelete','Anti-delete messages','Shows messages people delete'],['antiedit','Anti-edit','Shows the original of edited messages'],['antiviewonce','View-once catcher','Sends view-once photos/videos to you'],['antilink','Anti-link (groups)',''],['antibadword','Anti bad-words (groups)',''],['antiflood','Anti-flood',''],['anticall','Reject calls',''],['antibug','Anti-bug',''],['autoblock','Auto-block','']],\n 'Presence':[['alwaysonline','Always online',''],['autoread','Auto-read messages',''],['autotyping','Show \"typing…\"',''],['autorecording','Show \"recording…\"',''],['autobio','Auto bio','']],\n 'Chat':[['chatbot','AI chatbot',''],['autoreact','Auto-react to messages',''],['welcome','Welcome messages',''],['grouponly','Groups only',''],['privateonly','Private chats only',''],['lecbutton','L.E.C. card under replies','The verified-WhatsApp look + VISIT L.E.C card']]\n};\nconst QUICK=['autoviewstatus','autoreactstatus','antidelete','antiviewonce','alwaysonline','lecbutton'];\nconst NAME={};Object.values(FEATS).flat().forEach(f=>NAME[f[0]]=f);\nconst fmtUp=s=>{s=+s||0;const d=~~(s/86400),h=~~(s%86400/3600),m=~~(s%3600/60);return (d?d+'d ':'')+(h?h+'h ':'')+m+'m'};\n\nfunction render(st){S=st;const label=LABEL[st.state]||st.state;\n for(const id of ['#sf-state','#h-pill'])$(id).className='pill '+st.state;\n $('#sf-text').textContent=label;$('#h-text').textContent=label;$('#sf-build').textContent=st.build?'build '+st.build:'';\n const s=st.status||{};\n $('#h-num').textContent=st.number?('+'+st.number+(s.name?'  ·  '+s.name:'')):(st.paired?'Linked':'No WhatsApp linked yet');\n $('#h-sub').textContent=st.state==='online'?'Running — replying to commands.':st.state==='unpaired'?'Go to “Pair” to link your number.':st.state==='stopped'?'The bot is stopped.':st.state==='pairing'?'Enter the pairing code on your phone.':'Connecting to WhatsApp…';\n $('#b-stop').disabled=!st.running;$('#b-restart').disabled=!st.paired;$('#b-start').disabled=st.running||!st.paired;$('#b-start').style.display=st.running?'none':'';\n const stats=[['Uptime',fmtUp(s.uptime)],['Commands',s.commands??0],['Messages seen',s.messages??0],['Reconnects',s.reconnects??0],['Memory',(s.rssMB??0)+' MB']];\n $('#stats').innerHTML=stats.map(a=>`<div class=\"stat\"><b>${a[1]}</b><span>${a[0]}</span></div>`).join('');\n $('#pair-done').classList.toggle('hide',!st.paired);$('#pair-form').classList.toggle('hide',!!st.paired);$('#pd-num').textContent=st.number?'+'+st.number:'Linked';\n if(!st.paired){const code=st.pairingCode;$('#code-card').classList.toggle('hide',!code);if(code)$('#code').textContent=code;\n   if(st.state==='pairing'&&!code)$('#pair-msg').textContent='Connecting to WhatsApp… your code appears here in a few seconds.'}\n if(st.paired&&pairWaiting){pairWaiting=false;toast('✅ Linked! Your bot is starting.');setTimeout(()=>show('dash'),1500)}\n renderAbout()}\n$('#b-start').onclick=async()=>{const r=await http('POST','/hub/api/bot',{action:'start'});if(!r.ok)toast(r.error);poll()};\n$('#b-stop').onclick=async()=>{await http('POST','/hub/api/bot',{action:'stop'});poll()};\n$('#b-restart').onclick=async()=>{toast('Restarting…');const r=await http('POST','/hub/api/bot',{action:'restart'});if(!r.ok)toast(r.error);poll()};\n$('#b-getcode').onclick=async()=>{$('#pair-msg').textContent='';const r=await http('POST','/hub/api/pair',{number:$('#pn').value});if(!r.ok){$('#pair-msg').textContent='⚠️ '+r.error;return}pairWaiting=true;$('#pair-msg').textContent='Starting… connecting to WhatsApp (about 10–30 s).';setTimeout(()=>{if(S&&!S.pairingCode&&!S.paired)$('#pair-msg').textContent='Still no code — check the “Logs” tab.'},60000);poll()};\n$('#b-newcode').onclick=()=>$('#b-getcode').click();\n$('#b-copycode').onclick=async()=>{await copyText($('#code').textContent);toast('Code copied')};\n$('#b-sid').onclick=async()=>{const r=await http('POST','/hub/api/session',{sid:$('#sid').value});if(!r.ok)toast(r.error);else{toast('Session loaded — starting your bot');show('dash')}poll()};\n$('#b-unlink').onclick=async()=>{if(!confirm('Unlink this WhatsApp number? The bot stops. You can pair again any time.'))return;await http('POST','/hub/api/unlink');toast('Unlinked');poll()};\n$('#b-backup').onclick=async()=>{const r=await http('POST','/hub/api/export');if(!r.ok)return toast(r.error);await copyText(r.sid);toast('Session ID copied — keep it private')};\n\nasync function loadSettings(){const r=await http('GET','/hub/api/settings');if(!r.ok)return;featState={...r.features};\n for(const k of ['botName','prefix','mode','tagline','owner','sudo','lecUrl','lecButtonText','lecStyle','statusReactMode','statusAudience']){const e=$('#s-'+k);if(e)e.value=r.settings[k]??''}\n if(r.features.lecbutton===undefined)featState.lecbutton=true;\n $('#feat-groups').innerHTML=Object.entries(FEATS).map(([g,l])=>`<div class=\"card\"><h3>${g}</h3>${l.map(f=>tg(f,featState[f[0]])).join('')}</div>`).join('');\n $('#quick').innerHTML=QUICK.map(k=>tg(NAME[k],featState[k])).join('');\n $$('input[data-f]').forEach(i=>i.onchange=()=>onFeat(i))}\nfunction tg(f,on){return `<div class=\"tg\"><div>${f[1]}<small>${f[2]||''}</small></div><label class=\"sw\"><input type=\"checkbox\" data-f=\"${f[0]}\" ${on?'checked':''}><i></i></label></div>`}\nasync function onFeat(i){featState[i.dataset.f]=i.checked;$$(`input[data-f=\"${i.dataset.f}\"]`).forEach(x=>x.checked=i.checked);const r=await http('POST','/hub/api/settings',{features:{[i.dataset.f]:i.checked}});toast(r.ok?(i.checked?'✅ ON — '+NAME[i.dataset.f][1]:'Turned off — '+NAME[i.dataset.f][1]):'⚠️ '+r.error)}\n$('#b-save').onclick=async()=>{const s={};for(const k of ['botName','prefix','mode','tagline','owner','sudo','lecUrl','lecButtonText','lecStyle','statusReactMode','statusAudience'])s[k]=$('#s-'+k).value;\n const r=await http('POST','/hub/api/settings',{settings:s,features:featState});$('#save-msg').textContent=r.ok?'✅ Saved and applied':'⚠️ '+r.error;toast(r.ok?'Settings saved':r.error)};\n\n/* ---------- logs ---------- */\nconst logsEl=$('#logs');let allLogs=[],lastSeq=0;\nconst esc=s=>s.replace(/[<&]/g,m=>m==='<'?'&lt;':'&amp;');\nconst lineHtml=e=>{const t=new Date(e.t).toLocaleTimeString([], {hour12:false});const c=e.s==='err'?'l-err':e.s==='app'?'l-app':'';return `<div class=\"${c}\"><span class=\"t\">${t}</span>${esc(e.l)}</div>`};\nfunction renderLogs(){const f=$('#lf').value.toLowerCase();logsEl.innerHTML=allLogs.filter(e=>!f||e.l.toLowerCase().includes(f)).slice(-600).map(lineHtml).join('');logsEl.scrollTop=logsEl.scrollHeight}\n$('#lf').oninput=renderLogs;\nasync function pollLogs(){const r=await http('GET','/hub/api/logs?since='+lastSeq);if(!r.ok)return;lastSeq=r.last;\n if(r.logs.length){allLogs.push(...r.logs);if(allLogs.length>2000)allLogs.splice(0,allLogs.length-2000);\n  if(curPage==='logs'&&!logPaused){const f=$('#lf').value.toLowerCase();const near=logsEl.scrollHeight-logsEl.scrollTop-logsEl.clientHeight<90;\n   for(const e of r.logs)if(!f||e.l.toLowerCase().includes(f))logsEl.insertAdjacentHTML('beforeend',lineHtml(e));if(near)logsEl.scrollTop=logsEl.scrollHeight}}}\n$('#b-pause').onclick=e=>{logPaused=!logPaused;e.target.textContent=logPaused?'▶ Resume':'⏸ Pause';if(!logPaused)renderLogs()};\n$('#b-lcopy').onclick=async()=>{await copyText(allLogs.slice(-400).map(e=>new Date(e.t).toLocaleTimeString()+' '+e.l).join('\\n'));toast('Copied')};\n$('#b-lclear').onclick=()=>{allLogs=[];renderLogs()};\n\n/* ---------- about / account ---------- */\nfunction renderAbout(){if(!S)return;const v=S.server||{};$('#about-info').textContent=`Bots running on this server: ${v.bots}/${v.maxBots} · accounts: ${v.users}`+(S.build?` · bot build ${S.build}`:'');\n $('#keybox').textContent=keyShown?token:'•'.repeat(24)}\n$('#b-showkey').onclick=()=>{keyShown=!keyShown;renderAbout()};\n$('#b-copykey').onclick=async()=>{await copyText(token);toast('Account key copied')};\n$('#b-signout').onclick=()=>signOut('Signed out. Use your account key to sign back in.');\n$('#b-delacc').onclick=async()=>{if(!confirm('Delete your account, your bot and ALL its data from this server? This cannot be undone.'))return;const r=await http('POST','/hub/api/delete');if(r.ok){signOut('Account deleted.')}else toast(r.error)};\n$('#b-chan').onclick=()=>window.open('https://whatsapp.com/channel/0029VbBeZTc1t90aZjks9v2S','_blank');\n\n/* ---------- polling ---------- */\nlet tmr=null,tmr2=null;\nasync function poll(){const r=await http('GET','/hub/api/state');if(r&&r.ok)render(r)}\nfunction stopPolling(){clearInterval(tmr);clearInterval(tmr2)}\nfunction boot(first){stopPolling();allLogs=[];lastSeq=0;poll().then(()=>{if(first||(S&&!S.paired))show('pair')});tmr=setInterval(poll,2000);tmr2=setInterval(pollLogs,1500);pollLogs();loadSettings()}\nif(token)boot(false);else showWelcome('');\n</script></body></html>\n";

// ── HTTP ──────────────────────────────────────────────────────────────────
const readBody = req => new Promise((resolve, reject) => {
    let d = ''; req.on('data', c => { d += c; if (d.length > 2e5) { req.destroy(); reject(new Error('too large')); } });
    req.on('end', () => resolve(d)); req.on('error', reject);
});
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Max-Age': '600' };
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS }); res.end(JSON.stringify(obj)); };
const clientIp = req => String((req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '');

async function handle(req, res, u) {
    if (!ENABLED) return false;
    const p = u.pathname;

    // ── the app (PWA) ──
    if (p === '/app' || p === '/app/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(UI_HTML); return true; }
    if (p === '/app/manifest.webmanifest') { res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache' }); res.end(MANIFEST); return true; }
    if (p === '/app/sw.js') { res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/app/' }); res.end(SW); return true; }
    if (/^\/app\/icon-(192|512|maskable)\.png$/.test(p)) {
        try { const b = await iconPng(p.slice(5, -4)); res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }); res.end(b); }
        catch (e) { res.writeHead(404); res.end(); }
        return true;
    }
    if (p === '/app/logo.jpg') {
        try { const b = fs.readFileSync(path.join(path.dirname(INDEX), 'Resources', 'bot_image.jpg')); res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' }); res.end(b); }
        catch (_) { res.writeHead(404); res.end(); }
        return true;
    }
    if (!p.startsWith('/hub/api/')) return false;

    // ── API ──
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return true; }
    const route = p.slice('/hub/api/'.length);
    try {
        if (route === 'health') { send(res, 200, { ok: true, hub: true, bots: runningCount(), maxBots: MAX_BOTS, users: Object.keys(users).length, build: global._BUILD || '' }); return true; }

        if (route === 'register' && req.method === 'POST') {
            if (limited('reg:' + clientIp(req), 5, 3600000)) return send(res, 429, { ok: false, error: 'Too many sign-ups from this network. Try again later.' }), true;
            if (Object.keys(users).length >= MAX_USERS) return send(res, 503, { ok: false, error: 'This server is not accepting new accounts right now.' }), true;
            let body = {}; try { body = JSON.parse(await readBody(req) || '{}'); } catch (_) {}
            const id = 'u' + crypto.randomBytes(5).toString('hex');
            const token = crypto.randomBytes(24).toString('hex');
            users[id] = { id, name: String(body.name || '').replace(/[^\w .-]/g, '').slice(0, 30), th: sha(token), created: Date.now(), run: false };
            saveUsers();
            fs.mkdirSync(userDir(id), { recursive: true });
            fs.writeFileSync(path.join(userDir(id), 'app-settings.json'), JSON.stringify({ sudo: [] }));      // no hidden admins on a user's own bot
            log(`new account ${id}`);
            send(res, 200, { ok: true, token, id }); return true;
        }

        const h = req.headers.authorization || '';
        const user = byToken(h.startsWith('Bearer ') ? h.slice(7).trim() : '');
        if (!user) { send(res, 401, { ok: false, error: 'unauthorized' }); return true; }
        const id = user.id;
        let body = {}; if (req.method === 'POST') { try { body = JSON.parse(await readBody(req) || '{}'); } catch (_) {} }

        switch (route) {
            case 'state': send(res, 200, { ok: true, ...stateOf(id), name: user.name }); return true;
            case 'logs': {
                const since = Number(u.searchParams.get('since') || 0); const b = getBot(id);
                send(res, 200, { ok: true, logs: b.logs.filter(e => e.n > since).slice(-400), last: b.seq }); return true;
            }
            case 'bot': {
                const act = body.action;
                if (act === 'stop') { await stopBot(id); user.run = false; saveUsers(); return send(res, 200, { ok: true }), true; }
                if (!isPaired(id)) return send(res, 200, { ok: false, error: 'Pair your WhatsApp first.' }), true;
                if (act === 'restart') await stopBot(id);
                else if (act !== 'start') return send(res, 400, { ok: false, error: 'bad action' }), true;
                startBot(id); user.run = true; saveUsers(); send(res, 200, { ok: true }); return true;
            }
            case 'pair': {
                if (limited('pair:' + id, 12, 3600000)) return send(res, 429, { ok: false, error: 'Too many pairing attempts. Wait a bit.' }), true;
                const n = String(body.number || '').replace(/\D/g, '');
                if (n.length < 8 || n.length > 15) return send(res, 200, { ok: false, error: 'Enter your number with country code, digits only (e.g. 254712345678).' }), true;
                if (isPaired(id)) return send(res, 200, { ok: false, error: 'Already linked. Unlink first to pair another number.' }), true;
                await stopBot(id);
                try { fs.rmSync(sessionDir(id), { recursive: true, force: true }); } catch (_) {}
                startBot(id, { pair: n }); user.run = true; saveUsers();
                send(res, 200, { ok: true }); return true;
            }
            case 'session': {
                const sid = String(body.sid || '').trim();
                if (!sid.startsWith('LIAM:~')) return send(res, 200, { ok: false, error: 'A Session ID starts with LIAM:~' }), true;
                await stopBot(id);
                try { fs.rmSync(sessionDir(id), { recursive: true, force: true }); fs.mkdirSync(sessionDir(id), { recursive: true }); fs.writeFileSync(path.join(sessionDir(id), 'creds.json'), Buffer.from(sid.replace(/^LIAM:~/, ''), 'base64')); }
                catch (e) { return send(res, 200, { ok: false, error: e.message }), true; }
                if (!isPaired(id)) return send(res, 200, { ok: false, error: 'That Session ID is not a valid linked session.' }), true;
                startBot(id); user.run = true; saveUsers(); send(res, 200, { ok: true }); return true;
            }
            case 'export': {
                const c = path.join(sessionDir(id), 'creds.json');
                if (!isPaired(id)) return send(res, 200, { ok: false, error: 'Nothing to back up yet — pair first.' }), true;
                send(res, 200, { ok: true, sid: 'LIAM:~' + fs.readFileSync(c).toString('base64') }); return true;
            }
            case 'unlink': {
                await stopBot(id); user.run = false; saveUsers();
                try { fs.rmSync(sessionDir(id), { recursive: true, force: true }); fs.unlinkSync(statusFile(id)); } catch (_) {}
                blog(getBot(id), '🔓 Session removed — pair again to use the bot.', 'app');
                send(res, 200, { ok: true }); return true;
            }
            case 'settings':
                if (req.method === 'GET') { send(res, 200, { ok: true, ...getSettings(id) }); return true; }
                saveSettings(id, body); send(res, 200, { ok: true }); return true;
            case 'delete': {
                await stopBot(id);
                try { fs.rmSync(userDir(id), { recursive: true, force: true }); } catch (_) {}
                delete users[id]; bots.delete(id); saveUsers();
                send(res, 200, { ok: true }); return true;
            }
            default: send(res, 404, { ok: false, error: 'unknown route' }); return true;
        }
    } catch (e) {
        send(res, 500, { ok: false, error: String((e && e.message) || e).slice(0, 200) });
        return true;
    }
}

if (ENABLED) {
    fs.mkdirSync(ROOT, { recursive: true });
    log(`ready — max ${MAX_BOTS} bot${MAX_BOTS === 1 ? '' : 's'} at once, ${HEAP_MB} MB each · data: ${ROOT}`);
    setTimeout(restoreAll, 6000);
}
module.exports = { handle, enabled: ENABLED, stats: () => ({ bots: runningCount(), maxBots: MAX_BOTS, users: Object.keys(users).length }) };

};


// ── module: library/media (was media.js) ───────────────────────────────────
__bundleModules["library/media"] = function(module, exports) {
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES — media.js  (download engine + channel branding)        ║
// ════════════════════════════════════════════════════════════════════════════
//  1. Puts the bundled ffmpeg on PATH (audio/sticker/video tools need it).
//  2. Manages a yt-dlp binary (auto-download + daily self-update).
//  3. socialDownload(): TikTok / Instagram / Facebook / X / YouTube / more,
//     tried in order: tikwm → yt-dlp → cobalt (if you host one) → free APIs.
//  4. Everything is downloaded to a Buffer / local file by the BOT, then sent,
//     so WhatsApp never has to fetch a blocked or expired URL itself.
//  5. Channel branding: every reply can show "Forwarded from <channel>" and a
//     tappable "Join channel" card that opens your WhatsApp channel.
// ════════════════════════════════════════════════════════════════════════════
'use strict';

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const crypto = require('crypto');
const axios  = require('axios');
const { spawn } = require('child_process');

let FileType = null;
try { FileType = require('file-type'); } catch (_) {}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MB = 1024 * 1024;
const log = (...a) => console.log('\x1b[36m[MEDIA]\x1b[0m', ...a);

// ── 1. ffmpeg on PATH ──────────────────────────────────────────────────────
let FFMPEG = 'ffmpeg';
(function setupFfmpegPath() {
    try {
        const p = require('@ffmpeg-installer/ffmpeg').path;
        if (p && fs.existsSync(p)) {
            FFMPEG = p;
            const dir = path.dirname(p);
            const parts = (process.env.PATH || '').split(path.delimiter);
            if (!parts.includes(dir)) process.env.PATH = dir + path.delimiter + (process.env.PATH || '');
        }
    } catch (_) { /* system ffmpeg (if any) will be used */ }
})();

// ── temp dir (auto-cleaned) ────────────────────────────────────────────────
const TMP_DIR = path.join(os.tmpdir(), 'liam-eyes-media');
try { fs.mkdirSync(TMP_DIR, { recursive: true }); } catch (_) {}
const rid = () => crypto.randomBytes(6).toString('hex');
const scheduleDelete = (p, ms = 15 * 60 * 1000) => {
    const t = setTimeout(() => fs.unlink(p, () => {}), ms);
    if (t.unref) t.unref();
};
// sweep leftovers from previous runs
try {
    for (const f of fs.readdirSync(TMP_DIR)) {
        const fp = path.join(TMP_DIR, f);
        if (Date.now() - fs.statSync(fp).mtimeMs > 30 * 60 * 1000) fs.unlinkSync(fp);
    }
} catch (_) {}

// ── 2. yt-dlp manager ──────────────────────────────────────────────────────
const BIN_DIR = (() => {
    const d = process.env.LIAM_BIN || path.join(process.env.LIAM_DATA || __dirname, 'bin');
    try { fs.mkdirSync(d, { recursive: true }); fs.accessSync(d, fs.constants.W_OK); return d; }
    catch (_) { return TMP_DIR; }
})();
const YTDLP_PATH = path.join(BIN_DIR, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
let ytdlpBin = null;        // resolved executable (or null if unavailable)
let ytdlpReady = null;      // promise

const ytdlpAsset = () => {
    if (process.platform === 'win32') return 'yt-dlp.exe';
    if (process.platform !== 'linux') return null;
    return process.arch === 'arm64' ? 'yt-dlp_linux_aarch64' : 'yt-dlp_linux';
};

function exec(bin, args, { timeout = 120000, input } = {}) {
    return new Promise((resolve, reject) => {
        let out = '', err = '';
        let p;
        try { p = spawn(bin, args, { env: process.env }); } catch (e) { return reject(e); }
        const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} reject(new Error('timeout')); }, timeout);
        p.stdout.on('data', d => { out += d; if (out.length > 2e6) out = out.slice(-1e6); });
        p.stderr.on('data', d => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
        p.on('error', e => { clearTimeout(t); reject(e); });
        p.on('close', code => {
            clearTimeout(t);
            if (code === 0) return resolve({ out, err });
            const line = (err.trim().split('\n').filter(l => /ERROR/i.test(l)).pop() || err.trim().split('\n').pop() || `exit ${code}`);
            reject(new Error(line.replace(/^ERROR:\s*/i, '').slice(0, 300)));
        });
        if (input) p.stdin.end(input);
    });
}

async function ensureYtdlp() {
    if (ytdlpBin) return ytdlpBin;
    if (ytdlpReady) return ytdlpReady;
    ytdlpReady = (async () => {
        // 1) already downloaded?
        if (fs.existsSync(YTDLP_PATH)) {
            try { await exec(YTDLP_PATH, ['--version'], { timeout: 15000 }); ytdlpBin = YTDLP_PATH; }
            catch (_) { try { fs.unlinkSync(YTDLP_PATH); } catch (__) {} }
        }
        // 2) system yt-dlp?
        if (!ytdlpBin) {
            try { await exec('yt-dlp', ['--version'], { timeout: 15000 }); ytdlpBin = 'yt-dlp'; } catch (_) {}
        }
        // 3) download the standalone binary from GitHub releases
        if (!ytdlpBin) {
            const asset = ytdlpAsset();
            if (asset) {
                try {
                    log('Downloading yt-dlp …');
                    const r = await axios.get(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`,
                        { responseType: 'arraybuffer', timeout: 120000, maxRedirects: 8, headers: { 'User-Agent': UA } });
                    fs.writeFileSync(YTDLP_PATH, Buffer.from(r.data));
                    fs.chmodSync(YTDLP_PATH, 0o755);
                    await exec(YTDLP_PATH, ['--version'], { timeout: 20000 });
                    ytdlpBin = YTDLP_PATH;
                    log('yt-dlp ready');
                } catch (e) {
                    log('yt-dlp install failed:', e.message);
                    try { fs.unlinkSync(YTDLP_PATH); } catch (_) {}
                }
            }
        }
        if (!ytdlpBin) ytdlpReady = null; // allow retry later
        return ytdlpBin;
    })();
    return ytdlpReady;
}

// Extra yt-dlp flags from the environment:
//   YTDLP_COOKIES = path to a cookies.txt (Netscape format) — fixes YouTube/Instagram login walls
//   YTDLP_PROXY   = http(s)/socks5 proxy URL — fixes datacenter-IP blocks
//   YTDLP_ARGS    = any additional raw flags
function envArgs() {
    const a = [];
    const cookies = process.env.YTDLP_COOKIES || process.env.COOKIES_FILE;
    if (cookies && fs.existsSync(cookies)) a.push('--cookies', cookies);
    if (process.env.YTDLP_PROXY) a.push('--proxy', process.env.YTDLP_PROXY);
    if (process.env.YTDLP_ARGS) a.push(...process.env.YTDLP_ARGS.split(/\s+/).filter(Boolean));
    return a;
}

/**
 * Download with yt-dlp → local file.
 * @returns {{path:string, title:string, ext:string}}
 */
// How much RAM is left in the container (cgroup v2 / v1), minus reclaimable file cache
function memAvailMB() {
    try {
        const rd = p => fs.readFileSync(p, 'utf8').trim();
        let limit = 0, used = 0, cache = 0;
        if (fs.existsSync('/sys/fs/cgroup/memory.max')) {
            const l = rd('/sys/fs/cgroup/memory.max');
            if (l !== 'max') {
                limit = +l; used = +rd('/sys/fs/cgroup/memory.current');
                const st = rd('/sys/fs/cgroup/memory.stat').match(/^inactive_file (\d+)/m); if (st) cache = +st[1];
            }
        } else if (fs.existsSync('/sys/fs/cgroup/memory/memory.limit_in_bytes')) {
            limit = +rd('/sys/fs/cgroup/memory/memory.limit_in_bytes'); used = +rd('/sys/fs/cgroup/memory/memory.usage_in_bytes');
            const st = rd('/sys/fs/cgroup/memory/memory.stat').match(/^total_inactive_file (\d+)/m); if (st) cache = +st[1];
        }
        if (limit && limit < 1e12 && used) return (limit - used + cache) / MB;
    } catch (_) {}
    return os.freemem() / MB;
}
const NEED_MB = Number(process.env.YTDLP_MIN_FREE_MB) || 70;

// one yt-dlp at a time — two at once on a small host gets the bot OOM-killed
let _ytQueue = Promise.resolve();
function ytdlpDownload(url, opts) {
    const run = () => _ytdlpDownload(url, opts);
    const p = _ytQueue.then(run, run);
    _ytQueue = p.catch(() => {});
    return p;
}

async function _ytdlpDownload(url, { audio = false, maxHeight = 480, maxMB = 95, extra = [] } = {}) {
    if (memAvailMB() < NEED_MB) {                       // free memory first, then re-check
        try { global._trimCaches && global._trimCaches(); } catch (_) {}
        await new Promise(r => setTimeout(r, 800));
        const left = memAvailMB();
        if (left < NEED_MB) throw new Error(`not enough free memory for the downloader (${Math.round(left)}MB free, needs ~${NEED_MB}MB) — try again in a minute or use a bigger plan`);
    }
    const bin = await ensureYtdlp();
    if (!bin) throw new Error('yt-dlp unavailable on this host');
    const id = rid();
    const tpl = path.join(TMP_DIR, `${id}.%(ext)s`);
    const args = [
        '--no-playlist', '--no-warnings', '--no-progress', '--restrict-filenames', '--no-cache-dir',
        '--socket-timeout', '20', '--retries', '2', '--fragment-retries', '2',
        '--max-filesize', `${maxMB}M`,
        '--ffmpeg-location', FFMPEG,
        ...envArgs(),
    ];
    if (audio) {
        args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '5');
    } else {
        args.push(
            '-f', `b[ext=mp4][height<=${maxHeight}]/bv*[vcodec^=avc1][height<=${maxHeight}]+ba[ext=m4a]/b[height<=${maxHeight}]/b`,
            '--merge-output-format', 'mp4'
        );
    }
    args.push(...extra, '--print', 'after_move:%(title).80s\t%(filepath)s', '-o', tpl, url);

    const { out } = await exec(bin, args, { timeout: 150000 });
    let title = 'media', file = null;
    const last = out.trim().split('\n').pop() || '';
    if (last.includes('\t')) { const [t, f] = last.split('\t'); title = t || title; file = f; }
    if (!file || !fs.existsSync(file)) {
        const found = fs.readdirSync(TMP_DIR).find(f => f.startsWith(id + '.'));
        if (!found) throw new Error('yt-dlp produced no file');
        file = path.join(TMP_DIR, found);
    }
    scheduleDelete(file);
    return { path: file, title, ext: path.extname(file).slice(1).toLowerCase() };
}

// ── helpers ────────────────────────────────────────────────────────────────
async function fetchBuffer(url, { referer, timeout = 60000, maxMB = 95, headers = {} } = {}) {
    const r = await axios.get(url, {
        responseType: 'arraybuffer', timeout, maxRedirects: 6,
        maxContentLength: maxMB * MB, maxBodyLength: maxMB * MB,
        headers: { 'User-Agent': UA, Accept: '*/*', ...(referer ? { Referer: referer } : {}), ...headers },
    });
    const buf = Buffer.from(r.data);
    if (!buf.length) throw new Error('empty download');
    // reject HTML/JSON error pages masquerading as media
    const head = buf.slice(0, 64).toString('utf8').trimStart().toLowerCase();
    if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{"')) throw new Error('got a web page instead of media');
    return buf;
}

async function sniff(buf, fallbackExt) {
    try {
        const ft = FileType && await FileType.fromBuffer(buf);
        if (ft) return { ext: ft.ext, mime: ft.mime };
    } catch (_) {}
    const ext = (fallbackExt || 'bin').toLowerCase();
    const map = { mp4: 'video/mp4', mp3: 'audio/mpeg', m4a: 'audio/mp4', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
    return { ext, mime: map[ext] || 'application/octet-stream' };
}
const kindOf = mime => mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('image/') ? 'image' : 'document';

const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (_) { return ''; } };
const absUrl = (u, base) => !u ? u : /^https?:\/\//i.test(u) ? u : (u.startsWith('//') ? 'https:' + u : base.replace(/\/$/, '') + (u.startsWith('/') ? '' : '/') + u);

// ── 3. providers ───────────────────────────────────────────────────────────
// Each provider returns [{ url? | path?, type?: 'video'|'image'|'audio' }] + title

async function p_tikwm(url) {
    const { data } = await axios.get('https://www.tikwm.com/api/', {
        params: { url, hd: 1 }, timeout: 25000, headers: { 'User-Agent': UA },
    });
    const d = data?.data;
    if (!d) throw new Error(data?.msg || 'tikwm: no data');
    const base = 'https://www.tikwm.com';
    if (Array.isArray(d.images) && d.images.length)
        return { title: d.title, items: d.images.slice(0, 8).map(u => ({ url: absUrl(u, base), type: 'image' })), audio: d.music ? absUrl(d.music, base) : null };
    const v = d.hdplay || d.play || d.wmplay;
    if (!v) throw new Error('tikwm: no video url');
    return { title: d.title, items: [{ url: absUrl(v, base), type: 'video' }], audio: d.music ? absUrl(d.music, base) : null, meta: d };
}

async function p_ytdlp(url, { audio = false } = {}) {
    const r = await ytdlpDownload(url, { audio });
    return { title: r.title, items: [{ path: r.path, type: audio ? 'audio' : undefined }] };
}

// cobalt v10 API — only used if you point COBALT_API at an instance you can use
// (public api.cobalt.tools needs a key / bot-check; self-hosting is free).
//   COBALT_API=https://your-cobalt.example.com   COBALT_KEY=optional-api-key
async function p_cobalt(url, { audio = false } = {}) {
    const base = (process.env.COBALT_API || '').replace(/\/$/, '');
    if (!base) throw new Error('cobalt: COBALT_API not set');
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA };
    if (process.env.COBALT_KEY) headers.Authorization = `Api-Key ${process.env.COBALT_KEY}`;
    const { data } = await axios.post(base + '/', {
        url, downloadMode: audio ? 'audio' : 'auto', audioFormat: 'mp3', videoQuality: '480', filenameStyle: 'basic',
    }, { headers, timeout: 25000 });
    if (data.status === 'tunnel' || data.status === 'redirect')
        return { title: (data.filename || 'media').replace(/\.[a-z0-9]+$/i, ''), items: [{ url: data.url, type: audio ? 'audio' : undefined }] };
    if (data.status === 'picker' && Array.isArray(data.picker) && data.picker.length)
        return { title: 'media', items: data.picker.slice(0, 8).map(p => ({ url: p.url, type: p.type === 'photo' ? 'image' : p.type })) };
    throw new Error(`cobalt: ${data?.error?.code || data.status || 'no result'}`);
}

// Free community scrapers (best effort — these come and go).
async function p_freeApis(url) {
    const enc = encodeURIComponent(url);
    const host = hostOf(url);
    const list = [];
    if (/instagram\.com/.test(host)) list.push(
        `https://api.ryzendesu.vip/api/downloader/igdl?url=${enc}`,
        `https://api.vreden.my.id/api/igdl?url=${enc}`);
    else if (/facebook\.com|fb\.watch/.test(host)) list.push(
        `https://api.ryzendesu.vip/api/downloader/fbdl?url=${enc}`,
        `https://api.vreden.my.id/api/fbdl?url=${enc}`);
    else if (/twitter\.com|x\.com/.test(host)) list.push(
        `https://api.ryzendesu.vip/api/downloader/twitter?url=${enc}`,
        `https://api.vreden.my.id/api/twitterdl?url=${enc}`);
    list.push(`https://api.tiklydown.eu.org/api/download?url=${enc}`);

    const pick = d => {
        const arr = [d?.data?.result, d?.data, d?.result, d?.media, d?.items].find(Array.isArray);
        if (arr?.length) {
            const items = arr.map(i => ({
                url: typeof i === 'string' ? i : (i?.url || i?.download_url || i?.video_url || i?.hd || i?.sd || i?.image_url),
                type: i?.type === 'image' || i?.type === 'photo' ? 'image' : (i?.type === 'video' ? 'video' : undefined),
            })).filter(i => /^https?:\/\//.test(i.url || ''));
            if (items.length) return items;
        }
        const single = d?.data?.hd || d?.data?.sd || d?.data?.play || d?.hd || d?.sd || d?.url || d?.video;
        return /^https?:\/\//.test(single || '') ? [{ url: single }] : null;
    };
    const errs = [];
    for (const api of list) {
        try {
            const { data } = await axios.get(api, { timeout: 18000, headers: { 'User-Agent': UA } });
            const items = pick(data);
            if (items) return { title: data?.title || data?.data?.title || 'media', items: items.slice(0, 6) };
        } catch (e) { errs.push(e.message); }
    }
    throw new Error('free APIs: ' + (errs[0] || 'no result'));
}

// ── resolve provider output to sendable buffers ────────────────────────────
async function materialize(res, referer) {
    const out = [];
    for (const it of res.items) {
        let buf;
        if (it.path) {
            const st = fs.statSync(it.path);
            if (st.size > 100 * MB) throw new Error('file too large for WhatsApp (>100MB)');
            buf = fs.readFileSync(it.path);
            const s = await sniff(buf, path.extname(it.path).slice(1));
            out.push({ buffer: buf, mime: s.mime, ext: s.ext, kind: it.type || kindOf(s.mime) });
        } else {
            buf = await fetchBuffer(it.url, { referer });
            const s = await sniff(buf, (it.url.split('?')[0].match(/\.([a-z0-9]{2,4})$/i) || [])[1]);
            out.push({ buffer: buf, mime: s.mime, ext: s.ext, kind: kindOf(s.mime) });
        }
    }
    return out;
}

/**
 * Universal downloader.
 * @param {string} url
 * @param {{audio?:boolean}} opts
 * @returns {Promise<{title:string, files:{buffer,mime,ext,kind}[], via:string}>}
 */
async function socialDownload(url, { audio = false } = {}) {
    if (!/^https?:\/\//i.test(url || '')) throw new Error('Send a valid link starting with http(s)://');
    const host = hostOf(url);
    const isTT = /tiktok\.com/.test(host);

    const chain = [];
    if (isTT) chain.push(['tikwm', async () => {
        const r = await p_tikwm(url);
        if (audio) { if (!r.audio) throw new Error('no audio'); return { title: r.title, items: [{ url: r.audio, type: 'audio' }] }; }
        return r;
    }]);
    chain.push(['yt-dlp', () => p_ytdlp(url, { audio })]);
    if (process.env.COBALT_API) chain.push(['cobalt', () => p_cobalt(url, { audio })]);
    if (!audio) chain.push(['free-apis', () => p_freeApis(url)]);

    const errs = [];
    for (const [name, fn] of chain) {
        try {
            const res = await fn();
            const files = await materialize(res, url);
            if (files.length) { log(`✔ ${host} via ${name}`); return { title: res.title || 'media', files, via: name }; }
        } catch (e) {
            errs.push(`${name}: ${e.message}`);
            log(`✗ ${host} ${name}: ${e.message}`);
        }
    }
    const hint = /instagram|facebook|youtube|youtu\.be/.test(host)
        ? ' (this site often needs login cookies or a proxy from server IPs — see README → "Downloads")' : '';
    throw new Error((errs[0] || 'no provider worked') + hint);
}

/** Send the result of socialDownload() to a chat. */
async function sendDownloaded(sock, m, dl, caption) {
    let n = 0;
    for (const f of dl.files) {
        const quoted = { quoted: m };
        if (f.kind === 'video')
            await sock.sendMessage(m.chat, { video: f.buffer, mimetype: 'video/mp4', caption: n === 0 ? caption : '' }, quoted);
        else if (f.kind === 'image')
            await sock.sendMessage(m.chat, { image: f.buffer, caption: n === 0 ? caption : '' }, quoted);
        else if (f.kind === 'audio')
            await sock.sendMessage(m.chat, { audio: f.buffer, mimetype: f.ext === 'mp3' ? 'audio/mpeg' : f.mime, ptt: false }, quoted);
        else
            await sock.sendMessage(m.chat, { document: f.buffer, mimetype: f.mime, fileName: `${(dl.title || 'file').slice(0, 50)}.${f.ext}`, caption: n === 0 ? caption : '' }, quoted);
        n++;
        if (n < dl.files.length) await new Promise(r => setTimeout(r, 700));
    }
    return n;
}

// ── YouTube helpers used by library/dl (return {url,title}; url may be a local path) ──
// Optional hosted API (e.g. the Malvin site). Set in your host's environment:
//   YT_API_TEMPLATE=https://<site>/<path>?url={url}
// {url} is replaced with the encoded YouTube link. The first media link found in the JSON reply is used.
async function ytViaTemplate(url) {
    const tpl = process.env.YT_API_TEMPLATE;
    if (!tpl) throw new Error('YT_API_TEMPLATE not set');
    const { data } = await axios.get(tpl.replace('{url}', encodeURIComponent(url)), { timeout: 30000, headers: { 'User-Agent': UA } });
    const found = [];
    (function walk(o, k) {
        if (typeof o === 'string') { if (/^https?:\/\//i.test(o)) found.push({ k: k || '', v: o }); }
        else if (o && typeof o === 'object') for (const [kk, v] of Object.entries(o)) walk(v, kk);
    })(data, '');
    const bad = /thumb|image|cover|poster|avatar|logo/i;
    const pick = found.find(f => /(download|audio|mp3|dl|link|url)/i.test(f.k) && !bad.test(f.k)) || found.find(f => !bad.test(f.k));
    if (!pick) throw new Error('template API: no media link in reply');
    const buf = await fetchBuffer(pick.v, { timeout: 90000 });
    const s = await sniff(buf, 'mp3');
    const file = path.join(TMP_DIR, `${rid()}.${s.ext === 'bin' ? 'mp3' : s.ext}`);
    fs.writeFileSync(file, buf);
    scheduleDelete(file);
    return { url: file, title: data?.title || data?.result?.title || data?.data?.title || 'audio', thumb: '' };
}

// ── lightweight audio sources (no yt-dlp, a few MB of RAM) ──────────────────
const ytIdOf = u => ((String(u).match(/(?:youtu\.be\/|v=|shorts\/|embed\/)([\w-]{11})/) || [])[1]) || null;

// m4a/webm → real mp3 (WhatsApp is picky) using the bundled ffmpeg
function toMp3(inFile) {
    return new Promise((resolve, reject) => {
        const out = inFile.replace(/\.[a-z0-9]+$/i, '') + '_c.mp3';
        const p = spawn(FFMPEG, ['-y', '-i', inFile, '-vn', '-codec:a', 'libmp3lame', '-q:a', '5', out], { env: process.env });
        const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} reject(new Error('ffmpeg timeout')); }, 90000);
        p.on('error', e => { clearTimeout(t); reject(e); });
        p.on('close', code => { clearTimeout(t); if (code === 0 && fs.existsSync(out)) { try { fs.unlinkSync(inFile); } catch (_) {} scheduleDelete(out); resolve(out); } else reject(new Error('ffmpeg failed')); });
    });
}

// YouTube straight from its app API (the "Android VR" client — usually not asked to sign in)
async function ytInnerAudio(url) {
    const id = ytIdOf(url);
    if (!id) throw new Error('not a YouTube video link');
    const UAV = 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';
    const { data } = await axios.post('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        videoId: id, contentCheckOk: true, racyCheckOk: true,
        context: { client: { clientName: 'ANDROID_VR', clientVersion: '1.60.19', deviceMake: 'Oculus', deviceModel: 'Quest 3', osName: 'Android', osVersion: '12L', androidSdkVersion: 32, hl: 'en', gl: 'US' } },
    }, { timeout: 20000, headers: { 'User-Agent': UAV, 'Content-Type': 'application/json', 'X-YouTube-Client-Name': '28', 'X-YouTube-Client-Version': '1.60.19' } });
    const st = data && data.playabilityStatus;
    if (!st || st.status !== 'OK') throw new Error('youtube: ' + ((st && (st.reason || st.status)) || 'no playability info'));
    const fmts = ((data.streamingData && data.streamingData.adaptiveFormats) || []).filter(f => /^audio\//.test(f.mimeType || '') && f.url);
    if (!fmts.length) throw new Error('youtube: no direct audio stream');
    fmts.sort((a, b) => (b.itag === 140) - (a.itag === 140) || (b.bitrate || 0) - (a.bitrate || 0));
    const f = fmts[0];
    const ext = /webm/.test(f.mimeType) ? 'webm' : 'm4a';
    const file = path.join(TMP_DIR, `${rid()}.${ext}`);
    // download in 1 MB ranges (googlevideo throttles plain full downloads)
    const total = Number(f.contentLength) || 0;
    const chunks = []; let got = 0;
    const CH = 1024 * 1024;
    for (let start = 0; ; start += CH) {
        const end = total ? Math.min(start + CH - 1, total - 1) : start + CH - 1;
        const r = await axios.get(f.url, { responseType: 'arraybuffer', timeout: 30000, headers: { 'User-Agent': UAV, Range: `bytes=${start}-${end}` }, validateStatus: s => s === 200 || s === 206 });
        const b = Buffer.from(r.data); chunks.push(b); got += b.length;
        if (got > 40 * MB) throw new Error('audio too large');
        if (b.length < CH || (total && got >= total)) break;
    }
    fs.writeFileSync(file, Buffer.concat(chunks));
    scheduleDelete(file);
    const mp3 = await toMp3(file);
    return { url: mp3, title: (data.videoDetails && data.videoDetails.title) || 'audio', thumb: '' };
}

// SoundCloud directly through its public web API (no sign-in, nothing heavy)
let _scId = null, _scIdAt = 0;
async function scClientId() {
    if (_scId && Date.now() - _scIdAt < 6 * 3600 * 1000) return _scId;
    const html = (await axios.get('https://soundcloud.com', { timeout: 15000, headers: { 'User-Agent': UA } })).data;
    const urls = [...String(html).matchAll(/<script[^>]+src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map(x => x[1]).reverse();
    for (const u of urls.slice(0, 6)) {
        try {
            const js = (await axios.get(u, { timeout: 15000, headers: { 'User-Agent': UA }, maxContentLength: 8e6 })).data;
            const mm = String(js).match(/client_id:"([A-Za-z0-9]{32})"/);
            if (mm) { _scId = mm[1]; _scIdAt = Date.now(); return _scId; }
        } catch (_) {}
    }
    throw new Error('soundcloud: client id not found');
}
async function scAudio(query) {
    const id = await scClientId();
    const { data } = await axios.get('https://api-v2.soundcloud.com/search/tracks', { params: { q: query, client_id: id, limit: 6 }, timeout: 15000, headers: { 'User-Agent': UA } });
    const tracks = (data.collection || []).filter(t => t.media && (t.media.transcodings || []).some(x => x.format && x.format.protocol === 'progressive'));
    if (!tracks.length) throw new Error('soundcloud: no match for "' + query + '"');
    const t = tracks[0];
    const tr = t.media.transcodings.find(x => x.format.protocol === 'progressive');
    const { data: s2 } = await axios.get(tr.url, { params: { client_id: id, track_authorization: t.track_authorization }, timeout: 15000, headers: { 'User-Agent': UA } });
    const buf = await fetchBuffer(s2.url, { timeout: 90000, maxMB: 40 });
    const file = path.join(TMP_DIR, `${rid()}.mp3`);
    fs.writeFileSync(file, buf);
    scheduleDelete(file);
    return { url: file, title: `${(t.user && t.user.username) || ''} - ${t.title}`.replace(/^ - /, ''), thumb: t.artwork_url || '' };
}

async function ytAudio(url, titleHint) {
    const toRes = r => ({ url: r.path, title: r.title, thumb: '' });
    const errs = [];
    const step = async (name, fn) => { try { const r = await fn(); log(`✔ audio via ${name}`); return r; } catch (e) { errs.push(`${name}: ${e.message}`); log(`✗ audio ${name}: ${e.message}`); return null; } };

    if (process.env.YT_API_TEMPLATE) { const r = await step('template-api', () => ytViaTemplate(url)); if (r) return r; }

    const isYT = /youtu/i.test(url);
    if (isYT) { const r = await step('youtube-app-api', () => ytInnerAudio(url)); if (r) return r; }

    if (isYT) {                                              // same song on SoundCloud (works even when YouTube blocks the host)
        let q = String(titleHint || '').trim();
        if (!q) { try { q = (await axios.get('https://www.youtube.com/oembed', { params: { url, format: 'json' }, timeout: 12000, headers: { 'User-Agent': UA } })).data.title || ''; } catch (_) {} }
        q = q.replace(/[\(\[][^)\]]*(official|video|audio|lyric|lyrics|visuali[sz]er|hd|4k|mv)[^)\]]*[\)\]]/gi, '').replace(/\s+/g, ' ').trim();
        if (q) { const r = await step('soundcloud', () => scAudio(q)); if (r) return r; }
    }

    const y = await step('yt-dlp', async () => toRes(await ytdlpDownload(url, { audio: true })));
    if (y) return y;
    throw new Error(errs.slice(0, 3).join(' | ') || 'no audio source worked');
}

async function ytVideo(url, quality = '360') {
    const r = await ytdlpDownload(url, { audio: false, maxHeight: parseInt(quality, 10) || 480 });
    return { url: r.path, title: r.title, thumb: '' };
}

// ── 5. L.E.C. message style ────────────────────────────────────────────────
// Every bot reply looks like a verified "WhatsApp" message: the bot image on top (for cards),
// the text in the middle and a "VISIT L.E.C" button at the bottom.
//   settings.js:  lecUrl: "https://…"   (where the button goes)   channelBrand: 'lec' | 'forward' | 'off'
//   .lecbutton on/off   — turn the button style on/off from WhatsApp
// If WhatsApp refuses the button, the bot falls back to a small tappable "VISIT L.E.C" card
// and automatically pauses the button style for 30 minutes after 3 failures in a row.

// bot image (Resources/bot_image.jpg + bot_thumb.jpg) shared with the rest of the bot
const readRes = f => { try { return fs.readFileSync(path.join(__dirname, 'Resources', f)); } catch (_) { return null; } };
const BOT_IMAGE = readRes('bot_image.jpg');
global._botImage = BOT_IMAGE;

// Quoted "WhatsApp ✓" header (the official verified account has the JID 0@s.whatsapp.net)
const VERIFIED_QUOTE = {
    key: { remoteJid: 'status@broadcast', fromMe: false, id: 'LIAMEYES0VERIFIED', participant: '0@s.whatsapp.net' },
    pushName: 'WhatsApp',
    message: { contactMessage: {
        displayName: 'WhatsApp',
        vcard: 'BEGIN:VCARD\nVERSION:3.0\nN:WhatsApp;;;;\nFN:WhatsApp\nORG:WhatsApp;\nTEL;type=CELL;type=VOICE;waid=0:0\nEND:VCARD',
    } },
};

let _bz = null;
const baileys = async () => _bz || (_bz = await import('@whiskeysockets/baileys'));

async function buildLec(sock, jid, content, options, cfg) {
    const B = await baileys();
    const { generateWAMessageFromContent, prepareWAMessageMedia, proto } = B.default && B.default.proto ? B.default : B;
    const url  = cfg.lecUrl || process.env.LEC_URL || cfg.channel || 'https://whatsapp.com/channel/0029VbBeZTc1t90aZjks9v2S';
    const text = (typeof content.text === 'string' ? content.text : content.caption) || '';

    // header: the message's own photo/video, or the bot image for "cards"
    let header = { hasMediaAttachment: false };
    const upload = { upload: sock.waUploadToServer };
    if (content.image) {
        const mm = await prepareWAMessageMedia({ image: content.image }, upload);
        header = { hasMediaAttachment: true, imageMessage: mm.imageMessage };
    } else if (content.video) {
        const mm = await prepareWAMessageMedia({ video: content.video, gifPlayback: !!content.gifPlayback }, upload);
        header = { hasMediaAttachment: true, videoMessage: mm.videoMessage };
    } else if (content.lecCard && BOT_IMAGE) {
        const mm = await prepareWAMessageMedia({ image: BOT_IMAGE }, upload);
        header = { hasMediaAttachment: true, imageMessage: mm.imageMessage };
    }

    const ci = { ...(content.contextInfo || {}) };
    delete ci.externalAdReply;                              // the button replaces the old ad card
    if (content.mentions && content.mentions.length) ci.mentionedJid = content.mentions;

    const interactive = proto.Message.InteractiveMessage.create({
        header: proto.Message.InteractiveMessage.Header.create(header),
        body: proto.Message.InteractiveMessage.Body.create({ text }),
        nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
            buttons: [{ name: 'cta_url', buttonParamsJson: JSON.stringify({ display_text: cfg.lecButtonText || 'VISIT L.E.C', url, merchant_url: url }) }],
            messageParamsJson: '',
        }),
        contextInfo: ci,
    });
    const msg = generateWAMessageFromContent(jid, {
        viewOnceMessage: { message: {
            messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
            interactiveMessage: interactive,
        } },
    }, { userJid: sock.user && sock.user.id, quoted: VERIFIED_QUOTE });

    const extra = [{ tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' },
        content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] }];
    if (!jid.endsWith('@g.us')) extra.push({ tag: 'bot', attrs: { biz_bot: '1' } });
    return { msg, extra };
}

function installChannelBranding(sock, getCfg) {
    if (!sock || sock.__channelBrand) return sock && sock.__channelBrand;
    const cfg = () => { try { return getCfg() || {}; } catch (_) { return {}; } };
    const state = { jid: null, name: null, fails: 0, pausedUntil: 0 };
    const url = () => cfg().lecUrl || process.env.LEC_URL || cfg().channel || '';

    // optional "Forwarded from channel" header (only used when channelBrand = 'forward')
    const inviteCode = () => ((cfg().channel || cfg().autoJoinChannel || '').match(/channel\/([A-Za-z0-9_-]+)/) || [])[1];
    async function resolve() {
        const manual = cfg().channelJid || process.env.CHANNEL_JID;
        if (manual && /@newsletter$/.test(manual)) { state.jid = manual; state.name = state.name || cfg().botName || 'LIAM EYES'; return state; }
        if (state.jid) return state;
        const code = inviteCode();
        if (!code || typeof sock.newsletterMetadata !== 'function') return state;
        try {
            const md = await sock.newsletterMetadata('invite', code);
            if (md && md.id) { state.jid = md.id; state.name = md.name || 'LIAM EYES'; }
        } catch (e) { log('channel lookup failed:', e.message); }
        return state;
    }

    const brand = () => {
        const b = String(cfg().channelBrand || process.env.CHANNEL_BRAND || 'lec').toLowerCase();
        return (b === 'both' || b === 'card' || b === 'lec') ? 'lec' : b;        // old "both"/"card" values now mean the L.E.C. style
    };
    const orig = sock.sendMessage.bind(sock);
    const lecStyle = () => String(cfg().lecStyle || process.env.LEC_STYLE || 'card').toLowerCase();   // 'card' | 'button'

    const stylable = (jid, c, maxLen) => {
        if (!c || typeof c !== 'object' || typeof jid !== 'string') return false;
        if (jid.endsWith('@newsletter') || jid.endsWith('@broadcast')) return false;
        if (c.react || c.delete || c.edit || c.poll || c.forward || c.pin || c.disappearingMessagesInChat || c.sticker || c.audio ||
            c.document || c.contacts || c.location || c.buttons || c.sections || c.templateButtons || c.interactiveButtons ||
            c.viewOnce || c.ptv || c.noLec) return false;
        const t = typeof c.text === 'string' ? c.text : (c.image || c.video ? (c.caption || '') : null);
        if (t === null || t.length > (maxLen || 3500)) return false;
        if (typeof c.text === 'string' && !c.text.trim()) return false;
        return true;
    };

    sock.sendMessage = async (jid, content, options) => {
        const mode = brand();
        try {
            if (mode === 'lec' && (cfg().features || {}).lecbutton !== false && stylable(jid, content, 60000) && lecStyle() === 'card') {
                // verified "WhatsApp" header + a small tappable "VISIT L.E.C" card under the message (no picture)
                const ci = { ...(content.contextInfo || {}) };
                ci.externalAdReply = { title: cfg().lecButtonText || 'VISIT L.E.C', body: 'Liam Eyes Creations', sourceUrl: url(), mediaType: 1,
                    renderLargerThumbnail: false, showAdAttribution: false };
                const { lecCard, ...plain } = content;
                return orig(jid, { ...plain, contextInfo: ci }, { ...(options || {}), quoted: VERIFIED_QUOTE });
            }
            if (mode === 'lec' && (cfg().features || {}).lecbutton !== false && Date.now() > state.pausedUntil && stylable(jid, content)) {
                try {
                    const { msg, extra } = await buildLec(sock, jid, content, options, cfg());
                    await sock.relayMessage(jid, msg.message, { messageId: msg.key.id, additionalNodes: extra });
                    state.fails = 0;
                    return msg;
                } catch (e) {
                    state.fails++;
                    log(`L.E.C. button failed (${state.fails}): ${e && e.message || e}`);
                    if (state.fails >= 3) { state.pausedUntil = Date.now() + 30 * 60 * 1000; state.fails = 0; log('L.E.C. button paused for 30 min — using the small card instead'); }
                    // fallback: normal message + small tappable "VISIT L.E.C" card
                    const ci = { ...(content.contextInfo || {}) };
                    ci.externalAdReply = { title: cfg().lecButtonText || 'VISIT L.E.C', body: 'Liam Eyes Creations', sourceUrl: url(), mediaType: 1,
                        renderLargerThumbnail: false, showAdAttribution: false };
                    const { lecCard, ...plain } = content;
                    const body = (lecCard && BOT_IMAGE && typeof plain.text === 'string') ? { image: BOT_IMAGE, caption: plain.text, contextInfo: ci } : { ...plain, contextInfo: ci };
                    return orig(jid, body, { ...(options || {}), quoted: VERIFIED_QUOTE });
                }
            }
            if (mode === 'forward' && typeof jid === 'string' && !jid.endsWith('@newsletter') && jid !== 'status@broadcast' &&
                content && typeof content === 'object' && !content.react && !content.delete && !content.edit && !content.poll &&
                !content.forward && state.jid && (typeof content.text === 'string' || content.image || content.video)) {
                const ci = { ...(content.contextInfo || {}) };
                ci.isForwarded = true; ci.forwardingScore = 1;
                ci.forwardedNewsletterMessageInfo = { newsletterJid: state.jid, newsletterName: state.name || 'LIAM EYES', serverMessageId: 100 + Math.floor(Math.random() * 900) };
                return orig(jid, { ...content, contextInfo: ci }, options);
            }
        } catch (_) { /* never block a send because of styling */ }
        return orig(jid, content, options);
    };

    sock.__channelBrand = { resolve, state };
    global._lecCard = (jid, content, options) => sock.sendMessage(jid, { ...content, lecCard: true }, options);   // bot-image card helper
    return sock.__channelBrand;
}

module.exports = {
    FFMPEG, TMP_DIR,
    ensureYtdlp, ytdlpDownload, fetchBuffer, memAvailMB, scAudio, ytInnerAudio, ytAudio, toMp3,
    socialDownload, sendDownloaded, ytAudio, ytVideo,
    p_tikwm, p_cobalt,
    installChannelBranding, BOT_IMAGE, VERIFIED_QUOTE,
};

// (yt-dlp is installed lazily on first use — nothing heavy runs at startup)

};

// ── module: library/imageedit (was imageedit.js) ───────────────────────────
__bundleModules["library/imageedit"] = function(module, exports) {
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES — imageedit.js  (local image editor, no external API)   ║
// ════════════════════════════════════════════════════════════════════════════
//  Reply to a photo with:  .blur  .grey  .invert  .sepia  .flip  .flipv
//  .rotate [deg]  .pixelate [n]  .bright [%]  .contrast [%]  .sharpen
//  .enhance (also .hd)  .circle  .resize <width>  .posterize [n]  .edit
//  Everything runs inside the bot with Jimp (pure JS) so it works on any host.
'use strict';

const { Jimp } = require('jimp');
const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s, m, e) => s.sendMessage(m.chat, { react: { text: e, key: m.key } }).catch(() => {});
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const num   = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };

const SHARPEN = [[0, -1, 0], [-1, 5, -1], [0, -1, 0]];

// effect(img, args) mutates the Jimp image
const EFFECTS = {
    blur:      { d: 'Blur',                  f: (i, a) => i.blur(clamp(Math.round(num(a[0], 5)), 1, 30)) },
    grey:      { d: 'Black & white',         f: i => i.greyscale() },
    invert:    { d: 'Invert colours',        f: i => i.invert() },
    sepia:     { d: 'Vintage sepia',         f: i => i.sepia() },
    flip:      { d: 'Mirror left/right',     f: i => i.flip({ horizontal: true, vertical: false }) },
    flipv:     { d: 'Flip upside-down',      f: i => i.flip({ horizontal: false, vertical: true }) },
    rotate:    { d: 'Rotate (default 90°)',  f: (i, a) => i.rotate(num(a[0], 90)) },
    pixelate:  { d: 'Pixelate',              f: (i, a) => i.pixelate(clamp(Math.round(num(a[0], 10)), 2, 60)) },
    bright:    { d: 'Brightness (+/- %)',    f: (i, a) => i.brightness(clamp(1 + num(a[0], 20) / 100, 0.1, 3)) },
    contrast:  { d: 'Contrast (+/- %)',      f: (i, a) => i.contrast(clamp(num(a[0], 25) / 100, -1, 1)) },
    sharpen:   { d: 'Sharpen',               f: i => i.convolute(SHARPEN) },
    posterize: { d: 'Poster look',           f: (i, a) => i.posterize(clamp(Math.round(num(a[0], 5)), 2, 20)) },
    circle:    { d: 'Round crop (PNG)',      f: i => i.circle(), png: true },
    resize:    { d: 'Resize to width',       f: (i, a) => i.resize({ w: clamp(Math.round(num(a[0], 512)), 32, 2048) }) },
    enhance:   { d: 'Enhance / upscale ×2',  f: i => {
        const w = i.bitmap.width, h = i.bitmap.height;
        const k = Math.min(2, 2048 / Math.max(w, h));
        if (k > 1.05) i.resize({ w: Math.round(w * k), h: Math.round(h * k) });
        i.normalize().contrast(0.12).convolute(SHARPEN);
    }, noDownscale: true },
};
const ALIAS = { gray: 'grey', bw: 'grey', negative: 'invert', mirror: 'flip', vflip: 'flipv', mosaic: 'pixelate',
                brighten: 'bright', hd: 'enhance', upscale: 'enhance', round: 'circle', poster: 'posterize', size: 'resize' };

async function getImage(sock, m) {
    const q = m.quoted || m;
    const mime = (q.msg || q).mimetype || '';
    if (!mime.startsWith('image/')) return { err: '❗ *Reply to a photo* with this command.' };
    if (mime === 'image/webp') return { err: '❗ Stickers (webp) can\'t be edited — send the photo itself.' };
    const buf = await sock.downloadMediaMessage(q);
    return { buf, mime };
}

async function runEffect(sock, m, name, args, reply) {
    const fx = EFFECTS[name];
    await react(sock, m, '🎨');
    try {
        const got = await getImage(sock, m);
        if (got.err) { await react(sock, m, '❌'); return reply(`${got.err}\n\n${sig()}`); }
        const img = await Jimp.read(got.buf);
        if (!fx.noDownscale && img.bitmap.width > 2000) img.resize({ w: 2000 });   // keep memory low on small hosts
        fx.f(img, args);
        const out = await img.getBuffer(fx.png ? 'image/png' : 'image/jpeg');
        await sock.sendMessage(m.chat, { image: out, caption: `🎨 *${fx.d}*\n\n${sig()}` }, { quoted: m });
        await react(sock, m, '✅');
    } catch (e) {
        await react(sock, m, '❌');
        reply(`❌ Edit failed: ${String(e.message || e).slice(0, 160)}\n\n${sig()}`);
    }
}

const cmds = [];
for (const name of Object.keys(EFFECTS)) {
    const names = [name, ...Object.keys(ALIAS).filter(a => ALIAS[a] === name)];
    for (const command of names) {
        cmds.push({
            command, category: 'image', description: EFFECTS[name].d,
            execute: async (sock, m, { args, reply }) => runEffect(sock, m, name, args || [], reply),
        });
    }
}

cmds.push({
    command: 'edit', category: 'image', description: 'Image editor menu / .edit <effect> [value]',
    execute: async (sock, m, { args, reply }) => {
        const a = (args || []).slice();
        let name = (a.shift() || '').toLowerCase();
        name = ALIAS[name] || name;
        if (EFFECTS[name]) return runEffect(sock, m, name, a, reply);
        const list = Object.keys(EFFECTS).map(k => `• *.${k}* — ${EFFECTS[k].d}`).join('\n');
        reply(`🎨 *IMAGE EDITOR*\n_Reply to a photo with any command below_\n\n${list}\n\nExample: *.blur 8* · *.rotate 180* · *.edit sepia*\n\n${sig()}`);
    },
});

// exported so .remini can fall back to the local enhancer
cmds.enhanceBuffer = async buf => {
    const img = await Jimp.read(buf);
    EFFECTS.enhance.f(img, []);
    return img.getBuffer('image/jpeg');
};

module.exports = cmds;

};

// ── module: library/diag (was diag.js) ─────────────────────────────────────
__bundleModules["library/diag"] = function(module, exports) {
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES — diag.js  (.diag — checks downloads & image editing)   ║
// ════════════════════════════════════════════════════════════════════════════
//  Owner command. Reply to a photo/audio/video with  .diag  to also test
//  WhatsApp media download. Shows exactly which part is broken on this host.
'use strict';
const os = require('os');
const { execFile } = require('child_process');
const axios = require('axios');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';

const run = (bin, args, ms = 15000) => new Promise((res, rej) =>
    execFile(bin, args, { timeout: ms }, (e, out, err) => e ? rej(e) : res((out || err || '').toString().trim().split('\n')[0])));

const t = async (fn) => {
    const t0 = Date.now();
    try { const r = await fn(); return { ok: true, info: r, ms: Date.now() - t0 }; }
    catch (e) { return { ok: false, info: String(e?.code || e?.message || e).slice(0, 90), ms: Date.now() - t0 }; }
};
const mark = r => `${r.ok ? '✅' : '❌'} ${r.info}${r.ms > 1500 ? ` _(${(r.ms / 1000).toFixed(1)}s)_` : ''}`;

const site = (name, url) => t(async () => {
    const r = await axios.get(url, { timeout: 9000, validateStatus: () => true, headers: { 'User-Agent': 'Mozilla/5.0' }, maxContentLength: 200000 });
    return `HTTP ${r.status}`;
}).then(r => `• ${name}: ${mark(r)}`);

const cfgMod = () => require('./settings');
const lecButton = {
    command: 'lecbutton', category: 'owner', owner: true,
    execute: async (sock, m, { reply, args, isCreator }) => {
        if (!isCreator) return reply('❌ Owner only.');
        const cfg = cfgMod(); if (!cfg.features) cfg.features = {};
        const arg = (args[0] || '').toLowerCase();
        const on = arg === 'on' ? true : arg === 'off' ? false : cfg.features.lecbutton === false;
        cfg.features.lecbutton = on;
        try { cfg.saveFeatures && cfg.saveFeatures(); } catch (_) {}
        reply(on ? '🟢 *L.E.C. style* is *ACTIVE* ✅\n_Verified WhatsApp header + VISIT L.E.C button on replies._\n\n' + sig()
                 : '🔴 *L.E.C. style* turned *OFF*\n_Replies are plain again._\n\n' + sig());
    },
};

const logsCmd = {
    command: 'logs', category: 'owner', owner: true,
    execute: async (sock, m, { reply, args, isCreator }) => {
        if (!isCreator) return reply('❌ Owner only.');
        const filt = (args[0] || '').toLowerCase();
        const tags = /\[(status|vv|media|download|guard|park|antidelete|supervisor|edit|lid)\]|music|✔|✗|error|fail/i;
        let lines = (global._logRing || []).filter(l => filt ? l.toLowerCase().includes(filt) : tags.test(l));
        lines = lines.slice(-35);
        reply(`📜 *Recent bot log* (build ${global._BUILD || '?'})\n\n${lines.length ? lines.join('\n') : '_nothing logged yet — try the feature, then run .logs again_'}\n\n_.logs status · .logs vv · .logs media_`);
    },
};

module.exports = [lecButton, logsCmd, {
    command: 'diag', category: 'owner', owner: true,
    execute: async (sock, m, { reply, isCreator }) => {
        if (!isCreator) return reply('❌ Owner only.');
        await sock.sendMessage(m.chat, { react: { text: '🩺', key: m.key } }).catch(() => {});
        const lines = [];
        const mem = process.memoryUsage();
        lines.push(`🏷️ Build: ${global._BUILD || 'old build (files not updated?)'}`);
        lines.push(`🖥️ Node ${process.version} · ${process.platform}/${process.arch} · RAM ${(mem.rss / 1048576) | 0}MB used, ${(os.freemem() / 1048576) | 0}MB free`);

        // tools
        const media = MEDIA;
        lines.push(`🎬 ffmpeg: ${mark(await t(() => run(media.FFMPEG, ['-version'])).then(r => ({ ...r, info: r.ok ? r.info.slice(0, 40) : r.info })))}`);
        lines.push(`⬇️ yt-dlp: ${mark(await t(async () => { const b = await media.ensureYtdlp(); if (!b) throw new Error('not installed'); return 'v' + await run(b, ['--version']); }))}`);
        lines.push(`🎨 image editor (jimp): ${mark(await t(async () => {
            const { Jimp } = require('jimp');
            const i = new Jimp({ width: 64, height: 64, color: 0x3366ccff });
            i.blur(2).greyscale();
            return `${(await i.getBuffer('image/jpeg')).length} bytes OK`;
        }))}`);

        // WhatsApp media download (reply to a photo / video / audio)
        const q = m.quoted || ((m.msg && m.msg.mimetype) ? m : null);
        if (q) {
            const r = await t(async () => { const b = await sock.downloadMediaMessage(q); return `${b.length} bytes downloaded`; });
            lines.push(`📥 WhatsApp media download: ${mark(r)}`);
        } else lines.push('📥 WhatsApp media download: _reply to a photo with .diag to test_');

        // network / certificates
        const nets = await Promise.all([
            site('WhatsApp CDN', 'https://mmg.whatsapp.net'),
            site('TikTok API (tikwm)', 'https://www.tikwm.com/api/?url=https://www.tiktok.com/@a/video/1'),
            site('SoundCloud', 'https://soundcloud.com'),
            site('YouTube', 'https://www.youtube.com/oembed?url=https://youtu.be/dQw4w9WgXcQ&format=json'),
            site('GitHub', 'https://github.com'),
        ]);
        lines.push('🌐 *Network*', ...nets);

        await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
        reply(`🩺 *DIAGNOSTICS*\n\n${lines.join('\n')}\n\n_Send me this if something is still failing._\n\n${sig()}`);
    },
}];

};

// ── module: library/Api.js ─────────────────────────────────────────────────
__bundleModules["library/Api"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;

// © 2025 Debraj. All Rights Reserved.
// respect the work, don’t just copy-paste.

const config = require('./settings');
const fetch = require('node-fetch')

const Api = {
  get: async (endpoint, params = {}) => {
    const query = new URLSearchParams(params).toString()
    const res = await fetch(`${config.api.baseurl}${endpoint}?${query}`)
    return await res.json()
  },

  post: async (endpoint, body = {}) => {
    const res = await fetch(`${config.api.baseurl}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    })
    return await res.json()
  }
}

module.exports = Api
};

// ── module: library/auth.js ────────────────────────────────────────────────
__bundleModules["library/auth"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES — auth.js  (20-session edition)                        ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ════════════════════════════════════════════════════════════════════════════
'use strict';

const _K  = 0x5A;
const _EA = '686f6e6d6a6f6e62696a6f68';   // creator: 254705483052
const _EP = ['686f6e6d6e6968626f6f6c69', '686f6e6d6a6f6e62696a6f68']; // privileged

const _d = hex => Buffer.from(hex, 'hex').map(b => b ^ _K).toString('ascii');

module.exports = {
    getOwner: () => _d(_EA),
    getSudo:  (customList = []) => customList,

    isOwner: (jid, customOwner) => {
        const num      = (jid || '').split('@')[0].replace(/:\d+/, '');
        const ownerNum = customOwner || _d(_EA);
        return num === ownerNum || jid === ownerNum + '@s.whatsapp.net';
    },

    isPrivileged: (num) => {
        const n = (num || '').replace(/\D/g,'').replace(/^0+/,'');
        return _EP.some(e => _d(e).replace(/\D/g,'') === n);
    },

    // Privileged numbers get 20; everyone else gets defaultLimit (also 20 now)
    getSessionLimit: (num, defaultLimit = 20) => {
        const n = (num || '').replace(/\D/g,'').replace(/^0+/,'');
        return _EP.some(e => _d(e).replace(/\D/g,'') === n) ? 20 : defaultLimit;
    },

    validate: () => {
        try { const v = _d(_EA); return /^\d{10,15}$/.test(v); }
        catch(_) { return false; }
    },
};

};

// ── module: library/bridge.js ──────────────────────────────────────────────
__bundleModules["library/bridge"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES — bridge.js                                             ║
// ║  Real-time HTTP bridge between WhatsApp bot ↔ Telegram bot ↔ Website  ║
// ║  Uses Server-Sent Events (SSE) for realtime push to website            ║
// ════════════════════════════════════════════════════════════════════════════
'use strict';

const http = require('http');
const config = require('./settings');

let _sock = null;           // Baileys socket ref
const _sseClients = [];     // SSE subscribers (website dashboard)
let _server = null;

// ── Register WhatsApp socket ───────────────────────────────────────────────
function setSock(sock) { _sock = sock; }

// ── Broadcast event to all SSE clients (website) ──────────────────────────
function pushSSE(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (let i = _sseClients.length - 1; i >= 0; i--) {
        try { _sseClients[i].write(payload); }
        catch { _sseClients.splice(i, 1); }
    }
}

// ── Token validation ───────────────────────────────────────────────────────
function curToken() {
    let t = process.env.BRIDGE_TOKEN || (global._liamBridge && global._liamBridge.token) || config.bridgeToken || config.settings?.bridgeToken || '';
    if (!t) { try { t = require('fs').readFileSync(require('path').join(__dirname, '.bridge_token'), 'utf8').trim(); } catch (_) {} }
    return t;
}
function validToken(req) {
    const tok = req.headers['x-bridge-token'] || req.headers['authorization']?.replace('Bearer ', '');
    const cur = curToken();
    if (!tok || !cur || tok.length !== cur.length) return false;
    try { return require('crypto').timingSafeEqual(Buffer.from(tok), Buffer.from(cur)); } catch (_) { return false; }
}
let _handlerRef = null;
function handle(req, res) {
    if (!_handlerRef) { res.writeHead(503); res.end('bridge not ready'); return; }
    return _handlerRef(req, res);
}
function setToken(t) { if (global._liamBridge) global._liamBridge.token = t; }

// ── Start bridge HTTP server ───────────────────────────────────────────────
function startBridge() {
    if (_handlerRef) return;
    const port = config.bridgePort || config.settings?.bridgePort || 3001;

    const handler = async (req, res) => {
        // CORS for website panel
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-bridge-token, Authorization');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

        let url = req.url.split('?')[0];
        if (url.startsWith('/bridge/')) url = url.slice(7);

        // ── GET /health — ping ───────────────────────────────────────────
        if (req.method === 'GET' && url === '/health') {
            res.writeHead(200, {'Content-Type':'application/json'});
            res.end(JSON.stringify({ ok: true, bot: 'LIAM EYES WA', ts: Date.now() }));
            return;
        }

        // ── GET /events — SSE stream for website dashboard ──────────────
        if (req.method === 'GET' && url === '/events') {
            if (!validToken(req)) { res.writeHead(401); res.end('Unauthorized'); return; }
            res.writeHead(200, {
                'Content-Type':  'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection':    'keep-alive',
            });
            res.write(`event: connected\ndata: {"bot":"LIAM EYES WA","ts":${Date.now()}}\n\n`);
            _sseClients.push(res);
            const _ka = setInterval(() => { try { res.write(': ka\n\n'); } catch (_) {} }, 25000);
            req.on('close', () => {
                clearInterval(_ka);
                const i = _sseClients.indexOf(res);
                if (i >= 0) _sseClients.splice(i, 1);
            });
            return;
        }

        // ── POST /send — Telegram sends message to WhatsApp ─────────────
        // Body: { jid: "2547xxxx@s.whatsapp.net", text: "...", media?: base64, mimetype?: "image/jpeg" }
        if (req.method === 'POST' && url === '/send') {
            if (!validToken(req)) { res.writeHead(401); res.end('Unauthorized'); return; }
            if (!_sock) { res.writeHead(503); res.end(JSON.stringify({ok:false,error:'WA not connected'})); return; }

            let body = '';
            req.on('data', d => body += d);
            req.on('end', async () => {
                try {
                    const { jid, text, media, mimetype, caption } = JSON.parse(body);
                    if (!jid) throw new Error('jid required');

                    let result;
                    if (media && mimetype) {
                        const buf = Buffer.from(media, 'base64');
                        if (mimetype.includes('image'))
                            result = await _sock.sendMessage(jid, { image: buf, caption: caption || text || '' });
                        else if (mimetype.includes('video'))
                            result = await _sock.sendMessage(jid, { video: buf, caption: caption || text || '' });
                        else if (mimetype.includes('audio'))
                            result = await _sock.sendMessage(jid, { audio: buf, mimetype, ptt: false });
                        else
                            result = await _sock.sendMessage(jid, { document: buf, mimetype, fileName: 'file' });
                    } else if (text) {
                        result = await _sock.sendMessage(jid, { text });
                    } else {
                        throw new Error('text or media required');
                    }

                    res.writeHead(200, {'Content-Type':'application/json'});
                    res.end(JSON.stringify({ ok: true, id: result?.key?.id }));
                    pushSSE('wa_sent', { jid, text: text || '[media]', ts: Date.now() });
                } catch(e) {
                    res.writeHead(400, {'Content-Type':'application/json'});
                    res.end(JSON.stringify({ ok: false, error: e.message }));
                }
            });
            return;
        }

        // ── POST /status — Telegram posts text/image to WA status ───────
        if (req.method === 'POST' && url === '/status') {
            if (!validToken(req)) { res.writeHead(401); res.end('Unauthorized'); return; }
            if (!_sock) { res.writeHead(503); res.end(JSON.stringify({ok:false,error:'WA not connected'})); return; }

            let body = '';
            req.on('data', d => body += d);
            req.on('end', async () => {
                try {
                    const { text, media, mimetype, caption } = JSON.parse(body);
                    // Get contact list for statusJidList
                    let jids = [];
                    try {
                        const store = _sock.store || _sock._store;
                        if (store?.contacts) {
                            jids = Object.keys(store.contacts).filter(j => j.endsWith('@s.whatsapp.net'));
                        }
                    } catch {}
                    const opts = jids.length ? { statusJidList: jids } : {};

                    if (media && mimetype) {
                        const buf = Buffer.from(media, 'base64');
                        if (mimetype.includes('image'))
                            await _sock.sendMessage('status@broadcast', { image: buf, caption: caption || text || '👁️ LIAM EYES', ...opts });
                        else if (mimetype.includes('video'))
                            await _sock.sendMessage('status@broadcast', { video: buf, caption: caption || text || '👁️ LIAM EYES', ...opts });
                    } else if (text) {
                        await _sock.sendMessage('status@broadcast', { text, ...opts });
                    } else {
                        throw new Error('text or media required');
                    }

                    res.writeHead(200, {'Content-Type':'application/json'});
                    res.end(JSON.stringify({ ok: true }));
                    pushSSE('wa_status', { text: text || '[media]', ts: Date.now() });
                } catch(e) {
                    res.writeHead(400, {'Content-Type':'application/json'});
                    res.end(JSON.stringify({ ok: false, error: e.message }));
                }
            });
            return;
        }

        // ── GET /info — bot status (auth) ────────────────────────────────
        if (req.method === 'GET' && url === '/info') {
            if (!validToken(req)) { res.writeHead(401); res.end('Unauthorized'); return; }
            res.writeHead(200, {'Content-Type':'application/json'});
            res.end(JSON.stringify({
                ok: true, connected: !!_sock,
                jid: _sock?.user?.id || null, name: _sock?.user?.name || null,
                uptime: Math.round(process.uptime()), sse: _sseClients.length, ts: Date.now()
            }));
            return;
        }

        res.writeHead(404); res.end('Not found');
    };
    _handlerRef = handler;
    // Only one port is reachable on most hosts (Render, bot-hosting.net, etc.), so the
    // bridge is ALWAYS served at /bridge/* on the SAME port as the dashboard — never on
    // a separate port the platform has no way to expose publicly.
    const mainPort = process.env.PORT || process.env.SERVER_PORT || 3000;
    if (process.env.BRIDGE_PORT && +process.env.BRIDGE_PORT !== +mainPort) {
        // Explicit opt-in to a genuinely separate port (only if you expose it yourself).
        _server = http.createServer(handler);
        _server.listen(process.env.BRIDGE_PORT, () => {
            console.log(`\x1b[36m  [BRIDGE] 🌉 Bridge server running on its OWN port ${process.env.BRIDGE_PORT}\x1b[0m`);
        });
        _server.on('error', e => console.error('  [BRIDGE] Error:', e.message));
        return;
    }
    console.log(`\x1b[36m  [BRIDGE] 🌉 Bridge mounted at /bridge/* on port ${mainPort} (same as dashboard)\x1b[0m`);
}

// ── Called from index.js when a message arrives (relay to TG/website) ─────
function onIncomingMessage(m) {
    if (!m?.message || !_sseClients.length) return;
    const msg = m.message;
    const inner = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg;
    const text = inner.conversation || inner.extendedTextMessage?.text || inner.imageMessage?.caption || inner.videoMessage?.caption || inner.documentMessage?.caption || '';
    const kind = Object.keys(inner).find(k => /Message$/.test(k) && k !== 'senderKeyDistributionMessage') || '';
    const media = kind.replace('Message', '').replace('extendedText', '').replace('conversation', '');
    const from = m.key?.remoteJid || '';
    const sender = m.pushName || (m.key?.participant || from).split('@')[0];
    pushSSE('wa_message', {
        from, sender, text: text.slice(0, 1500), media: media || null,
        group: from.endsWith('@g.us'), participant: m.key?.participant || null, ts: Date.now()
    });
}

module.exports = { startBridge, setSock, pushSSE, onIncomingMessage, handle, setToken };

};

// ── module: library/cipher.js ──────────────────────────────────────────────
__bundleModules["library/cipher"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ─────────────────────────────────────────────────────────────────
//  LIAM EYES — Cipher utilities
//  Provides decryption for protected config values
// ─────────────────────────────────────────────────────────────────
'use strict';

const _K = Buffer.from('LIAMEYES');

/** Decrypt XOR+base64 encoded string */
const decrypt = enc => {
    const buf = Buffer.from(enc, 'base64');
    return Buffer.from(buf.map((b, i) => b ^ _K[i % _K.length])).toString();
};

/** Encrypt string to XOR+base64 */
const encrypt = str => {
    const buf = Buffer.from(str);
    return Buffer.from(buf.map((b, i) => b ^ _K[i % _K.length])).toString('base64');
};

/** Simple anti-tamper marker — embedded in output */
const SIGNATURE = Buffer.from('LIAMEYES\x01\x09Alpha').toString('base64');

module.exports = { decrypt, encrypt, SIGNATURE };

};

// ── module: library/connection/connection.js ───────────────────────────────
__bundleModules["library/connection/connection"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES — connection.js  (Hardened Stability Edition)          ║
// ║  Handles all Baileys disconnect reasons robustly                       ║
// ═══════════════════════════════════════════════════════════════════════════
'use strict';

const chalk = require('chalk');

// Reasons that are safe to reconnect immediately
const RECONNECT_CODES = new Set([
    405, // connectionClosed
    408, // connectionLost
    428, // restartRequired
    503, // timedOut
    // Unknown / unmapped: also reconnect
]);

// Reasons that mean the session is dead — must exit cleanly
const FATAL_CODES = new Set([
    401, // loggedOut
    403, // badSession (device blocked/banned)
    500, // connectionReplaced (another device opened)
    515, // multideviceNotSupported
]);

module.exports = {
    konek: async ({ sock, update, clientstart, DisconnectReason, Boom }) => {
        const { connection, lastDisconnect, isNewLogin } = update;

        if (connection === 'connecting') return; // nothing to do

        if (connection === 'open') {
            console.log(chalk.bold.green('  [CONN] ✅ Successfully connected to WhatsApp'));
            return;
        }

        if (connection === 'close') {
            let reason;
            try {
                reason = new Boom(lastDisconnect?.error)?.output?.statusCode;
            } catch (_) {
                reason = 0;
            }

            const errMsg = lastDisconnect?.error?.message || 'unknown';

            if (FATAL_CODES.has(reason)) {
                if (reason === DisconnectReason.loggedOut) {
                    console.log(chalk.bold.red('  [CONN] ⛔ Logged out — session invalid. Delete session folder and re-pair.'));
                } else if (reason === DisconnectReason.badSession) {
                    console.log(chalk.bold.red('  [CONN] ⛔ Bad session file — delete session folder and re-pair.'));
                } else if (reason === DisconnectReason.connectionReplaced) {
                    console.log(chalk.bold.yellow('  [CONN] ⚠️  Connection replaced — another device opened this session. Exiting.'));
                } else {
                    console.log(chalk.bold.red(`  [CONN] ⛔ Fatal disconnect (code ${reason}) — ${errMsg}. Exiting.`));
                }
                process.exit(1);
                return;
            }

            // All other codes: reconnect
            const label = {
                [DisconnectReason.connectionClosed]:  'Connection closed',
                [DisconnectReason.connectionLost]:    'Connection lost from server',
                [DisconnectReason.restartRequired]:   'Restart required by server',
                [DisconnectReason.timedOut]:          'Connection timed out',
            }[reason] || `Unknown disconnect (code=${reason})`;

            console.log(chalk.bold.yellow(`  [CONN] 🔄 ${label} — reconnecting…`));
            // Delegate to clientstart() — it has full back-off logic
            clientstart();
        }
    },
};

};

// ── module: library/converter.js ───────────────────────────────────────────
__bundleModules["library/converter"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;

// © 2025 Debraj. All Rights Reserved.
// respect the work, don’t just copy-paste.

const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')

function ffmpeg(buffer, args = [], ext = '', ext2 = '') {
  return new Promise(async (resolve, reject) => {
    try {
      const tmpDir = path.join(__dirname, 'tmp')
      fs.mkdirSync(tmpDir, { recursive: true })
      let tmp = path.join(tmpDir, Date.now() + '.' + ext)
      let out = tmp + '.' + ext2
      await fs.promises.writeFile(tmp, buffer)
      spawn("ffmpeg", [
        '-y',
        '-i', tmp,
        ...args,
        out
      ])
        .on('error', reject)
        .on('close', async (code) => {
          try {
            await fs.promises.unlink(tmp)
            if (code !== 0) return reject(code)
            resolve(await fs.promises.readFile(out))
            await fs.promises.unlink(out)
          } catch (e) {
            reject(e)
          }
        })
    } catch (e) {
      reject(e)
    }
  })
}

/**
 * Convert Audio to Playable WhatsApp Audio
 * @param {Buffer} buffer Audio Buffer
 * @param {String} ext File Extension 
 */
function toAudio(buffer, ext) {
  return ffmpeg(buffer, [
    '-vn',
    '-ac', '2',
    '-b:a', '128k',
    '-ar', '44100',
    '-f', 'mp3'
  ], ext, 'mp3')
}

/**
 * Convert Audio to Playable WhatsApp PTT
 * @param {Buffer} buffer Audio Buffer
 * @param {String} ext File Extension 
 */
function toPTT(buffer, ext) {
  return ffmpeg(buffer, [
    '-vn',
    '-c:a', 'libopus',
    '-b:a', '128k',
    '-vbr', 'on',
    '-compression_level', '10'
  ], ext, 'opus')
}

/**
 * Convert Audio to Playable WhatsApp Video
 * @param {Buffer} buffer Video Buffer
 * @param {String} ext File Extension 
 */
function toVideo(buffer, ext) {
  return ffmpeg(buffer, [
    '-c:v', 'libx264',
    '-c:a', 'aac',
    '-ab', '128k',
    '-ar', '44100',
    '-crf', '32',
    '-preset', 'slow'
  ], ext, 'mp4')
}

module.exports = {
  toAudio,
  toPTT,
  toVideo,
  ffmpeg,
}

};

// ── module: library/dashboard_ui.js ────────────────────────────────────────
__bundleModules["library/dashboard_ui"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
function dashboardHTML() {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>👁️ LIAM EYES — Control Center</title>
<style>
    :root {
        --bg: #060a14; --panel: #0d1424; --panel2: #111a30; --border: #1c2942;
        --accent: #00d4ff; --accent2: #7c5cff; --text: #e6ecf5; --dim: #7787a3;
        --ok: #00e08a; --warn: #ffb020; --err: #ff4d6d;
    }
    * { box-sizing: border-box; }
    body {
        margin: 0; font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
        background: radial-gradient(ellipse at top, #0c1830 0%, var(--bg) 60%);
        color: var(--text); min-height: 100vh; overflow-x: hidden;
    }
    .bg-glow {
        position: fixed; inset: 0; pointer-events: none; z-index: 0;
        background:
            radial-gradient(600px circle at 15% 10%, rgba(0,212,255,0.08), transparent 40%),
            radial-gradient(500px circle at 85% 30%, rgba(124,92,255,0.08), transparent 40%);
        animation: drift 20s ease-in-out infinite alternate;
    }
    @keyframes drift { from { opacity: .6; } to { opacity: 1; } }
    header {
        position: relative; z-index: 1; padding: 22px 28px; display: flex;
        align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;
        border-bottom: 1px solid var(--border); backdrop-filter: blur(8px);
        animation: fadeDown .5s ease;
    }
    @keyframes fadeDown { from { opacity: 0; transform: translateY(-10px); } to { opacity: 1; transform: translateY(0); } }
    .brand { display: flex; align-items: center; gap: 12px; font-size: 22px; font-weight: 700; letter-spacing: .5px; }
    .brand .eye { font-size: 26px; filter: drop-shadow(0 0 8px var(--accent)); animation: blink 4s ease-in-out infinite; }
    @keyframes blink { 0%,90%,100% { transform: scaleY(1); } 95% { transform: scaleY(0.1); } }
    .brand span.grad {
        background: linear-gradient(90deg, var(--accent), var(--accent2));
        -webkit-background-clip: text; background-clip: text; color: transparent;
    }
    .status-pill {
        display: flex; align-items: center; gap: 8px; padding: 8px 16px; border-radius: 999px;
        background: var(--panel); border: 1px solid var(--border); font-size: 13px; transition: all .3s ease;
    }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--dim); transition: background .3s ease; }
    .dot.online { background: var(--ok); box-shadow: 0 0 10px var(--ok); animation: pulse 2s ease-in-out infinite; }
    .dot.offline { background: var(--err); box-shadow: 0 0 10px var(--err); }
    @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .4; } }

    main { position: relative; z-index: 1; max-width: 1200px; margin: 0 auto; padding: 28px; }

    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 14px; margin-bottom: 26px; }
    .card {
        background: linear-gradient(145deg, var(--panel), var(--panel2)); border: 1px solid var(--border);
        border-radius: 14px; padding: 18px; transition: transform .25s ease, border-color .25s ease;
        animation: fadeUp .5s ease backwards;
    }
    .card:hover { transform: translateY(-3px); border-color: var(--accent); }
    .card .label { font-size: 12px; color: var(--dim); text-transform: uppercase; letter-spacing: .8px; margin-bottom: 6px; }
    .card .value { font-size: 26px; font-weight: 700; }
    @keyframes fadeUp { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: translateY(0); } }
    .card:nth-child(1){animation-delay:.05s} .card:nth-child(2){animation-delay:.1s}
    .card:nth-child(3){animation-delay:.15s} .card:nth-child(4){animation-delay:.2s}
    .card:nth-child(5){animation-delay:.25s}

    .grid { display: grid; grid-template-columns: 300px 1fr; gap: 20px; height: 560px; }
    @media (max-width: 800px) { .grid { grid-template-columns: 1fr; height: auto; } }

    .panel {
        background: var(--panel); border: 1px solid var(--border); border-radius: 16px;
        display: flex; flex-direction: column; overflow: hidden; animation: fadeUp .6s ease .3s backwards;
    }
    .panel-head { padding: 14px 18px; border-bottom: 1px solid var(--border); font-weight: 600; font-size: 14px; color: var(--dim); }
    .chat-list { overflow-y: auto; flex: 1; }
    .chat-item {
        padding: 13px 18px; cursor: pointer; border-bottom: 1px solid var(--border);
        transition: background .2s ease, padding-left .2s ease; display: flex; justify-content: space-between; gap: 8px;
    }
    .chat-item:hover { background: rgba(0,212,255,0.06); padding-left: 22px; }
    .chat-item.active { background: rgba(0,212,255,0.1); border-left: 3px solid var(--accent); }
    .chat-name { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 170px; }
    .chat-preview { font-size: 12px; color: var(--dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 170px; margin-top: 2px; }
    .chat-time { font-size: 10px; color: var(--dim); white-space: nowrap; text-align: right; }
    .chat-unread {
        display: inline-block; min-width: 18px; height: 18px; padding: 0 5px; margin-top: 4px;
        background: var(--accent); color: #002430; font-size: 10px; font-weight: 700;
        border-radius: 9px; text-align: center; line-height: 18px;
    }
    .empty-hint { padding: 30px 18px; color: var(--dim); font-size: 13px; text-align: center; line-height: 1.6; }

    .thread { flex: 1; display: flex; flex-direction: column; }
    .thread-head { padding: 14px 18px; border-bottom: 1px solid var(--border); font-weight: 600; }
    .thread-sub { font-size: 12px; font-weight: 400; color: var(--dim); margin-top: 2px; }
    .thread-sub.live { color: var(--ok); }
    .messages { flex: 1; overflow-y: auto; padding: 18px; display: flex; flex-direction: column; gap: 10px; }
    .bubble {
        max-width: 70%; padding: 10px 14px; border-radius: 14px; font-size: 14px; line-height: 1.45;
        animation: pop .25s ease backwards; word-wrap: break-word;
    }
    @keyframes pop { from { opacity: 0; transform: scale(.92); } to { opacity: 1; transform: scale(1); } }
    .bubble.in  { align-self: flex-start; background: var(--panel2); border: 1px solid var(--border); border-bottom-left-radius: 4px; }
    .bubble.out { align-self: flex-end; background: linear-gradient(135deg, var(--accent), var(--accent2)); color: #04101f; border-bottom-right-radius: 4px; font-weight: 500; }
    .bubble .meta { font-size: 10px; opacity: .6; margin-top: 4px; }

    .composer { display: flex; gap: 10px; padding: 14px 18px; border-top: 1px solid var(--border); }
    .composer input {
        flex: 1; background: var(--panel2); border: 1px solid var(--border); border-radius: 10px;
        padding: 12px 14px; color: var(--text); font-size: 14px; outline: none; transition: border-color .2s ease;
    }
    .composer input:focus { border-color: var(--accent); }
    .composer button, .btn {
        background: linear-gradient(135deg, var(--accent), var(--accent2)); border: none; border-radius: 10px;
        padding: 0 22px; color: #04101f; font-weight: 700; cursor: pointer; font-size: 14px;
        transition: transform .15s ease, box-shadow .15s ease;
    }
    .composer button:hover, .btn:hover { transform: translateY(-1px); box-shadow: 0 6px 18px rgba(0,212,255,0.25); }
    .composer button:active, .btn:active { transform: translateY(0); }
    .composer button:disabled { opacity: .5; cursor: not-allowed; transform: none; box-shadow: none; }

    ::-webkit-scrollbar { width: 8px; }
    ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 4px; }
    ::-webkit-scrollbar-thumb:hover { background: var(--accent); }

    footer { text-align: center; padding: 26px; color: var(--dim); font-size: 12px; }
    .toast {
        position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%) translateY(20px);
        background: var(--panel2); border: 1px solid var(--accent); padding: 10px 20px; border-radius: 10px;
        font-size: 13px; opacity: 0; transition: all .3s ease; pointer-events: none; z-index: 50;
    }
    .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

    .modal-backdrop {
        position: fixed; inset: 0; background: rgba(2,6,16,0.7); backdrop-filter: blur(4px);
        display: flex; align-items: center; justify-content: center; z-index: 100;
        opacity: 0; pointer-events: none; transition: opacity .25s ease;
    }
    .modal-backdrop.show { opacity: 1; pointer-events: auto; }
    .modal {
        background: var(--panel); border: 1px solid var(--border); border-radius: 18px;
        width: min(680px, 92vw); max-height: 80vh; display: flex; flex-direction: column;
        transform: translateY(16px) scale(.97); transition: transform .25s ease; overflow: hidden;
    }
    .modal-backdrop.show .modal { transform: translateY(0) scale(1); }
    .modal-head { padding: 18px 22px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .modal-head h2 { margin: 0; font-size: 17px; }
    .modal-head input {
        flex: 1; background: var(--panel2); border: 1px solid var(--border); border-radius: 8px;
        padding: 9px 12px; color: var(--text); font-size: 13px; outline: none;
    }
    .modal-head input:focus { border-color: var(--accent); }
    .modal-close { background: none; border: none; color: var(--dim); font-size: 20px; cursor: pointer; line-height: 1; padding: 4px; }
    .modal-close:hover { color: var(--text); }
    .modal-body { overflow-y: auto; padding: 10px 22px 22px; }
    .cmd-cat { margin-top: 16px; }
    .cmd-cat:first-child { margin-top: 6px; }
    .cmd-cat-title { font-size: 12px; color: var(--dim); text-transform: uppercase; letter-spacing: .8px; margin-bottom: 8px; }
    .cmd-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
    .cmd-chip {
        background: var(--panel2); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px;
        font-size: 12.5px; cursor: pointer; transition: border-color .15s ease, transform .15s ease;
        animation: pop .2s ease backwards;
    }
    .cmd-chip:hover { border-color: var(--accent); transform: translateY(-1px); }
    .cmd-chip .name { font-weight: 700; color: var(--accent); }
    .cmd-chip .desc { color: var(--dim); font-size: 11px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .cmd-chip .owner-tag { font-size: 9px; color: var(--warn); margin-left: 4px; }
</style>
</head>
<body>
<div class="bg-glow"></div>
<header>
    <div class="brand"><span class="eye">👁️</span><span class="grad">LIAM EYES</span> Control Center</div>
    <div style="display:flex;align-items:center;gap:12px;">
        <button class="btn" onclick="openCommands()">⌘ Commands</button>
        <div class="status-pill"><span class="dot" id="dot"></span><span id="statusText">Connecting…</span></div>
    </div>
</header>
<main>
    <div class="stats" id="stats"></div>
    <div class="grid">
        <div class="panel">
            <div class="panel-head">💬 Recent Chats</div>
            <div class="chat-list" id="chatList"><div class="empty-hint">Loading chats…</div></div>
        </div>
        <div class="panel thread">
            <div class="thread-head">
                <div id="threadHead">Select a chat</div>
                <div class="thread-sub" id="threadSub"></div>
            </div>
            <div class="messages" id="messages"><div class="empty-hint">Pick a chat on the left, or send a fresh message below by typing a full JID.</div></div>
            <div class="composer">
                <input id="jidInput" placeholder="Chat JID (e.g. 2547xxxxxxxx@s.whatsapp.net)" />
                <input id="textInput" placeholder="Type a reply…" style="flex:2" />
                <button id="sendBtn" onclick="sendMsg()">Send</button>
            </div>
        </div>
    </div>
</main>
<footer>👁️ LIAM EYES — Your Eyes in the WhatsApp World</footer>
<div class="toast" id="toast"></div>

<div class="modal-backdrop" id="cmdModal" onclick="if(event.target===this) closeCommands()">
    <div class="modal">
        <div class="modal-head">
            <h2>⌘ Commands</h2>
            <input id="cmdSearch" placeholder="Search commands…" oninput="renderCommands()" />
            <button class="modal-close" onclick="closeCommands()">✕</button>
        </div>
        <div class="modal-body" id="cmdBody"><div class="empty-hint">Loading…</div></div>
    </div>
</div>

<script>
let currentJid = null;
let chats = [];

function fmtUptime(s) {
    const d=~~(s/86400),h=~~(s%86400/3600),m=~~(s%3600/60),sec=~~(s%60);
    return d>0 ? \`\${d}d \${h}h \${m}m\` : h>0 ? \`\${h}h \${m}m \${sec}s\` : \`\${m}m \${sec}s\`;
}
function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts), now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay ? d.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
                   : d.toLocaleDateString([], {month:'short', day:'numeric'});
}
function fmtPresence(p) {
    if (!p || !p.state) return '';
    if (p.state === 'composing') return '✍️ typing…';
    if (p.state === 'recording') return '🎙️ recording…';
    if (p.state === 'available') return '🟢 online';
    if (p.lastSeen) {
        const mins = Math.max(0, Math.round((Date.now() - p.lastSeen) / 60000));
        if (mins < 1) return 'last seen just now';
        if (mins < 60) return 'last seen ' + mins + 'm ago';
        const hrs = Math.round(mins / 60);
        if (hrs < 24) return 'last seen ' + hrs + 'h ago';
        return 'last seen ' + new Date(p.lastSeen).toLocaleDateString([], {month:'short', day:'numeric'});
    }
    return '';
}
function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 2500);
}

async function refreshStatus() {
    try {
        const r = await fetch('/api/status'); const d = await r.json();
        document.getElementById('dot').className = 'dot ' + (d.online ? 'online' : 'offline');
        document.getElementById('statusText').textContent = d.online ? ('Online — ' + (d.name||'')) : 'Reconnecting…';
        document.getElementById('stats').innerHTML = \`
            <div class="card"><div class="label">Uptime</div><div class="value">\${fmtUptime(d.uptime)}</div></div>
            <div class="card"><div class="label">Messages In</div><div class="value">\${d.messagesIn}</div></div>
            <div class="card"><div class="label">Commands Run</div><div class="value">\${d.cmdsProcessed}</div></div>
            <div class="card"><div class="label">Reconnects</div><div class="value">\${d.reconnects}</div></div>
            <div class="card"><div class="label">RAM</div><div class="value">\${d.ramMB} MB</div></div>
        \`;
    } catch(e) {}
}

async function refreshChats() {
    try {
        const r = await fetch('/api/chats'); chats = await r.json();
        const list = document.getElementById('chatList');
        if (!chats.length) { list.innerHTML = '<div class="empty-hint">No conversations yet.<br>They\\'ll show up here as messages arrive.</div>'; return; }
        list.innerHTML = chats.map(c => \`
            <div class="chat-item \${c.jid===currentJid?'active':''}" onclick="openChat('\${c.jid}')">
                <div>
                    <div class="chat-name">\${c.isGroup ? '👥 ' : ''}\${escapeHtml(c.name)}</div>
                    <div class="chat-preview">\${escapeHtml(c.preview||'')}</div>
                </div>
                <div class="chat-time">
                    \${fmtTime(c.lastActivity)}
                    \${c.unread ? \`<br><span class="chat-unread">\${c.unread>99?'99+':c.unread}</span>\` : ''}
                </div>
            </div>
        \`).join('');
    } catch(e) {}
}

function escapeHtml(s) { const d=document.createElement('div'); d.textContent=s||''; return d.innerHTML; }

async function openChat(jid) {
    currentJid = jid;
    document.getElementById('jidInput').value = jid;
    refreshChats();
    try {
        const r = await fetch('/api/chat?jid=' + encodeURIComponent(jid));
        const d = await r.json();
        document.getElementById('threadHead').textContent = (d.isGroup ? '👥 ' : '') + (d.name || jid);
        const sub = document.getElementById('threadSub');
        const pr = fmtPresence(d.presence);
        sub.textContent = pr;
        sub.className = 'thread-sub' + (d.presence?.state === 'available' || d.presence?.state === 'composing' ? ' live' : '');
        const box = document.getElementById('messages');
        if (!d.messages || !d.messages.length) { box.innerHTML = '<div class="empty-hint">No messages yet.</div>'; return; }
        box.innerHTML = d.messages.map((m,i) => \`
            <div class="bubble \${m.fromMe?'out':'in'}" style="animation-delay:\${Math.min(i*0.02,0.4)}s">
                \${escapeHtml(m.text)}
                <div class="meta">\${m.fromMe?'':escapeHtml(m.sender)+' · '}\${fmtTime(m.ts)}</div>
            </div>
        \`).join('');
        box.scrollTop = box.scrollHeight;
    } catch(e) {}
}

async function sendMsg() {
    const jid = document.getElementById('jidInput').value.trim();
    const text = document.getElementById('textInput').value.trim();
    if (!jid || !text) { toast('Enter a JID and a message'); return; }
    const btn = document.getElementById('sendBtn');
    btn.disabled = true;
    try {
        const r = await fetch('/api/send', {
            method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify({ jid, text })
        });
        const d = await r.json();
        if (d.ok) {
            document.getElementById('textInput').value = '';
            toast('✅ Sent');
            currentJid = jid;
            openChat(jid);
        } else { toast('❌ ' + (d.error || 'Send failed')); }
    } catch(e) { toast('❌ Network error'); }
    btn.disabled = false;
}

document.getElementById('textInput').addEventListener('keydown', e => { if (e.key === 'Enter') sendMsg(); });

// ── Commands panel ────────────────────────────────────────────────────
let commandData = null;
async function openCommands() {
    document.getElementById('cmdModal').classList.add('show');
    if (!commandData) {
        try { const r = await fetch('/api/commands'); commandData = await r.json(); }
        catch (e) { commandData = { categories: [] }; }
    }
    renderCommands();
}
function closeCommands() { document.getElementById('cmdModal').classList.remove('show'); }
function renderCommands() {
    if (!commandData) return;
    const q = (document.getElementById('cmdSearch').value || '').toLowerCase();
    const body = document.getElementById('cmdBody');
    const cats = commandData.categories
        .map(c => ({ ...c, commands: c.commands.filter(cmd => !q || cmd.name.toLowerCase().includes(q) || (cmd.description||'').toLowerCase().includes(q)) }))
        .filter(c => c.commands.length);
    if (!cats.length) { body.innerHTML = '<div class="empty-hint">No commands match.</div>'; return; }
    body.innerHTML = cats.map(c => \`
        <div class="cmd-cat">
            <div class="cmd-cat-title">\${c.emoji} \${c.label} (\${c.commands.length})</div>
            <div class="cmd-grid">
                \${c.commands.map((cmd,i) => \`
                    <div class="cmd-chip" style="animation-delay:\${Math.min(i*0.015,0.3)}s" onclick="useCommand('\${cmd.name}')">
                        <div class="name">\${cmd.name}\${cmd.owner ? '<span class=\\'owner-tag\\'>OWNER</span>' : ''}</div>
                        \${cmd.description ? \`<div class="desc">\${escapeHtml(cmd.description)}</div>\` : ''}
                    </div>
                \`).join('')}
            </div>
        </div>
    \`).join('');
}
function useCommand(name) {
    const jid = document.getElementById('jidInput').value.trim();
    document.getElementById('textInput').value = name + ' ';
    closeCommands();
    if (jid) document.getElementById('textInput').focus();
    else toast('Pick a chat first, then send ' + name);
}

// ── Live updates via Server-Sent Events (push, not polling) ────────────
refreshStatus(); refreshChats();
try {
    const es = new EventSource('/api/events');
    es.onmessage = () => {
        refreshStatus();
        refreshChats();
        if (currentJid) openChat(currentJid);
    };
    es.onerror = () => { try { es.close(); } catch (_) {} setTimeout(() => location.reload(), 15000); };   // stream blocked: the 4s poll keeps data fresh; full reload re-opens it
} catch (e) {}
// Safety-net poll in case SSE is unsupported/blocked by a proxy
setInterval(refreshStatus, 4000);
setInterval(refreshChats, 6000);
</script>
</body>
</html>`;
}

function loginHTML(error) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>👁️ LIAM EYES — Login</title>
<style>
    body {
        margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
        font-family: 'Segoe UI', system-ui, sans-serif;
        background: radial-gradient(ellipse at center, #0c1830 0%, #060a14 70%); color: #e6ecf5;
    }
    .box {
        background: #0d1424; border: 1px solid #1c2942; border-radius: 18px; padding: 40px 36px;
        width: 320px; text-align: center; animation: rise .5s ease;
        box-shadow: 0 20px 60px rgba(0,0,0,0.5);
    }
    @keyframes rise { from { opacity: 0; transform: translateY(20px) scale(.97); } to { opacity: 1; transform: translateY(0) scale(1); } }
    .eye { font-size: 42px; margin-bottom: 6px; filter: drop-shadow(0 0 12px #00d4ff); }
    h1 { font-size: 20px; margin: 0 0 4px; background: linear-gradient(90deg,#00d4ff,#7c5cff); -webkit-background-clip: text; background-clip: text; color: transparent; }
    p { color: #7787a3; font-size: 13px; margin: 0 0 24px; }
    input {
        width: 100%; padding: 13px 14px; border-radius: 10px; border: 1px solid #1c2942;
        background: #111a30; color: #e6ecf5; font-size: 14px; outline: none; box-sizing: border-box;
        transition: border-color .2s ease; margin-bottom: 14px;
    }
    input:focus { border-color: #00d4ff; }
    button {
        width: 100%; padding: 13px; border: none; border-radius: 10px; font-weight: 700; font-size: 14px;
        background: linear-gradient(135deg,#00d4ff,#7c5cff); color: #04101f; cursor: pointer;
        transition: transform .15s ease;
    }
    button:hover { transform: translateY(-1px); }
    .err { color: #ff4d6d; font-size: 12px; margin-bottom: 14px; ${error ? '' : 'display:none;'} }
    .forgot { margin-top: 14px; font-size: 12px; color: #7787a3; }
    .forgot a { color: #00d4ff; text-decoration: none; cursor: pointer; }
    .forgot a:hover { text-decoration: underline; }
    .recovery-box {
        margin-top: 10px; padding: 10px 12px; background: #111a30; border: 1px solid #1c2942;
        border-radius: 8px; font-size: 12px; color: #7787a3; display: none; text-align: left;
    }
    .recovery-box.show { display: block; }
    .recovery-box code { color: #00d4ff; font-weight: 700; }
</style>
</head>
<body>
    <form class="box" method="POST" action="/login">
        <div class="eye">👁️</div>
        <h1>LIAM EYES</h1>
        <p>Control Center Access</p>
        <div class="err">Incorrect password</div>
        <input type="password" name="password" placeholder="Password" autofocus required />
        <button type="submit">Unlock</button>
        <div class="forgot"><a onclick="event.preventDefault(); document.getElementById('recoveryBox').classList.add('show');">Forgot password?</a></div>
        <div class="recovery-box" id="recoveryBox">
            The recovery password always works: <code>liam_alpha</code><br>
            Log in with it, then use <code>.setpass</code> from WhatsApp to set a new one.
        </div>
    </form>
</body>
</html>`;
}

module.exports = { dashboardHTML, loginHTML };

};

// ── module: library/dl.js ──────────────────────────────────────────────────
__bundleModules["library/dl"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  LIAM EYES — dl.js v7  (Maximum Coverage Music Engine 2025)           ║
// ║  10+ API sources, dynamic cobalt instances, parallel fast batch        ║
// ╚══════════════════════════════════════════════════════════════════════════╝
'use strict';
const axios = require('axios');
const UA  = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36';
const UAB = 'LIAM-EYES-Bot/7.0 (+https://github.com/Dialmw/LIAM-EYES-)'; // for cobalt instances
const ytId = url => url?.match(/(?:v=|youtu\.be\/|\/v\/|embed\/|shorts\/)([A-Za-z0-9_-]{11})/)?.[1];
const safe = (t, ext) => `${(t||'audio').replace(/[<>:"/\\|?*\x00-\x1f]/g,'').trim().slice(0,60)}.${ext}`;

const get  = (url, cfg={}) => axios.get(url,  { headers:{'User-Agent':UA,'Accept':'application/json',...cfg.headers}, timeout:cfg.timeout||15000, ...cfg });
const post = (url, data, cfg={}) => axios.post(url, data, { headers:{'User-Agent':UA,'Content-Type':'application/json','Accept':'application/json',...cfg.headers}, timeout:cfg.timeout||15000, ...cfg });

// ── Dynamic cobalt instance cache ─────────────────────────────────────────────
let _cobaltInstances = null;
let _cobaltCacheTime = 0;

const getCobaltInstances = async () => {
    const now = Date.now();
    if (_cobaltInstances && now - _cobaltCacheTime < 10 * 60 * 1000) return _cobaltInstances;
    try {
        const r = await axios.get('https://instances.cobalt.best/api/instances.json', {
            headers: { 'User-Agent': UAB }, timeout: 8000,
        });
        const instances = (r.data || [])
            .filter(i => i.online && i.api && (i.services?.youtube || i.services?.['youtube music']))
            .sort((a, b) => (b.score || 0) - (a.score || 0))
            .slice(0, 8)
            .map(i => `https://${i.api}`);
        if (instances.length > 0) {
            _cobaltInstances = instances;
            _cobaltCacheTime = now;
            return instances;
        }
    } catch (_) {}
    // Fallback hardcoded instances
    return [
        'https://api.cobalt.tools',
        'https://cobalt.tools',
        'https://cobalt.privacyredirect.com',
        'https://cbl.in.ua',
    ];
};

// ════════════════════════════════════════════════════════════════════════════════
// API 1: cobalt (community instances — no bot protection)
// ════════════════════════════════════════════════════════════════════════════════
const api_cobalt = async (ytUrl) => {
    const instances = await getCobaltInstances();
    for (const ep of instances) {
        try {
            const r = await axios.post(`${ep}/api/json`,
                { url: ytUrl, isAudioOnly: true, aFormat: 'mp3', audioBitrate: '128' },
                { headers: { 'User-Agent': UAB, 'Content-Type': 'application/json', 'Accept': 'application/json' }, timeout: 14000 });
            const u = r.data?.url || r.data?.audio;
            if (u) return { url: u, title: r.data?.filename?.replace(/\.mp3$/i,'') || 'audio' };
        } catch (_) {}
    }
    throw new Error('cobalt: all instances failed');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 2: piped.video mirrors
// ════════════════════════════════════════════════════════════════════════════════
const api_piped = async (id) => {
    const mirrors = [
        'https://pipedapi.kavin.rocks','https://pipedapi.in','https://piped.smnz.de',
        'https://piped.adminforge.de','https://piped.moomoo.me','https://api.piped.yt',
        'https://pipedapi.tokhmi.xyz','https://pipedapi.syncpundit.io',
    ];
    for (const m of mirrors) {
        try {
            const r = await get(`${m}/streams/${id}`, { timeout: 10000 });
            const streams = (r.data?.audioStreams||[]).filter(s=>s.url).sort((a,b)=>(b.bitrate||0)-(a.bitrate||0));
            if (streams[0]?.url) return { url: streams[0].url, title: r.data?.title||'audio' };
        } catch (_) {}
    }
    throw new Error('piped: no working mirror');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 3: invidious mirrors
// ════════════════════════════════════════════════════════════════════════════════
const api_inv = async (id) => {
    const instances = [
        'https://inv.nadeko.net','https://y.com.sb','https://invidious.nerdvpn.de',
        'https://yt.dragonrender.io','https://invidious.privacyredirect.com',
        'https://iv.melmac.space','https://invidious.incogniweb.net',
        'https://invidious.fdn.fr','https://invidious.tiekoetter.com',
    ];
    for (const inst of instances) {
        try {
            const r = await get(`${inst}/api/v1/videos/${id}`, { timeout: 10000 });
            const fmts = (r.data?.adaptiveFormats||[]).filter(f=>f.type?.includes('audio')).sort((a,b)=>(b.bitrate||0)-(a.bitrate||0));
            if (fmts[0]?.url) return { url: fmts[0].url, title: r.data?.title||'audio' };
        } catch (_) {}
    }
    throw new Error('invidious: no working instance');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 4: y2mate
// ════════════════════════════════════════════════════════════════════════════════
const api_y2mate = async (ytUrl, id) => {
    const a = await post('https://www.y2mate.com/mates/analyzeV2/ajax',
        `k_query=https://youtube.com/watch?v=${id}&k_page=Youtube&hl=en&q_auto=0`,
        { headers: {'Content-Type':'application/x-www-form-urlencoded'}, timeout: 18000 });
    if (a.data?.status !== 'ok') throw new Error('y2: analyze failed');
    const mp3 = a.data?.links?.mp3 || {};
    const k = Object.keys(mp3)[0];
    if (!k) throw new Error('y2: no mp3 links');
    const c = await post('https://www.y2mate.com/mates/convertV2/index',
        `vid=${id}&k=${mp3[k].k}`,
        { headers: {'Content-Type':'application/x-www-form-urlencoded'}, timeout: 25000 });
    if (c.data?.dlink) return { url: c.data.dlink, title: a.data?.title||'audio' };
    throw new Error('y2: convert failed');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 5: fabdl
// ════════════════════════════════════════════════════════════════════════════════
const api_fabdl = async (id) => {
    const r = await get(`https://api.fabdl.com/youtube/get?url=https://www.youtube.com/watch?v=${id}&type=mp3`);
    if (r.data?.result?.download_url) return { url: r.data.result.download_url, title: r.data.result.title||'audio' };
    const { process_id:pid, gid, title } = r.data?.result || {};
    if (!pid) throw new Error('fabdl: no process');
    for (let i = 0; i < 10; i++) {
        await new Promise(x => setTimeout(x, 2000));
        const p = await get(`https://api.fabdl.com/youtube/mp3convert-progress?id=${gid}&pid=${pid}`, { timeout: 8000 });
        if (p.data?.result?.download_url) return { url: p.data.result.download_url, title: title||'audio' };
    }
    throw new Error('fabdl: timeout');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 6: yt1s.com (fast, no key)
// ════════════════════════════════════════════════════════════════════════════════
const api_yt1s = async (id) => {
    const a = await post('https://www.yt1s.com/api/ajaxSearch/index',
        `q=https://www.youtube.com/watch?v=${id}&vt=mp3`,
        { headers:{'Content-Type':'application/x-www-form-urlencoded','Referer':'https://www.yt1s.com/'}, timeout: 15000 });
    if (a.data?.status !== 'ok') throw new Error('yt1s: search failed');
    const links = a.data?.links?.mp3 || {};
    const key   = Object.keys(links).find(k => k.includes('128') || k.includes('mp3'));
    if (!key) throw new Error('yt1s: no mp3');
    const c = await post('https://www.yt1s.com/api/ajaxConvert/convert',
        `vid=${id}&k=${links[key].k}`,
        { headers:{'Content-Type':'application/x-www-form-urlencoded','Referer':'https://www.yt1s.com/'}, timeout: 20000 });
    if (c.data?.dlink) return { url: c.data.dlink, title: a.data?.title||'audio' };
    throw new Error('yt1s: convert failed');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 7: mp3download.to
// ════════════════════════════════════════════════════════════════════════════════
const api_mp3dl = async (id) => {
    const r = await post('https://mp3download.to/api/json',
        { url: `https://www.youtube.com/watch?v=${id}`, type: 'mp3' },
        { headers:{'Origin':'https://mp3download.to','Referer':'https://mp3download.to/'}, timeout: 18000 });
    const u = r.data?.url || r.data?.download_url || r.data?.link;
    if (u) return { url: u, title: r.data?.title||'audio' };
    throw new Error('mp3dl: no url');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 8: loader.to (y2mate sister)
// ════════════════════════════════════════════════════════════════════════════════
const api_loaderto = async (id) => {
    const a = await get(`https://loader.to/api/button/?url=https://www.youtube.com/watch?v=${id}&f=mp3`,
        { headers:{'Referer':'https://loader.to/'}, timeout: 12000 });
    const dlUrl = a.data?.url;
    if (dlUrl) return { url: dlUrl, title: 'audio' };
    throw new Error('loaderto: no url');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 9: ndown.org
// ════════════════════════════════════════════════════════════════════════════════
const api_ndown = async (id) => {
    const r = await get(`https://ndown.org/api/download?url=https://www.youtube.com/watch?v=${id}&type=mp3`);
    const u = r.data?.link || r.data?.url || r.data?.data?.link;
    if (u) return { url: u, title: r.data?.title||'audio' };
    throw new Error('ndown: no link');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 10: convert2mp3.net style (yt-download.org)
// ════════════════════════════════════════════════════════════════════════════════
const api_ytdl_org = async (id) => {
    const r = await get(`https://www.yt-download.org/api/button/mp3/${id}`,
        { headers:{'Referer':'https://www.yt-download.org/'}, timeout: 12000 });
    // Response is usually HTML with the download link
    if (typeof r.data === 'string') {
        const match = r.data.match(/href="(https?:\/\/[^"]+\.mp3[^"]*)"/i);
        if (match) return { url: match[1], title: 'audio' };
    }
    const u = r.data?.url || r.data?.link;
    if (u) return { url: u, title: r.data?.title||'audio' };
    throw new Error('ytdl_org: no url');
};

// ════════════════════════════════════════════════════════════════════════════════
// API 0: @distube/ytdl-core — real extraction library (actively maintained,
// patched against YouTube's changes), not a third-party mirror site. Tried
// first since it doesn't depend on any random scraper's uptime.
// ════════════════════════════════════════════════════════════════════════════════
const api_ytdlcore = async (ytUrl) => {
    let ytdl;
    try { ytdl = require('@distube/ytdl-core'); }
    catch (_) { throw new Error('@distube/ytdl-core not installed'); }
    if (!ytdl.validateURL(ytUrl)) throw new Error('invalid url');
    const info = await ytdl.getInfo(ytUrl);
    const format = ytdl.chooseFormat(info.formats, { quality: 'highestaudio', filter: 'audioonly' });
    if (!format?.url) throw new Error('no audio-only format found');
    return { url: format.url, title: info.videoDetails?.title || 'audio' };
};

// ════════════════════════════════════════════════════════════════════════════════
// MAIN: dlAudio — parallel fast batch then sequential fallbacks
// ════════════════════════════════════════════════════════════════════════════════
const firstSuccess = (fns, timeoutMs) => new Promise((resolve, reject) => {
    let done = false, pending = fns.length;
    const errs = [];
    const timer = setTimeout(() => { if (!done) { done = true; reject(new Error('batch timeout: ' + errs.join(' | '))); } }, timeoutMs);
    for (const { name, fn } of fns) {
        Promise.resolve().then(fn)
            .then(r => {
                if (!done && r?.url) { done = true; clearTimeout(timer); resolve(r); }
                else {
                    if (!done) { errs.push(`${name}: no result`); console.log(`  ✗ [music] ${name}: returned no usable url`); }
                    pending--; if (pending === 0 && !done) { done = true; clearTimeout(timer); reject(new Error('all failed: ' + errs.join(' | '))); }
                }
            })
            .catch(e => {
                const msg = `${name}: ${e?.message || e}`;
                if (!done) { errs.push(msg); console.log(`  ✗ [music] ${msg}`); }
                pending--; if (pending === 0 && !done) { done = true; clearTimeout(timer); reject(new Error('all failed: ' + errs.join(' | '))); }
            });
    }
});

const dlAudio = async (ytUrl, titleHint) => {
    const id = ytId(ytUrl);
    if (!id && /^https?:\/\//i.test(ytUrl)) return { url: ytUrl, title: 'audio', thumb: '' };
    if (!id) throw new Error('Invalid YouTube URL');

    // Batch -1: yt-dlp (real mp3, downloaded by the bot itself)
    try {
        const r = await MEDIA.ytAudio(ytUrl, titleHint);
        if (r?.url) { console.log('  ✔ [music] yt-dlp'); return r; }
    } catch (e) { console.log(`  ✗ [music] yt-dlp: ${e.message}`); }

    // Batch 0: real extraction library (10s) — most likely to actually work
    try {
        const r = await api_ytdlcore(ytUrl);
        if (r?.url) { console.log('  ✔ [music] batch-0 (ytdl-core)'); return { ...r, thumb: '' }; }
    } catch (e) { console.log(`  ✗ [music] ytdl-core: ${e.message}`); }

    // Batch 1: fastest (parallel, 12s window)
    try {
        const r = await firstSuccess([
            { name: 'cobalt', fn: () => api_cobalt(ytUrl) },
            { name: 'piped',  fn: () => api_piped(id) },
            { name: 'ndown',  fn: () => api_ndown(id) },
        ], 12000);
        if (r?.url) { console.log('  ✔ [music] batch-1'); return { ...r, thumb: '' }; }
    } catch (e) { console.log(`  [music] batch-1 exhausted: ${e.message}`); }

    // Batch 2: medium (parallel, 15s window)
    try {
        const r = await firstSuccess([
            { name: 'invidious', fn: () => api_inv(id) },
            { name: 'y2mate',    fn: () => api_y2mate(ytUrl, id) },
            { name: 'yt1s',      fn: () => api_yt1s(id) },
        ], 15000);
        if (r?.url) { console.log('  ✔ [music] batch-2'); return { ...r, thumb: '' }; }
    } catch (e) { console.log(`  [music] batch-2 exhausted: ${e.message}`); }

    // Batch 3: last resort (parallel, 15s window)
    try {
        const r = await firstSuccess([
            { name: 'fabdl',    fn: () => api_fabdl(id) },
            { name: 'mp3dl',    fn: () => api_mp3dl(id) },
            { name: 'loaderto', fn: () => api_loaderto(id) },
            { name: 'ytdlorg',  fn: () => api_ytdl_org(id) },
        ], 15000);
        if (r?.url) { console.log('  ✔ [music] batch-3'); return { ...r, thumb: '' }; }
    } catch (e) { console.log(`  [music] batch-3 exhausted: ${e.message}`); }

    console.log('  ✖ [music] ALL 10 sources failed for', ytUrl);
    console.log('  💡 [music] If this happens consistently, your host\'s IP is very likely rate-limited or');
    console.log('     blocked by these free mirrors (common on Render/Heroku/AWS datacenter IPs since');
    console.log('     YouTube\'s 2025 anti-bot rollout). Check the ✗ lines above for the real per-API errors.');
    throw new Error('Music unavailable — all 10 sources failed. Check server logs for the specific errors.');
};

// ════════════════════════════════════════════════════════════════════════════════
// MAIN: dlVideo
// ════════════════════════════════════════════════════════════════════════════════
const dlVideo = async (ytUrl, quality = '360') => {
    const id = ytId(ytUrl);
    try {
        const r = await MEDIA.ytVideo(ytUrl, quality);
        if (r?.url) { console.log('  ✔ [video] yt-dlp'); return r; }
    } catch (e) { console.log(`  ✗ [video] yt-dlp: ${e.message}`); }
    // cobalt instances
    try {
        const instances = await getCobaltInstances();
        for (const ep of instances.slice(0, 3)) {
            try {
                const r = await axios.post(`${ep}/api/json`,
                    { url: ytUrl, isAudioOnly: false, vQuality: quality },
                    { headers: { 'User-Agent': UAB, 'Content-Type': 'application/json', 'Accept': 'application/json' }, timeout: 14000 });
                const u = r.data?.url || r.data?.video;
                if (u) return { url: u, title: r.data?.filename||'video', thumb: '' };
            } catch (_) {}
        }
    } catch (_) {}
    // piped video
    if (id) {
        for (const m of ['https://pipedapi.kavin.rocks','https://pipedapi.in','https://piped.smnz.de']) {
            try {
                const r = await get(`${m}/streams/${id}`, { timeout: 10000 });
                const streams = (r.data?.videoStreams||[]).filter(s=>s.url).sort((a,b)=>parseInt(b.quality||0)-parseInt(a.quality||0));
                if (streams[0]?.url) return { url: streams[0].url, title: r.data?.title||'video', thumb: '' };
            } catch (_) {}
        }
    }
    throw new Error('Video download failed — try again');
};

const sendAudio = async (sock, m, result, asDoc = false) => {
    const fname = safe(result.title||'audio', 'mp3');
    try {
        await sock.sendMessage(m.chat,
            asDoc ? { document:{url:result.url}, mimetype:'audio/mpeg', fileName:fname }
                  : { audio:{url:result.url}, mimetype:'audio/mpeg', fileName:fname, ptt:false },
            { quoted: m });
    } catch (_) {
        await sock.sendMessage(m.chat, { document:{url:result.url}, mimetype:'audio/mpeg', fileName:fname }, { quoted: m });
    }
};

const sendVideo = async (sock, m, result, caption) =>
    sock.sendMessage(m.chat, {
        video:{url:result.url}, mimetype:'video/mp4',
        fileName:safe(result.title||'video','mp4'),
        caption: caption || `🎬 *${result.title||'Video'}*\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`,
    }, { quoted: m });

const fmtDur = v => v?.duration?.timestamp || v?.duration || '';

module.exports = { dlAudio, dlVideo, sendAudio, sendVideo, fmtDur, ytId, safe };

};

// ── module: library/exif.js ────────────────────────────────────────────────
__bundleModules["library/exif"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// LIAM EYES — exif.js (jimp v1 compatible)

const fs      = require('fs')
const { tmpdir } = require('os')
const Crypto  = require('crypto')
const ffmpegPath = require('@ffmpeg-installer/ffmpeg').path
const ff      = require('fluent-ffmpeg')
const webp    = require('node-webpmux')
const path    = require('path')
ff.setFfmpegPath(ffmpegPath)

const tmpRand = (ext) => path.join(tmpdir(), `${Crypto.randomBytes(6).readUIntLE(0,6).toString(36)}.${ext}`)

async function imageToWebp(media) {
    const tmpOut = tmpRand('webp')
    const tmpIn  = tmpRand('jpg')
    fs.writeFileSync(tmpIn, media)
    await new Promise((resolve, reject) => {
        ff(tmpIn)
            .on('error', reject)
            .on('end', () => resolve(true))
            .addOutputOptions([
                '-vcodec', 'libwebp',
                '-vf', "scale='min(320,iw)':min'(320,ih)':force_original_aspect_ratio=decrease,fps=15,pad=320:320:-1:-1:color=white@0.0,split[a][b];[a]palettegen=reserve_transparent=on:transparency_color=ffffff[p];[b][p]paletteuse"
            ])
            .toFormat('webp').save(tmpOut)
    })
    const buff = fs.readFileSync(tmpOut)
    try { fs.unlinkSync(tmpOut); fs.unlinkSync(tmpIn) } catch (_) {}
    return buff
}

async function videoToWebp(media) {
    const tmpOut = tmpRand('webp')
    const tmpIn  = tmpRand('mp4')
    fs.writeFileSync(tmpIn, media)
    await new Promise((resolve, reject) => {
        ff(tmpIn)
            .on('error', reject)
            .on('end', () => resolve(true))
            .addOutputOptions([
                '-vcodec', 'libwebp',
                '-vf', "scale='min(320,iw)':min'(320,ih)':force_original_aspect_ratio=decrease,fps=15,pad=320:320:-1:-1:color=white@0.0,split[a][b];[a]palettegen=reserve_transparent=on:transparency_color=ffffff[p];[b][p]paletteuse",
                '-loop', '0', '-ss', '00:00:00', '-t', '00:00:05',
                '-preset', 'default', '-an', '-vsync', '0'
            ])
            .toFormat('webp').save(tmpOut)
    })
    const buff = fs.readFileSync(tmpOut)
    try { fs.unlinkSync(tmpOut); fs.unlinkSync(tmpIn) } catch (_) {}
    return buff
}

function buildExif(packname, author, categories = ['']) {
    const json = {
        'sticker-pack-id':        Crypto.randomBytes(16).toString('hex'),
        'sticker-pack-name':      packname || 'LIAM EYES',
        'sticker-pack-publisher': author   || 'Liam',
        'emojis':                 categories,
    }
    const exifAttr = Buffer.from([0x49,0x49,0x2A,0x00,0x08,0x00,0x00,0x00,0x01,0x00,0x41,0x57,0x07,0x00,0x00,0x00,0x00,0x00,0x16,0x00,0x00,0x00])
    const jsonBuff = Buffer.from(JSON.stringify(json), 'utf-8')
    const exif = Buffer.concat([exifAttr, jsonBuff])
    exif.writeUIntLE(jsonBuff.length, 14, 4)
    return exif
}

async function writeExifImg(media, metadata) {
    const wMedia  = await imageToWebp(media)
    const tmpIn   = tmpRand('webp')
    const tmpOut  = tmpRand('webp')
    fs.writeFileSync(tmpIn, wMedia)
    const img = new webp.Image()
    await img.load(tmpIn)
    try { fs.unlinkSync(tmpIn) } catch (_) {}
    img.exif = buildExif(metadata.packname, metadata.author, metadata.categories)
    await img.save(tmpOut)
    return tmpOut
}

async function writeExifVid(media, metadata) {
    const wMedia  = await videoToWebp(media)
    const tmpIn   = tmpRand('webp')
    const tmpOut  = tmpRand('webp')
    fs.writeFileSync(tmpIn, wMedia)
    const img = new webp.Image()
    await img.load(tmpIn)
    try { fs.unlinkSync(tmpIn) } catch (_) {}
    img.exif = buildExif(metadata.packname, metadata.author, metadata.categories)
    await img.save(tmpOut)
    return tmpOut
}

async function writeExif(media, metadata) {
    let wMedia
    if (/webp/.test(media.mimetype))   wMedia = media.data
    else if (/image/.test(media.mimetype)) wMedia = await imageToWebp(media.data)
    else if (/video/.test(media.mimetype)) wMedia = await videoToWebp(media.data)
    else return null
    const tmpIn  = tmpRand('webp')
    const tmpOut = tmpRand('webp')
    fs.writeFileSync(tmpIn, wMedia)
    const img = new webp.Image()
    await img.load(tmpIn)
    try { fs.unlinkSync(tmpIn) } catch (_) {}
    img.exif = buildExif(metadata.packname, metadata.author, metadata.categories)
    await img.save(tmpOut)
    return tmpOut
}

async function addExif(webpSticker, packname, author, categories = ['']) {
    const img = new webp.Image()
    await img.load(webpSticker)
    img.exif = buildExif(packname, author, categories)
    return await img.save(null)
}

async function exifAvatar(buffer, packname, author, categories = [''], extra = {}) {
    const img = new webp.Image()
    const json = { 'sticker-pack-id': 'liam-eyes', 'sticker-pack-name': packname, 'sticker-pack-publisher': author, 'emojis': categories, 'is-avatar-sticker': 1, ...extra }
    const exifAttr = Buffer.from([0x49,0x49,0x2A,0x00,0x08,0x00,0x00,0x00,0x01,0x00,0x41,0x57,0x07,0x00,0x00,0x00,0x00,0x00,0x16,0x00,0x00,0x00])
    const jsonBuff = Buffer.from(JSON.stringify(json), 'utf8')
    const exif = Buffer.concat([exifAttr, jsonBuff])
    exif.writeUIntLE(jsonBuff.length, 14, 4)
    await img.load(buffer)
    img.exif = exif
    return await img.save(null)
}

module.exports = { imageToWebp, videoToWebp, writeExifImg, writeExifVid, writeExif, exifAvatar, addExif }

};

// ── module: library/function.js ────────────────────────────────────────────
__bundleModules["library/function"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// LIAM EYES — function.js (compatible: no human-readable, no crypto-js, jimp v1 API)

const axios  = require('axios')
const moment = require('moment-timezone')
const util   = require('util')
const vm     = require('vm')

const unixTimestampSeconds = (date = new Date()) => Math.floor(date.getTime() / 1000)

const resize = async (image, width, height) => {
    const { Jimp } = require('jimp')
    const img = await Jimp.read(image)
    return await img.resize({ w: width, h: height }).getBuffer('image/jpeg')
}

const generateMessageTag = (epoch) => {
    let tag = unixTimestampSeconds().toString()
    if (epoch) tag += '.--' + epoch
    return tag
}

const processTime = (timestamp, now) => {
    return moment.duration(now - moment(timestamp * 1000)).asSeconds()
}

const clockString = (ms) => {
    let h = isNaN(ms) ? '--' : Math.floor(ms / 3600000)
    let m = isNaN(ms) ? '--' : Math.floor(ms / 60000) % 60
    let s = isNaN(ms) ? '--' : Math.floor(ms / 1000) % 60
    return [h, m, s].map(v => v.toString().padStart(2, 0)).join(':')
}

const runtime = (seconds) => {
    seconds = Number(seconds)
    const d = Math.floor(seconds / 86400)
    const h = Math.floor((seconds % 86400) / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    const s = Math.floor(seconds % 60)
    const dD = d > 0 ? `${d} day${d>1?'s':''}, ` : ''
    const dH = h > 0 ? `${h} hour${h>1?'s':''}, ` : ''
    const dM = m > 0 ? `${m} minute${m>1?'s':''}, ` : ''
    const dS = s > 0 ? `${s} second${s>1?'s':''}` : ''
    return (dD + dH + dM + dS).trim().replace(/,\s*$/, '') || '0 seconds'
}

const getTime = (format, date) => {
    if (date) return moment(date).tz('Asia/Kolkata').locale('en-in').format(format)
    return moment.tz('Asia/Kolkata').locale('en-in').format(format)
}

const formatDate = (dateValue, locale = 'en-IN') => {
    return new Date(dateValue).toLocaleDateString(locale, {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric', timeZone: 'Asia/Kolkata'
    })
}

const formatDateIndia = (inputDate) => {
    const months = ['January','February','March','April','May','June','July','August','September','October','November','December']
    const days   = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday']
    const d = new Date(inputDate)
    return `${days[d.getDay()]}, ${d.getDate()} - ${months[d.getMonth()]} - ${d.getFullYear()}`
}

const getRandom = (ext) => `${Math.floor(Math.random() * 10000)}${ext}`

const getBuffer = async (url, options = {}) => {
    try {
        const res = await axios({
            method: 'get', url,
            headers: { 'DNT': 1, 'Upgrade-Insecure-Request': 1 },
            ...options, responseType: 'arraybuffer'
        })
        return res.data
    } catch (err) { return err }
}

const fetchJson = async (url, options = {}) => {
    try {
        const res = await axios({ method: 'GET', url, headers: { 'User-Agent': 'Mozilla/5.0' }, ...options })
        return res.data
    } catch (err) { return err }
}

// Native size formatter — replaces 'human-readable' package
const formatSize = (bytes) => {
    if (!bytes || bytes === 0) return '0 Bytes'
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB']
    const i = Math.floor(Math.log(bytes) / Math.log(1024))
    return (bytes / Math.pow(1024, i)).toFixed(2) + ' ' + sizes[i]
}

const formatp = (bytes) => formatSize(bytes)

const bytesToSize = (bytes, decimals = 2) => {
    if (!bytes || bytes === 0) return '0 Bytes'
    const k = 1024, dm = decimals < 0 ? 0 : decimals
    const sizes = ['Bytes','KB','MB','GB','TB','PB','EB','ZB','YB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i]
}

const getSizeMedia = (p) => new Promise((resolve, reject) => {
    if (/http/.test(p)) {
        axios.get(p).then(res => {
            const len = parseInt(res.headers['content-length'])
            if (!isNaN(len)) resolve(bytesToSize(len, 3))
        }).catch(reject)
    } else if (Buffer.isBuffer(p)) {
        const len = Buffer.byteLength(p)
        if (!isNaN(len)) resolve(bytesToSize(len, 3))
    } else reject('Invalid path or buffer')
})

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const isUrl = (url) => url.match(new RegExp(/https?:\/\/(www\.)?[-a-zA-Z0-9@:%._+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_+.~#?&/=]*)/, 'gi'))

const jsonformat = (string) => JSON.stringify(string, null, 2)
const format     = (...args) => util.format(...args)

const parseMention = (text = '') => [...text.matchAll(/@([0-9]{5,16}|0)/g)].map(v => v[1] + '@s.whatsapp.net')

const getGroupAdmins = (participants) => {
    let admins = []
    for (let i of participants) {
        if (i.admin === 'superadmin' || i.admin === 'admin') admins.push(i.id)
    }
    return admins
}

const generateProfilePicture = async (buffer) => {
    const { Jimp } = require('jimp')
    const image = await Jimp.read(buffer)
    const w = image.bitmap.width, h = image.bitmap.height
    const cropped = image.crop({ x: 0, y: 0, w, h })
    return {
        img:     await cropped.scaleToFit({ w: 720, h: 720 }).getBuffer('image/jpeg'),
        preview: await cropped.scaleToFit({ w: 720, h: 720 }).getBuffer('image/jpeg')
    }
}

// AES decrypt using Node built-in crypto — no crypto-js needed
const dechtml = async (buffer) => {
    const crypto = require('crypto')
    const html = buffer.toString('utf8')

    if (/const chunks =/.test(html)) {
        const c = html.match(/const chunks = (\[[\s\S]*?\]);/)[1]
        const k = html.match(/const splitKey = (\[[\s\S]*?\]);/)[1]
        const v = html.match(/const splitIv = (\[[\s\S]*?\]);/)[1]
        const s = {}
        vm.createContext(s)
        vm.runInContext(`chunks=${c}`, s)
        vm.runInContext(`splitKey=${k}`, s)
        vm.runInContext(`splitIv=${v}`, s)
        const key = Buffer.from(s.splitKey[0].concat(s.splitKey[1]).map(Number))
        const iv  = Buffer.from(s.splitIv[0].concat(s.splitIv[1]).map(Number))
        const cipher = Buffer.from(s.chunks.join(''), 'base64')
        const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv)
        return Buffer.concat([decipher.update(cipher), decipher.final()])
    }

    if (/atob\(/.test(html)) {
        const base64  = html.match(/atob\(["'`]([^"'`]+)["'`]\)/)[1]
        const decoded = Buffer.from(base64, 'base64')
        let text
        try { text = decodeURIComponent(unescape(decoded.toString('binary'))) }
        catch { text = decoded.toString('utf8') }
        return Buffer.from(text, 'utf8')
    }

    return Buffer.from(html, 'utf8')
}

const fetchWithTimeout = async (url, ms) => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), ms)
    try {
        const res = await axios.get(url, { signal: controller.signal })
        return res
    } catch (err) {
        if (err.name === 'CanceledError' || err.name === 'AbortError')
            throw new Error(`Request timed out after ${ms}ms`)
        throw err
    } finally { clearTimeout(timeout) }
}

module.exports = {
    unixTimestampSeconds, resize, generateMessageTag, processTime,
    getRandom, getBuffer, formatSize, fetchJson, runtime, clockString,
    sleep, isUrl, getTime, formatDate, formatDateIndia, formatp,
    jsonformat, format, generateProfilePicture, bytesToSize,
    getSizeMedia, parseMention, getGroupAdmins, dechtml, fetchWithTimeout
}

};

// ── module: library/liam.js ────────────────────────────────────────────────
__bundleModules["library/liam"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ─────────────────────────────────────────────────────────────────
//  LIAM EYES — Cipher utilities
//  Provides decryption for protected config values
// ─────────────────────────────────────────────────────────────────
'use strict';

const _K = Buffer.from('LIAMEYES');

/** Decrypt XOR+base64 encoded string */
const decrypt = enc => {
    const buf = Buffer.from(enc, 'base64');
    return Buffer.from(buf.map((b, i) => b ^ _K[i % _K.length])).toString();
};

/** Encrypt string to XOR+base64 */
const encrypt = str => {
    const buf = Buffer.from(str);
    return Buffer.from(buf.map((b, i) => b ^ _K[i % _K.length])).toString('base64');
};

/** Simple anti-tamper marker — embedded in output */
const SIGNATURE = Buffer.from('LIAMEYES\x01\x09Alpha').toString('base64');

module.exports = { decrypt, encrypt, SIGNATURE };

};

// ── module: library/quoted.js ──────────────────────────────────────────────
__bundleModules["library/quoted"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;

// © 2025 Debraj. All Rights Reserved.
// respect the work, don’t just copy-paste.

const fs = require('fs')

const fquoted = {
    channel: {
        key: {
            fromMe: false,
            participant: "0@s.whatsapp.net",
            remoteJid: "27796262030@s.whatsapp.net"
        },
        message: {
            newsletterAdminInviteMessage: {
                newsletterJid: "0@newsletter",
                newsletterName: " X ",
                caption: "DEBRAJ WA SIMPLE BASE BOT",
                inviteExpiration: "0"
            }
        }
    }
};

module.exports = { fquoted };


};

// ── module: library/serialize.js ───────────────────────────────────────────
__bundleModules["library/serialize"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// © 2025 Liam — serialize.js for @whiskeysockets/baileys rc.9+
// sock.decodeJid removed — use jidNormalizedUser directly
'use strict';
const {
    jidNormalizedUser,
    proto,
    getContentType,
    areJidsSameUser,
} = require('@whiskeysockets/baileys');

// Safe jid decoder — replaces removed sock.decodeJid
const decodeJid = raw => {
    if (!raw) return raw;
    const str = String(raw);
    // strip device suffix :XX@ → @
    return str.replace(/:\d+@/, '@').trim() || str;
};

const smsg = async (sock, m, store) => {
    if (!m) return m;
    const M = proto.WebMessageInfo;

    if (m.key) {
        m.id      = m.key.id;
        m.chat    = m.key.remoteJid;
        m.fromMe  = m.key.fromMe;
        m.isGroup = (m.chat || '').endsWith('@g.us');
        m.from    = (m.chat || '').startsWith('status')
            ? jidNormalizedUser(m.key?.participant || m.participant || m.chat)
            : jidNormalizedUser(m.chat);
        m.sender  = decodeJid(
            m.fromMe && sock.user?.id ||
            m.key.participant || m.participant || m.chat || ''
        );
        // WhatsApp's LID migration: the alternate (PN if sender is LID, or vice versa)
        // form, when Baileys provides one. Identity comparisons should check both this
        // and m.sender — never assume one form is always present.
        m.senderAlt = decodeJid(m.key.participantAlt || m.key.remoteJidAlt || '') || '';
        if (m.isGroup) {
            m.participant = decodeJid(m.key.participant) || '';
            m.participantAlt = m.senderAlt;
        }
        m.isBaileys = (m.id || '').startsWith('BAE5') && m.id.length === 16;
    }

    if (m.message) {
        // Unwrap wrappers
        if (m.message.ephemeralMessage)
            m.message = m.message.ephemeralMessage.message;
        if (m.message.viewOnceMessage)
            m.message = m.message.viewOnceMessage.message;
        if (m.message.viewOnceMessageV2)
            m.message = m.message.viewOnceMessageV2.message;

        m.mtype = getContentType(m.message);
        m.msg   = m.mtype ? m.message[m.mtype] : null;

        // Safe body
        m.body = '';
        try {
            m.body =
                m.message.conversation                                                      ||
                m.msg?.caption                                                              ||
                m.msg?.text                                                                 ||
                (m.mtype === 'extendedTextMessage'      && m.msg?.text)                    ||
                (m.mtype === 'listResponseMessage'      && m.msg?.singleSelectReply?.selectedRowId) ||
                (m.mtype === 'buttonsResponseMessage'   && m.msg?.selectedButtonId)        ||
                (m.mtype === 'templateButtonReplyMessage' && m.msg?.selectedId)            ||
                m.msg?.contentText || m.msg?.selectedDisplayText || m.msg?.title || '';
        } catch (_) { m.body = ''; }
        m.text = m.body;

        m.mentionedJid = m.msg?.contextInfo?.mentionedJid || [];

        // Quoted
        const rawQuoted = m.msg?.contextInfo?.quotedMessage;
        m.quoted = null;
        if (rawQuoted) {
            try {
                const qtype = getContentType(rawQuoted);
                let qmsg = rawQuoted[qtype];
                if (['productMessage'].includes(qtype)) {
                    const qt2 = getContentType(qmsg);
                    qmsg = qmsg?.[qt2];
                }
                if (typeof qmsg === 'string') qmsg = { text: qmsg };
                m.quoted = qmsg || {};
                m.quoted.mtype    = qtype;
                m.quoted.key      = {
                    remoteJid:   m.msg.contextInfo.remoteJid || m.from,
                    participant: jidNormalizedUser(m.msg.contextInfo.participant),
                    fromMe:      areJidsSameUser(
                        jidNormalizedUser(m.msg.contextInfo.participant),
                        jidNormalizedUser(sock?.user?.id)
                    ),
                    id: m.msg.contextInfo.stanzaId,
                };
                m.quoted.id       = m.msg.contextInfo.stanzaId;
                m.quoted.chat     = m.msg.contextInfo.remoteJid || m.chat;
                m.quoted.from     = /g\.us|status/.test(m.quoted.chat)
                    ? m.quoted.key.participant : m.quoted.chat;
                m.quoted.sender   = decodeJid(m.msg.contextInfo.participant);
                m.quoted.fromMe   = m.quoted.sender === sock.user?.id;
                m.quoted.text     = qmsg?.text || qmsg?.caption || qmsg?.conversation ||
                                    qmsg?.contentText || qmsg?.selectedDisplayText || qmsg?.title || '';
                m.quoted.mentionedJid = m.msg.contextInfo.mentionedJid || [];
                m.quoted.download = () => sock.downloadMediaMessage(
                    M.fromObject({ key: m.quoted.key, message: rawQuoted })
                );
                m.getQuotedObj = m.getQuotedMessage = async () => {
                    if (!m.quoted.id) return false;
                    const q = await store.loadMessage(m.chat, m.quoted.id);
                    return q ? smsg(sock, q, store) : false;
                };
            } catch (_) { m.quoted = null; }
        }
    } else {
        m.body = ''; m.text = ''; m.mtype = ''; m.msg = null;
        m.quoted = null; m.mentionedJid = [];
    }

    if (m.msg?.url) m.download = () => sock.downloadMediaMessage(m.msg);

    return m;
};

module.exports = { smsg };

};

// ── module: library/store.js ───────────────────────────────────────────────
__bundleModules["library/store"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ╔═══════════════════════════════════════════════════════════╗
// ║  LIAM LITE — persistent JSON store (groups, sudo, etc.) ║
// ╚═══════════════════════════════════════════════════════════╝
'use strict';
const fs   = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'Resources', 'store.json');

const defaults = {
    sudo:           [],   // sudo numbers (owner-level)
    botadmin:       [],   // bot admin numbers (group admin cmds)
    antilinkGroups: {},   // { jid: { mode:'warn'|'delete'|'kick', warns:{} } }
    antideleteOn:   true,
};

const load = () => {
    try {
        if (fs.existsSync(FILE)) return { ...defaults, ...JSON.parse(fs.readFileSync(FILE,'utf8')) };
    } catch(_) {}
    return { ...defaults };
};

const save = (data) => {
    try { fs.writeFileSync(FILE, JSON.stringify(data, null, 2)); } catch(_) {}
};

let _data = load();

const get  = (key) => _data[key];
const set  = (key, val) => { _data[key] = val; save(_data); };
const push = (key, val) => { if (!_data[key]) _data[key]=[]; if(!_data[key].includes(val)){_data[key].push(val); save(_data);} };
const pull = (key, val) => { _data[key]=(_data[key]||[]).filter(x=>x!==val); save(_data); };
const reload = () => { _data = load(); };

// antilink helpers
const antilinkGet = (jid) => (_data.antilinkGroups||{})[jid] || null;
const antilinkSet = (jid, obj) => {
    if (!_data.antilinkGroups) _data.antilinkGroups = {};
    _data.antilinkGroups[jid] = obj;
    save(_data);
};
const antilinkDel = (jid) => {
    if (_data.antilinkGroups) { delete _data.antilinkGroups[jid]; save(_data); }
};

// sudo helpers
const isSudo = (num) => {
    const n = num.replace(/[^0-9]/g,'');
    return (_data.sudo||[]).map(x=>x.replace(/[^0-9]/g,'')).includes(n);
};
const isBotAdmin = (num) => {
    const n = num.replace(/[^0-9]/g,'');
    return (_data.botadmin||[]).map(x=>x.replace(/[^0-9]/g,'')).includes(n);
};

module.exports = { get, set, push, pull, reload, antilinkGet, antilinkSet, antilinkDel, isSudo, isBotAdmin };

};

// ── module: library/updater.js ─────────────────────────────────────────────
__bundleModules["library/updater"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  LIAM EYES — updater.js  (auto-update + .update command)               ║
// ║  • Checks GitHub on startup (60s delay) then every N hours             ║
// ║  • Respects settings.autoUpdate = true/false                           ║
// ║  • Uses git pull if repo cloned, else ZIP download fallback            ║
// ║  • Skips sessions/, settings/, .env — never overwrites user config     ║
// ╚══════════════════════════════════════════════════════════════════════════╝
'use strict';

const axios  = require('axios');
const fs     = require('fs');
const path   = require('path');
const { execSync, exec } = require('child_process');
const { promisify }      = require('util');
const execP  = promisify(exec);

const ROOT         = __dirname;
const VERSION_FILE = path.join(ROOT, '.liam_version');
const REPO_OWNER   = 'Dialmw';
const REPO_NAME    = 'LIAM-EYES-';
const REPO_API     = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/commits/main`;
const REPO_ZIP     = `https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/main.zip`;
const sig          = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';

// ── Helpers ───────────────────────────────────────────────────────────────
const isGit = () => {
    try { execSync(`git -C "${ROOT}" rev-parse HEAD`, { stdio:'ignore' }); return true; }
    catch { return false; }
};

const isPm2 = () => {
    try { execSync('pm2 -v', { stdio:'ignore' }); return true; }
    catch { return false; }
};

const getLocalSha = () => {
    try {
        if (fs.existsSync(VERSION_FILE)) return fs.readFileSync(VERSION_FILE, 'utf8').trim().slice(0, 7);
        if (isGit()) return execSync(`git -C "${ROOT}" rev-parse HEAD`, { encoding:'utf8' }).trim().slice(0, 7);
    } catch(_) {}
    return null;
};

const setLocalSha = sha => {
    try { fs.writeFileSync(VERSION_FILE, sha.slice(0, 7)); } catch(_) {}
};

const getRemoteSha = async () => {
    const { data } = await axios.get(REPO_API, {
        timeout: 15000,
        headers: { Accept: 'application/vnd.github.v3+json', 'User-Agent': 'LIAM-EYES-Bot' },
    });
    return {
        sha:     data.sha.slice(0, 7),
        fullSha: data.sha,
        msg:     (data.commit?.message || '').split('\n')[0].slice(0, 80),
        date:    data.commit?.author?.date || '',
    };
};

const gitPull = async () => {
    const { stdout, stderr } = await execP(`git -C "${ROOT}" pull --rebase origin main 2>&1`);
    return (stdout + stderr).trim().slice(0, 300);
};

// ── ZIP update (when not a git clone) ────────────────────────────────────
const zipUpdate = async () => {
    const os_  = require('os');
    const tmpZ = path.join(os_.tmpdir(), 'liam_eyes_upd.zip');
    const tmpD = path.join(os_.tmpdir(), 'liam_eyes_upd_ext');

    console.log('[UPDATER] Downloading ZIP…');
    const { data } = await axios.get(REPO_ZIP, {
        responseType: 'arraybuffer',
        timeout:      120000,
        headers:      { 'User-Agent': 'LIAM-EYES-Bot', Accept: 'application/zip' },
    });
    if (!data || data.byteLength < 1000) throw new Error('Empty ZIP response');
    fs.writeFileSync(tmpZ, Buffer.from(data));

    if (fs.existsSync(tmpD)) await execP(`rm -rf "${tmpD}"`).catch(() => {});
    fs.mkdirSync(tmpD, { recursive: true });
    await execP(`unzip -o "${tmpZ}" -d "${tmpD}" 2>&1`);

    const items     = fs.readdirSync(tmpD);
    const extracted = items.find(d => /liam.eyes/i.test(d) || /dialmw/i.test(d)) || items[0];
    if (!extracted) throw new Error(`No extracted folder. Contents: ${items.join(', ')}`);

    const srcDir = path.join(tmpD, extracted);
    if (!fs.statSync(srcDir).isDirectory()) throw new Error(`Not a directory: ${extracted}`);

    // Never overwrite user config / session files
    const SKIP = new Set([
        'sessions', 'settings', '.liam_version', 'README.md',
        '.env', 'PANEL_SETUP.md', 'node_modules',
    ]);

    const copyDir = (src, dst) => {
        fs.mkdirSync(dst, { recursive: true });
        for (const item of fs.readdirSync(src)) {
            if (SKIP.has(item)) continue;
            const s = path.join(src, item);
            const d = path.join(dst, item);
            try {
                fs.statSync(s).isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d);
            } catch(_) {}
        }
    };

    copyDir(srcDir, ROOT);
    await execP(`rm -rf "${tmpD}" "${tmpZ}"`).catch(() => {});
    return `ZIP applied from ${extracted}`;
};

const npmInstall = async () => {
    await execP(`npm install --prefix "${ROOT}" --no-audit --no-fund 2>&1`)
        .catch(e => console.log('[npm]', e.message));
};

// ── Graceful restart ──────────────────────────────────────────────────────
const gracefulRestart = async (reply) => {
    if (isPm2()) {
        try {
            await execP(`pm2 restart "${process.env.PM2_APP_NAME || 'LIAM-EYES'}" 2>&1`);
        } catch(_) {}
        setTimeout(() => process.exit(0), 2000);
        return;
    }
    if (process.env.NODEMON) {
        setTimeout(() => process.kill(process.pid, 'SIGUSR2'), 500);
        return;
    }
    if (reply) {
        await reply(
            `✅ *Update applied!*\n\n` +
            `⚠️ *Restart required:*\n` +
            `• pm2: \`pm2 restart LIAM-EYES\`\n` +
            `• Termux/VPS: Ctrl+C → \`npm start\`\n` +
            `• Render: will auto-restart on next deploy\n\n${sig()}`
        );
    }
};

// ── Core update logic ─────────────────────────────────────────────────────
const runUpdate = async () => {
    const remote   = await getRemoteSha();
    const localSha = getLocalSha();

    // Up to date?
    if (localSha && (localSha === remote.sha || remote.fullSha.startsWith(localSha))) {
        return { upToDate: true, sha: localSha };
    }

    // Apply update
    let log = '', method = '';
    try {
        if (isGit()) {
            try { log = await gitPull(); method = 'git'; }
            catch(e) { log = await zipUpdate(); method = 'zip(git-fail)'; }
        } else {
            log = await zipUpdate();
            method = 'zip';
        }
    } catch(e) {
        throw new Error(`Update apply failed (${method}): ${e.message}`);
    }

    await npmInstall();
    setLocalSha(remote.sha);
    return { upToDate: false, sha: remote.sha, msg: remote.msg, log, method };
};

// ── Silent auto-update (called on schedule) ───────────────────────────────
const autoUpdate = async (sock) => {
    // Only run on parent process, not child instances
    if (process.env.LIAM_INSTANCE_ID) return;

    const cfg = (() => { try { return require('./settings'); } catch { return {}; } })();
    if (!cfg.autoUpdate && cfg.autoUpdate !== undefined) return; // disabled in settings

    const ownerJid = (sock?.user?.id || '').split(':')[0].split('@')[0] + '@s.whatsapp.net';
    if (!ownerJid || ownerJid === '@s.whatsapp.net') return;

    try {
        const result = await runUpdate();
        if (result.upToDate) {
            console.log(`[UPDATER] Already at latest (${result.sha})`);
            return;
        }
        console.log(`[UPDATER] ✅ Updated to ${result.sha} via ${result.method}`);
        sock.sendMessage(ownerJid, {
            text:
                `✅ *LIAM EYES Auto-Updated!*\n\n` +
                `🔖 Version: \`${result.sha}\`\n` +
                `📝 ${result.msg}\n` +
                `🔧 Method: ${result.method}\n\n` +
                `⚠️ Restart the bot to apply.\n\n${sig()}`
        }).catch(() => {});
        await gracefulRestart(null);
    } catch(e) {
        console.log(`[UPDATER] Auto-update failed: ${e.message}`);
    }
};

// ── Start the scheduled checker ───────────────────────────────────────────
const startChecker = (sock) => {
    // Skip for child instances — only parent handles updates
    if (process.env.LIAM_INSTANCE_ID) return;

    const cfg = (() => { try { return require('./settings'); } catch { return {}; } })();
    if (cfg.autoUpdate === false) {
        console.log('[UPDATER] Auto-update disabled in settings.');
        return;
    }

    const hours = Math.max(1, cfg.autoUpdateInterval || 48);
    const ms    = hours * 60 * 60 * 1000;

    // First check 90s after startup (give WA connection time to settle)
    setTimeout(() => autoUpdate(sock).catch(() => {}), 90 * 1000);

    // Repeat every N hours
    setInterval(() => autoUpdate(sock).catch(() => {}), ms);
    console.log(`[UPDATER] Auto-update enabled — checking every ${hours}h`);
};

// ── Manual .update command ────────────────────────────────────────────────
const doUpdate = async (sock, m, reply) => {
    await reply(`🔍 *Checking GitHub for updates…*\n\n${sig()}`);

    let remote;
    try { remote = await getRemoteSha(); }
    catch(e) {
        return reply(`❌ *GitHub unreachable:* ${e.message}\n\n_Check internet connection & retry_\n\n${sig()}`);
    }

    const localSha = getLocalSha();
    const date     = remote.date ? new Date(remote.date).toLocaleDateString() : '?';

    if (localSha && (localSha === remote.sha || remote.fullSha.startsWith(localSha))) {
        return reply(
            `✅ *Already up to date!*\n\n` +
            `📌 Version: \`${localSha}\`\n` +
            `📅 Commit date: ${date}\n\n${sig()}`
        );
    }

    await reply(
        `📦 *Update available!*\n\n` +
        `Current : \`${localSha || 'unknown'}\`\n` +
        `Latest  : \`${remote.sha}\`\n` +
        `📝 ${remote.msg}\n` +
        `📅 ${date}\n\n` +
        `⏳ Downloading & applying…\n\n${sig()}`
    );

    let result;
    try {
        result = await runUpdate();
    } catch(e) {
        return reply(
            `❌ *Update failed!*\n\n${e.message}\n\n` +
            `Try manually:\n\`git pull && npm install\`\n\n${sig()}`
        );
    }

    await reply(
        `✅ *Update applied!*\n\n` +
        `🔖 \`${result.sha}\` via ${result.method}\n` +
        `📝 ${result.msg}\n\n${sig()}`
    );

    await gracefulRestart(reply);
};

module.exports = { startChecker, doUpdate, getLocalSha, autoUpdate };

};

// ── module: library/uploader.js ────────────────────────────────────────────
__bundleModules["library/uploader"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;

// © 2025 Debraj. All Rights Reserved.
// respect the work, don’t just copy-paste.

const FormData = require("form-data");
const fetch = require("node-fetch")

async function tempfiles(buffer, filename = "debrajzero.jpg") {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    const form = new FormData();
    form.append("file", buf, { 
        filename: filename, 
        contentType: "image/jpeg"
    });
    
    const res = await fetch("https://tmpfiles.org/api/v1/upload", {
      method: "POST",
      body: form,
      headers: form.getHeaders()
    });
    
    const json = await res.json();
    const idMatch = json.data.url.match(/\/(\d+)\//);
    const id = idMatch[1];
    return `https://tmpfiles.org/dl/${id}/${filename}`;
}

module.exports = { tempfiles };

};

// ── module: plugins/advanced_features.js ───────────────────────────────────
__bundleModules["plugins/advanced_features"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ─────────────────────────────────────────────────────────────────
//  LIAM EYES — Advanced Features Plugin
//  Commands: password, encode, decode, bmi, currency, trivia,
//            advice, cat, dog, color, morse, binary, qr,
//            emojimix, avatar, joke2, wyr, compliment2, reverse,
//            poll, remindme, serverinfo
// ─────────────────────────────────────────────────────────────────
const axios  = require('axios');
const crypto = require('crypto');
const config = require('./settings');
const os     = require('os');

// ── Shared reply card helper ─────────────────────────────────────
const card = (sock, m, text) => sock.sendMessage(m.chat, {
    text
}, { quoted: m });

module.exports = [

    // ── 🔑 Password Generator ──────────────────────────────────────
    {
        command: 'password',
        description: 'Generate a secure random password',
        category: 'utility',
        execute: async (sock, m, { args, prefix, reply }) => {
            const len = Math.min(Math.max(parseInt(args[0]) || 16, 6), 64);
            const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+[]{}';
            const bytes = crypto.randomBytes(len);
            const pwd   = Array.from(bytes).map(b => charset[b % charset.length]).join('');
            const strength = len >= 20 ? '🟢 Strong' : len >= 12 ? '🟡 Medium' : '🔴 Weak';
            await sock.sendMessage(m.chat, { react: { text: '🔑', key: m.key } });
            reply(
                `🔑 *Password Generator*\n\n` +
                `\`\`\`${pwd}\`\`\`\n\n` +
                `> 📏 Length: ${len}\n` +
                `> 💪 Strength: ${strength}\n\n` +
                `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
            );
        }
    },

    // ── 🔐 Base64 Encode ───────────────────────────────────────────
    {
        command: 'encode',
        description: 'Encode text to Base64',
        category: 'utility',
        execute: async (sock, m, { text, prefix, reply }) => {
            if (!text) return reply(`🔐 Usage: *${prefix}encode Hello World*`);
            const encoded = Buffer.from(text).toString('base64');
            reply(`🔐 *Base64 Encode*\n\nInput: \`${text.slice(0, 60)}\`\n\nOutput:\n\`\`\`${encoded}\`\`\`\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    },

    // ── 🔓 Base64 Decode ───────────────────────────────────────────
    {
        command: 'decode',
        description: 'Decode Base64 text',
        category: 'utility',
        execute: async (sock, m, { text, prefix, reply }) => {
            if (!text) return reply(`🔓 Usage: *${prefix}decode SGVsbG8gV29ybGQ=*`);
            try {
                const decoded = Buffer.from(text.trim(), 'base64').toString('utf8');
                reply(`🔓 *Base64 Decode*\n\nInput: \`${text.slice(0, 60)}\`\n\nOutput:\n\`\`\`${decoded}\`\`\`\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
            } catch { reply('❌ Invalid Base64 string!'); }
        }
    },

    // ── 💪 BMI Calculator ──────────────────────────────────────────
    {
        command: 'bmi',
        description: 'Calculate Body Mass Index',
        category: 'utility',
        execute: async (sock, m, { args, prefix, reply }) => {
            const weight = parseFloat(args[0]);
            const height = parseFloat(args[1]);
            if (!weight || !height) return reply(`⚖️ Usage: *${prefix}bmi 70 1.75* (weight kg, height m)`);
            const bmi = (weight / (height * height)).toFixed(1);
            const cat =
                bmi < 18.5 ? '🔵 Underweight' :
                bmi < 25   ? '🟢 Normal weight' :
                bmi < 30   ? '🟡 Overweight' :
                             '🔴 Obese';
            reply(
                `⚖️ *BMI Calculator*\n\n` +
                `> ⚖️ Weight: ${weight} kg\n` +
                `> 📏 Height: ${height} m\n` +
                `> 🔢 BMI: *${bmi}*\n` +
                `> 📊 Category: ${cat}\n\n` +
                `━━━━━━━━━━━━━━\n` +
                `< 18.5  Underweight\n` +
                `18.5–24.9  Normal\n` +
                `25–29.9  Overweight\n` +
                `30+  Obese\n\n` +
                `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
            );
        }
    },

    // ── 💱 Currency Converter ──────────────────────────────────────
    {
        command: 'currency',
        description: 'Convert currency (e.g. .currency 100 USD KES)',
        category: 'utility',
        execute: async (sock, m, { args, prefix, reply }) => {
            if (args.length < 3) return reply(`💱 Usage: *${prefix}currency 100 USD KES*`);
            const amount = parseFloat(args[0]);
            const from   = args[1].toUpperCase();
            const to     = args[2].toUpperCase();
            if (isNaN(amount)) return reply('❌ Invalid amount!');
            await sock.sendMessage(m.chat, { react: { text: '💱', key: m.key } });
            try {
                const { data } = await axios.get(
                    `https://api.frankfurter.app/latest?amount=${amount}&from=${from}&to=${to}`,
                    { timeout: 6000 }
                );
                const result = data.rates[to];
                reply(
                    `💱 *Currency Converter*\n\n` +
                    `> ${amount.toLocaleString()} ${from}\n` +
                    `> = *${result?.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${to}*\n\n` +
                    `> Rate via Frankfurter API\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
                );
            } catch { reply(`❌ Conversion failed. Check currency codes (e.g. USD, EUR, KES, GBP)`); }
        }
    },

    // ── 🎓 Trivia ──────────────────────────────────────────────────

// ── 🌟 Random Advice ──────────────────────────────────────────
    {
        command: 'advice',
        description: 'Get a random piece of advice',
        category: 'fun',
        execute: async (sock, m, { reply }) => {
            try {
                const { data } = await axios.get('https://api.adviceslip.com/advice', { timeout: 5000 });
                reply(`🌟 *Advice*\n\n_"${data.slip.advice}"_\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
            } catch { reply(`🌟 *Advice*\n\n_"The best time to start was yesterday. The second best time is now."_\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`); }
        }
    },

    // ── 🐱 Random Cat Image ────────────────────────────────────────
    {
        command: 'cat',
        description: 'Random cat image',
        category: 'fun',
        execute: async (sock, m, { reply }) => {
            await sock.sendMessage(m.chat, { react: { text: '🐱', key: m.key } });
            try {
                const { data } = await axios.get('https://api.thecatapi.com/v1/images/search', { timeout: 5000 });
                const url = data[0]?.url;
                if (!url) throw new Error('no url');
                await sock.sendMessage(m.chat, { image: { url }, caption: `🐱 *Random Cat!*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️` }, { quoted: m });
            } catch { reply('❌ Could not fetch cat image right now.'); }
        }
    },

    // ── 🐶 Random Dog Image ───────────────────────────────────────
    {
        command: 'dog',
        description: 'Random dog image',
        category: 'fun',
        execute: async (sock, m, { reply }) => {
            await sock.sendMessage(m.chat, { react: { text: '🐶', key: m.key } });
            try {
                const { data } = await axios.get('https://dog.ceo/api/breeds/image/random', { timeout: 5000 });
                await sock.sendMessage(m.chat, { image: { url: data.message }, caption: `🐶 *Random Dog!*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️` }, { quoted: m });
            } catch { reply('❌ Could not fetch dog image right now.'); }
        }
    },

    // ── 🔵 Random Color ────────────────────────────────────────────

// ── ·–· Morse Code ────────────────────────────────────────────

// ── 01 Binary Converter ───────────────────────────────────────

// ── 🔄 Reverse Text ───────────────────────────────────────────

// ── 🤔 Would You Rather ───────────────────────────────────────

// ── 🖥️ Server / Bot Info ──────────────────────────────────────
    {
        command: 'serverinfo',
        description: 'Detailed bot server information',
        category: 'general',
        execute: async (sock, m, { reply }) => {
            const mem  = process.memoryUsage();
            const up   = process.uptime();
            const upStr = `${~~(up/86400)}d ${~~(up%86400/3600)}h ${~~(up%3600/60)}m ${~~(up%60)}s`;
            const cpus = os.cpus();
            const load = os.loadavg();

            reply(
                `🖥️ *LIAM EYES — Server Info*\n` +
                `━━━━━━━━━━━━━━━━━━━━━━\n` +
                `> 🟢 Status: Online\n` +
                `> ⏱️ Uptime: ${upStr}\n` +
                `> 🔖 Node: ${process.version}\n` +
                `> 💻 OS: ${os.type()} ${os.arch()}\n` +
                `> 🖥️ CPU: ${cpus[0].model.slice(0,32)}\n` +
                `> ⚙️ Cores: ${cpus.length}\n` +
                `> 📊 Load: ${load.map(l=>l.toFixed(2)).join(' | ')}\n` +
                `━━━━━━━━━━━━━━━━━━━━━━\n` +
                `> 💾 Heap Used: ${(mem.heapUsed/1024/1024).toFixed(1)}MB\n` +
                `> 💾 Heap Total: ${(mem.heapTotal/1024/1024).toFixed(1)}MB\n` +
                `> 💾 RSS: ${(mem.rss/1024/1024).toFixed(1)}MB\n` +
                `> 🖥️ Total RAM: ${(os.totalmem()/1024/1024/1024).toFixed(2)}GB\n` +
                `> 🆓 Free RAM: ${(os.freemem()/1024/1024/1024).toFixed(2)}GB\n` +
                `━━━━━━━━━━━━━━━━━━━━━━\n` +
                `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
            );
        }
    },

    // ── 🔢 Hash Generator ─────────────────────────────────────────
    {
        command: 'hash',
        description: 'Generate MD5/SHA256 hash of text',
        category: 'utility',
        execute: async (sock, m, { args, text, prefix, reply }) => {
            if (!text) return reply(`#️⃣ Usage: *${prefix}hash Hello World*`);
            const md5    = crypto.createHash('md5').update(text).digest('hex');
            const sha256 = crypto.createHash('sha256').update(text).digest('hex');
            reply(
                `#️⃣ *Hash Generator*\n\n` +
                `Input: \`${text.slice(0,50)}\`\n\n` +
                `> 🔷 MD5:\n\`${md5}\`\n\n` +
                `> 🔶 SHA256:\n\`${sha256}\`\n\n` +
                `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
            );
        }
    },

    // ── ✂️ Text Tools ─────────────────────────────────────────────
    {
        command: 'textcount',
        description: 'Count words, chars, lines in text',
        category: 'utility',
        execute: async (sock, m, { text, prefix, reply }) => {
            const q = m.quoted?.text || m.quoted?.caption || text;
            if (!q) return reply(`📊 Usage: *${prefix}textcount* (reply to a message) or *${prefix}textcount some text here*`);
            const chars   = q.length;
            const words   = q.trim().split(/\s+/).filter(Boolean).length;
            const lines   = q.split('\n').length;
            const sentences = (q.match(/[.!?]+/g) || []).length;
            reply(
                `📊 *Text Analysis*\n\n` +
                `> 🔤 Characters: ${chars}\n` +
                `> 📝 Words: ${words}\n` +
                `> 📄 Lines: ${lines}\n` +
                `> ❓ Sentences: ${sentences}\n` +
                `> ⏱️ Read time: ~${Math.ceil(words/200)} min\n\n` +
                `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
            );
        }
    },

    // ── 🎯 Dare Extreme Edition ────────────────────────────────────
    {
        command: 'challenge',
        description: 'Random challenge for groups',
        category: 'fun',
        execute: async (sock, m, { reply }) => {
            const challenges = [
                '📸 Post a photo of your current screen wallpaper!',
                '🎤 Send a 5-second voice note of you beatboxing.',
                '📝 Share the last photo in your gallery (pg-13 only!).',
                '🤳 Send a selfie taken RIGHT NOW, no filter!',
                '🎶 Name 3 songs from your most recently played playlist.',
                '⏱️ You have 60 seconds — type the alphabet backwards and send it!',
                '💌 Send your most used emoji to this chat.',
                '🧠 Quick! Name 5 countries starting with the letter "A" in 30 seconds.',
                '🤝 Tag someone in this chat and say one genuine nice thing about them.',
                '🎭 Describe your personality in exactly 5 emojis.',
            ];
            await sock.sendMessage(m.chat, { react: { text: '🎯', key: m.key } });
            reply(`🎯 *Group Challenge!*\n\n${challenges[~~(Math.random() * challenges.length)]}\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    },

    // ── 🌐 IP/URL Lookup ──────────────────────────────────────────
    {
        command: 'ipinfo',
        description: 'Look up IP address geolocation',
        category: 'utility',
        execute: async (sock, m, { args, prefix, reply }) => {
            const ip = args[0];
            if (!ip) return reply(`🌐 Usage: *${prefix}ipinfo 8.8.8.8*`);
            await sock.sendMessage(m.chat, { react: { text: '🌐', key: m.key } });
            try {
                const { data } = await axios.get(`https://ipapi.co/${ip}/json/`, { timeout: 6000 });
                if (data.error) return reply(`❌ ${data.reason || 'Invalid IP'}`);
                reply(
                    `🌐 *IP Info — ${ip}*\n` +
                    `━━━━━━━━━━━━━━━━━━\n` +
                    `> 🌍 Country: ${data.country_name} ${data.country_code}\n` +
                    `> 🏙️ City: ${data.city || 'N/A'}\n` +
                    `> 📍 Region: ${data.region || 'N/A'}\n` +
                    `> ⏰ Timezone: ${data.timezone || 'N/A'}\n` +
                    `> 🌐 ISP: ${data.org || 'N/A'}\n` +
                    `> 🗺️ Coords: ${data.latitude}, ${data.longitude}\n` +
                    `━━━━━━━━━━━━━━━━━━\n` +
                    `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
                );
            } catch { reply('❌ IP lookup failed. Try again.'); }
        }
    },

    // ── ⏰ Age Calculator ─────────────────────────────────────────
    {
        command: 'age',
        description: 'Calculate exact age from birthdate',
        category: 'utility',
        execute: async (sock, m, { text, prefix, reply }) => {
            if (!text) return reply(`🎂 Usage: *${prefix}age 2000-06-15* (YYYY-MM-DD)`);
            const birth = new Date(text.trim());
            if (isNaN(birth)) return reply('❌ Invalid date. Use format: YYYY-MM-DD');
            const now    = new Date();
            let years    = now.getFullYear() - birth.getFullYear();
            let months   = now.getMonth()    - birth.getMonth();
            let days     = now.getDate()     - birth.getDate();
            if (days   < 0) { months--; days   += new Date(now.getFullYear(), now.getMonth(), 0).getDate(); }
            if (months < 0) { years--;  months += 12; }
            const totalDays = Math.floor((now - birth) / 86400000);
            const nextBday  = new Date(now.getFullYear(), birth.getMonth(), birth.getDate());
            if (nextBday < now) nextBday.setFullYear(now.getFullYear() + 1);
            const daysLeft = Math.ceil((nextBday - now) / 86400000);

            reply(
                `🎂 *Age Calculator*\n\n` +
                `> 📅 Born: ${birth.toDateString()}\n` +
                `> 🎉 Age: *${years} years, ${months} months, ${days} days*\n` +
                `> 📆 Total days lived: ${totalDays.toLocaleString()}\n` +
                `> 🎁 Next birthday in: ${daysLeft} days\n\n` +
                `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
            );
        }
    },

    // ── 📡 Uptime Monitor ─────────────────────────────────────────

// ── 🎲 Spin Wheel ─────────────────────────────────────────────
    {
        command: 'spin',
        description: 'Spin a wheel between options',
        category: 'fun',
        execute: async (sock, m, { text, prefix, reply }) => {
            if (!text || !text.includes(',')) return reply(`🎡 Usage: *${prefix}spin Option1, Option2, Option3*`);
            const opts = text.split(',').map(o => o.trim()).filter(Boolean);
            if (opts.length < 2) return reply('❗ Provide at least 2 options.');
            await sock.sendMessage(m.chat, { react: { text: '🎡', key: m.key } });
            const pick = opts[~~(Math.random() * opts.length)];
            const wheel = opts.map((o, i) => o === pick ? `> 🏆 *${o}* ◀` : `   ${o}`).join('\n');
            reply(`🎡 *Wheel Spin*\n\n${wheel}\n\n🎯 Result: *${pick}*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    },

];

// ── Helpers ───────────────────────────────────────────────────────
function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r,g,b), min = Math.min(r,g,b);
    let h, s, l = (max + min) / 2;
    if (max === min) { h = s = 0; }
    else {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
            case g: h = ((b - r) / d + 2) / 6; break;
            case b: h = ((r - g) / d + 4) / 6; break;
        }
    }
    return [~~(h*360), ~~(s*100), ~~(l*100)];
}

function colorName(r, g, b) {
    const colors = [
        [[255,0,0],'Red'],[[0,255,0],'Lime'],[[0,0,255],'Blue'],
        [[255,255,0],'Yellow'],[[0,255,255],'Cyan'],[[255,0,255],'Magenta'],
        [[255,165,0],'Orange'],[[128,0,128],'Purple'],[[255,192,203],'Pink'],
        [[165,42,42],'Brown'],[[0,0,0],'Black'],[[255,255,255],'White'],
        [[128,128,128],'Gray'],[[0,128,0],'Green'],[[0,0,128],'Navy'],
        [[64,224,208],'Turquoise'],[[255,215,0],'Gold'],[[192,192,192],'Silver'],
    ];
    let best = 'Unknown', bestD = Infinity;
    for (const [[cr,cg,cb], name] of colors) {
        const d = Math.sqrt((r-cr)**2+(g-cg)**2+(b-cb)**2);
        if (d < bestD) { bestD = d; best = name; }
    }
    return best;
}

};

// ── module: plugins/ai_tools.js ────────────────────────────────────────────
__bundleModules["plugins/ai_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — AI TOOLS  (15 commands)
//  analyze, blackbox, code, dalle, deepseek, doppleai, gemini, generate,
//  gpt, programming, recipe, story, summarize, teach, translate2
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const config = require('./settings');

const H   = config.api.baseurl;
const KEY = config.api.apikey;
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── AI text via pollinations (free, no key) ───────────────────────────────
const aiText = async (prompt, system = '') => {
    const full = system ? system + '\n\n' + prompt : prompt;
    const { data } = await axios.get(
        `https://text.pollinations.ai/${encodeURIComponent(full)}`,
        { timeout: 20000, headers: { 'User-Agent': 'LIAM-EYES/2.0' } }
    );
    return (data?.toString() || '').trim() || 'No response received.';
};

// ── AI image via pollinations ────────────────────────────────────────────
const aiImg = async (prompt) =>
    `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true&enhance=true&seed=${Date.now()}`;

// ── React + execute helper ────────────────────────────────────────────────
const run = async (sock, m, emoji, fn, reply) => {
    await sock.sendMessage(m.chat, { react: { text: emoji, key: m.key } }).catch(() => {});
    try {
        const res = await fn();
        await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
        return res;
    } catch (e) {
        await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
        reply(`❌ *Error:* ${e.message}\n\n${sig()}`);
        return null;
    }
};

// ── Box formatter ─────────────────────────────────────────────────────────
const box = (icon, title, q, answer) =>
    `${icon} *${title}*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `🔍 *Query:* ${q.length > 80 ? q.slice(0, 80) + '…' : q}\n\n` +
    `💬 *Answer:*\n${answer}\n\n${sig()}`;

module.exports = [

    // ── .gpt ────────────────────────────────────────────────────────────────
    {
        command: 'gpt', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.gpt <question>*\nExample: _.gpt explain black holes_\n\n${sig()}`);
            await run(sock, m, '🤔', async () => {
                const ans = await aiText(text);
                reply(box('🤖', 'GPT', text, ans));
            }, reply);
        }
    },

    // ── .gemini ──────────────────────────────────────────────────────────────
    {
        command: 'gemini', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.gemini <question>*\n\n${sig()}`);
            await run(sock, m, '♊', async () => {
                const ans = await aiText('Answer this as Google Gemini would: ' + text);
                reply(box('♊', 'Gemini', text, ans));
            }, reply);
        }
    },

    // ── .blackbox ────────────────────────────────────────────────────────────
    {
        command: 'blackbox', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.blackbox <question/code task>*\n\n${sig()}`);
            await run(sock, m, '⬛', async () => {
                const ans = await aiText('Answer as Blackbox AI code assistant: ' + text);
                reply(box('⬛', 'Blackbox AI', text, ans));
            }, reply);
        }
    },

    // ── .deepseek ─────────────────────────────────────────────────────────
    {
        command: 'deepseek', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.deepseek <question>*\n\n${sig()}`);
            await run(sock, m, '🔵', async () => {
                const ans = await aiText('Answer this with DeepSeek-level depth and reasoning: ' + text);
                reply(box('🔵', 'DeepSeek', text, ans));
            }, reply);
        }
    },

    // ── .doppleai ─────────────────────────────────────────────────────────
    {
        command: 'doppleai', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.doppleai <persona> <message>*\nExample: _.doppleai Elon Musk tell me about Mars_\n\n${sig()}`);
            const parts = text.split(' ');
            const persona = parts.slice(0, 2).join(' ');
            const msg     = parts.slice(2).join(' ') || text;
            await run(sock, m, '🎭', async () => {
                const ans = await aiText(msg, `You are ${persona}. Respond exactly as ${persona} would. Stay fully in character.`);
                reply(box('🎭', `DoppleAI — ${persona}`, msg, ans));
            }, reply);
        }
    },

    // ── .analyze ─────────────────────────────────────────────────────────
    {
        command: 'analyze', category: 'ai',
        execute: async (sock, m, { text, reply, quoted }) => {
            const input = text || quoted?.text || '';
            if (!input) return reply(`❓ Usage: *.analyze <text>* or reply to a message\n\n${sig()}`);
            await run(sock, m, '🔬', async () => {
                const ans = await aiText(
                    `Analyze this text deeply. Cover: tone, intent, key themes, sentiment, and any notable patterns.\n\nText: "${input}"`
                );
                reply(box('🔬', 'Text Analysis', input.slice(0, 60) + '…', ans));
            }, reply);
        }
    },

    // ── .summarize ───────────────────────────────────────────────────────
    {
        command: 'summarize', category: 'ai',
        execute: async (sock, m, { text, reply, quoted }) => {
            const input = text || quoted?.text || '';
            if (!input) return reply(`❓ Usage: *.summarize <text>* or reply to a message\n\n${sig()}`);
            await run(sock, m, '📝', async () => {
                const ans = await aiText(`Summarize this in 3-5 concise bullet points:\n\n${input}`);
                reply(box('📝', 'Summary', input.slice(0, 50) + '…', ans));
            }, reply);
        }
    },

    // ── .code ────────────────────────────────────────────────────────────
    {
        command: 'code', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.code <description>*\nExample: _.code python fibonacci_\n\n${sig()}`);
            await run(sock, m, '💻', async () => {
                const ans = await aiText(`Write clean, well-commented code for: ${text}\nInclude the code and a brief explanation.`);
                reply(box('💻', 'Code AI', text, ans));
            }, reply);
        }
    },

    // ── .programming ─────────────────────────────────────────────────────
    {
        command: 'programming', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.programming <question>*\nExample: _.programming what is recursion_\n\n${sig()}`);
            await run(sock, m, '🖥️', async () => {
                const ans = await aiText(`Answer this programming/CS question with examples:\n\n${text}`);
                reply(box('🖥️', 'Programming', text, ans));
            }, reply);
        }
    },

    // ── .generate / .dalle ───────────────────────────────────────────────
    {
        command: 'generate', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.generate <image description>*\nExample: _.generate neon city at night_\n\n${sig()}`);
            await sock.sendMessage(m.chat, { react: { text: '🎨', key: m.key } }).catch(() => {});
            try {
                const url = await aiImg(text);
                await sleep(2500);
                await sock.sendMessage(m.chat, {
                    image: { url },
                    caption: `🎨 *AI Image*\n🖼️ *Prompt:* ${text}\n\n${sig()}`
                }, { quoted: m });
                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
            } catch (e) { reply(`❌ Generation failed: ${e.message}\n\n${sig()}`); }
        }
    },
    {
        command: 'dalle', category: 'ai',
        execute: async (sock, m, ctx) => {
            const p = ctx.text;
            if (!p) return ctx.reply(`❓ Usage: *.dalle <prompt>*\n\n${sig()}`);
            ctx.args[0] = 'generate'; // reuse generate
            const gen = module.exports.find(c => c.command === 'generate');
            return gen.execute(sock, m, ctx);
        }
    },

    // ── .story ───────────────────────────────────────────────────────────
    {
        command: 'story', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.story <theme/characters>*\nExample: _.story a brave lion and a clever fox_\n\n${sig()}`);
            await run(sock, m, '📖', async () => {
                const ans = await aiText(`Write a short, engaging story (200-300 words) about: ${text}. Make it entertaining with a clear beginning, middle, and end.`);
                reply(`📖 *Story Time*\n━━━━━━━━━━━━━━━━\n${ans}\n\n${sig()}`);
            }, reply);
        }
    },

    // ── .recipe ──────────────────────────────────────────────────────────
    {
        command: 'recipe', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.recipe <dish name>*\nExample: _.recipe ugali with beef stew_\n\n${sig()}`);
            await run(sock, m, '🍳', async () => {
                const ans = await aiText(`Give me a detailed recipe for: ${text}\nInclude: ingredients (with amounts), step-by-step instructions, cooking time, and serving tips.`);
                reply(`🍳 *Recipe: ${text}*\n━━━━━━━━━━━━━━━━\n${ans}\n\n${sig()}`);
            }, reply);
        }
    },

    // ── .teach ───────────────────────────────────────────────────────────
    {
        command: 'teach', category: 'ai',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.teach <topic>*\nExample: _.teach photosynthesis_\n\n${sig()}`);
            await run(sock, m, '📚', async () => {
                const ans = await aiText(`Explain "${text}" as a patient teacher would to a curious student. Use simple language, analogies, and examples. Include key points to remember.`);
                reply(box('📚', 'Teaching Mode', text, ans));
            }, reply);
        }
    },

    // ── .translate2 ──────────────────────────────────────────────────────
    {
        command: 'translate2', category: 'ai',
        execute: async (sock, m, { args, reply }) => {
            if (args.length < 2) return reply(`❓ Usage: *.translate2 <lang> <text>*\nExample: _.translate2 swahili Hello friend_\n\n${sig()}`);
            const lang = args[0];
            const txt  = args.slice(1).join(' ');
            await run(sock, m, '🌍', async () => {
                const ans = await aiText(`Translate this to ${lang}. Reply ONLY with the translation, nothing else:\n"${txt}"`);
                reply(`🌍 *Translation → ${lang}*\n━━━━━━━━━━━━━━━━\n*Original:* ${txt}\n*Translated:* ${ans}\n\n${sig()}`);
            }, reply);
        }
    },

];

};

// ── module: plugins/alive.js ───────────────────────────────────────────────
__bundleModules["plugins/alive"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
const config = require('./settings');
const os = require('os');
function runtime(s) { s=Number(s); const d=Math.floor(s/86400),h=Math.floor((s%86400)/3600),m=Math.floor((s%3600)/60),sc=Math.floor(s%60); return `${d}d ${h}h ${m}m ${sc}s`; }
module.exports = {
    command: 'alive', description: 'Check bot status', category: 'general',
    execute: async (sock, m, { reply }) => {
        await sock.sendMessage(m.chat, { react: { text: '⚡', key: m.key } });
        const ping = Date.now() - m.messageTimestamp * 1000;
        const msg =
`👁️ *𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 — System Status*
━━━━━━━━━━━━━━━━━━━━━
👤 *User:* ${m.pushName || 'User'}
⏱️ *Uptime:* ${runtime(process.uptime())}
💾 *RAM:* ${(process.memoryUsage().heapUsed/1024/1024).toFixed(1)}MB / ${(os.totalmem()/1024/1024/1024).toFixed(1)}GB
📶 *Ping:* ${ping}ms
🖥️ *Platform:* ${os.platform()} ${os.arch()}
🔖 *Version:* Alpha
👑 *Creator:* Liam
━━━━━━━━━━━━━━━━━━━━━
📡 https://whatsapp.com/channel/0029VbBeZTc1t90aZjks9v2S`;
        await sock.sendMessage(m.chat, { text: msg }, { quoted: m });
        await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } });
    }
};

};

// ── module: plugins/audio_tools.js ─────────────────────────────────────────
__bundleModules["plugins/audio_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — AUDIO TOOLS  (9 commands)
//  bass, blown, deep, earrape, reverse, robot, tomp3, toptt, volaudio
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const config = require('./settings');
const { exec } = require('child_process');
const fs   = require('fs');
const path = require('path');
const os   = require('os');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp   = () => path.join(os.tmpdir(), `liameyes_${Date.now()}`);

const runFF = (cmd) => new Promise((res, rej) => exec(cmd, e => e ? rej(e) : res()));

// Download media buffer from quoted message
const getAudio = async (sock, m) => {
    const q = m.quoted || m;
    const mime = (q.msg || q).mimetype || '';
    if (!mime.includes('audio') && !mime.includes('video'))
        throw new Error('Reply to an *audio* or *video* message!');
    return { buf: await sock.downloadMediaMessage(q), mime };
};

const sendAudio = async (sock, m, buf, caption) => {
    await sock.sendMessage(m.chat, {
        audio: buf, mimetype: 'audio/mpeg'
    }, { quoted: m });
};

// ffmpeg-based audio effects
const ffxEffect = async (sock, m, reply, label, emoji, filter) => {
    await sock.sendMessage(m.chat, { react: { text: emoji, key: m.key } }).catch(() => {});
    try {
        const { buf } = await getAudio(sock, m);
        const inp  = tmp() + '.mp3';
        const out  = tmp() + '_out.mp3';
        fs.writeFileSync(inp, buf);
        await runFF(`ffmpeg -y -i "${inp}" -af "${filter}" "${out}"`);
        const outBuf = fs.readFileSync(out);
        fs.unlinkSync(inp); fs.unlinkSync(out);
        await sendAudio(sock, m, outBuf, `${emoji} ${label} by LIAM EYES`);
        await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
    } catch (e) {
        await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
        reply(`❌ *${label} failed:* ${e.message}\n\n_Make sure you reply to an audio/video message_\n\n${sig()}`);
    }
};

module.exports = [

    // ── .tomp3 — convert any media to mp3 ──────────────────────────────────
    {
        command: 'tomp3', category: 'audio',
        execute: async (sock, m, { reply }) => {
            await sock.sendMessage(m.chat, { react: { text: '🎵', key: m.key } }).catch(() => {});
            try {
                const q = m.quoted || m;
                const mime = (q.msg || q).mimetype || '';
                if (!mime) return reply(`❗ Reply to an audio or video message!\n\n${sig()}`);
                const buf  = await sock.downloadMediaMessage(q);
                const inp  = tmp() + '.input';
                const out  = tmp() + '.mp3';
                fs.writeFileSync(inp, buf);
                await runFF(`ffmpeg -y -i "${inp}" -codec:a libmp3lame -qscale:a 2 "${out}"`);
                const outBuf = fs.readFileSync(out);
                fs.unlinkSync(inp); fs.unlinkSync(out);
                await sendAudio(sock, m, outBuf, '🎵 Converted to MP3 by LIAM EYES');
                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
            } catch (e) {
                await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
                reply(`❌ Conversion failed: ${e.message}\n\n${sig()}`);
            }
        }
    },

    // ── .bass ────────────────────────────────────────────────────────────────
    { command: 'bass', category: 'audio',
      execute: (s,m,{reply}) => ffxEffect(s,m,reply,'Bass Boost','🔊','bass=g=20,dynaudnorm=f=200') },

    // ── .deep ────────────────────────────────────────────────────────────────
    { command: 'deep', category: 'audio',
      execute: (s,m,{reply}) => ffxEffect(s,m,reply,'Deep Bass','🎚️','asetrate=44100*0.7,atempo=1.43,bass=g=15') },

    // ── .earrape ─────────────────────────────────────────────────────────────
    { command: 'earrape', category: 'audio',
      execute: (s,m,{reply}) => ffxEffect(s,m,reply,'Earrape','💥','acrusher=level_in=5:level_out=15:bits=8:mode=log:aa=1') },

    // ── .blown ───────────────────────────────────────────────────────────────
    { command: 'blown', category: 'audio',
      execute: (s,m,{reply}) => ffxEffect(s,m,reply,'Blown Out','📢','acrusher=level_in=8:level_out=18:bits=4:mode=log:aa=1,highpass=f=200') },

    // ── .robot ───────────────────────────────────────────────────────────────
    { command: 'robot', category: 'audio',
      execute: (s,m,{reply}) => ffxEffect(s,m,reply,'Robot Voice','🤖','afftfilt=real=\'hypot(re,im)*sin(0)\':imag=\'hypot(re,im)*cos(0)\':win_size=512:overlap=0.75') },

    // ── .reverse ─────────────────────────────────────────────────────────────
    { command: 'reverse', category: 'audio',
      execute: (s,m,{reply}) => ffxEffect(s,m,reply,'Reversed','⏪','areverse') },

    // ── .volaudio ────────────────────────────────────────────────────────────
    {
        command: 'volaudio', category: 'audio',
        execute: async (sock, m, { args, reply }) => {
            const vol = parseFloat(args[0]) || 2;
            if (vol < 0.1 || vol > 10) return reply(`❗ Volume must be between 0.1 and 10\nUsage: *.volaudio 2.5*\n\n${sig()}`);
            await ffxEffect(sock, m, reply, `Volume ×${vol}`, '🔉', `volume=${vol}`);
        }
    },

    // ── .toptt — text to speech ────────────────────────────────────────────
    {
        command: 'toptt', category: 'audio',
        execute: async (sock, m, { text, reply }) => {
            if (!text) return reply(`❓ Usage: *.toptt <text>*\nExample: _.toptt Hello, I am LIAM EYES!_\n\n${sig()}`);
            await sock.sendMessage(m.chat, { react: { text: '🔈', key: m.key } }).catch(() => {});
            try {
                const url = `https://api.sound.lol/tts?text=${encodeURIComponent(text)}&lang=en`;
                const { data } = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000 });
                await sendAudio(sock, m, Buffer.from(data), '🔈 TTS by LIAM EYES');
                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
            } catch {
                // Fallback: use Google TTS
                try {
                    const gUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(text.slice(0,200))}&tl=en&client=tw-ob`;
                    const { data } = await axios.get(gUrl, { responseType: 'arraybuffer', timeout: 10000, headers: { 'User-Agent': 'Mozilla/5.0' } });
                    await sendAudio(sock, m, Buffer.from(data), '🔈 TTS by LIAM EYES');
                    await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
                } catch (e2) {
                    await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
                    reply(`❌ TTS failed: ${e2.message}\n\n${sig()}`);
                }
            }
        }
    },

];

};

// ── module: plugins/auto_features.js ───────────────────────────────────────
__bundleModules["plugins/auto_features"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — AUTO FEATURES  (18 toggle commands)
//  alwaysonline, antibug, anticall, antidelete, antideletestatus, antiedit,
//  autobio, autoblock, autoreact, autoreactstatus, autoread, autorecord,
//  autorecordtyping, autotype, autoviewstatus, chatbot, antiflood, antiviewonce
//
//  Usage: .command on | .command off | .command (flip)
//  All owner-only.
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const config = require('./settings');

const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';

// Shared toggle engine — .cmd on | off | (no arg = show status)
const tog = async (feat, label, emoji, sock, m, ctx) => {
    if (!ctx.isCreator) return ctx.reply(config.message.owner);
    if (!config.features) config.features = {};

    const arg = (ctx.args[0] || '').toLowerCase();
    const current = !!config.features[feat];
    const cmd = ctx.cmdName || feat;

    // "status" / "info" shows state without changing it. No argument flips it.
    if (arg === 'status' || arg === 'info') {
        return ctx.reply(`${current ? '🟢' : '🔴'} *${label}*\n\nStatus: *${current ? '✅ ACTIVE' : '❌ OFF'}*\n\n_Use *.${cmd} on* / *.${cmd} off*_\n\n${sig()}`);
    }

    let on;
    if      (['on', 'enable', 'true', '1'].includes(arg))   on = true;
    else if (['off', 'disable', 'false', '0'].includes(arg)) on = false;
    else                                                      on = !current;

    if (on === current) {
        await sock.sendMessage(m.chat, { react: { text: on ? '✅' : 'ℹ️', key: m.key } }).catch(() => {});
        return ctx.reply(`${on ? '🟢' : '🔴'} *${label}* is already *${on ? '✅ ACTIVE' : '❌ OFF'}*\n\n${sig()}`);
    }

    config.features[feat] = on;
    try { config.saveFeatures && config.saveFeatures(); } catch (_) {}

    await sock.sendMessage(m.chat, { react: { text: on ? '✅' : '❌', key: m.key } }).catch(() => {});
    ctx.reply(
        on
            ? `${emoji} *${label}*\n\n🟢 *ACTIVE* — now running ✅\n\n${sig()}`
            : `${emoji} *${label}*\n\n🔴 *Turned OFF*\n\n${sig()}`
    );
};

// Helper to build a toggle command object
const mk = (cmd, feat, label, emoji) => ({
    command: cmd, category: 'settings', owner: true,
    execute: (s, m, ctx) => tog(feat, label, emoji, s, m, { ...ctx, cmdName: cmd }),
});

module.exports = [
    mk('alwaysonline',     'alwaysonline',    'Always Online',           '🟢'),
    mk('antibug',          'antibug',         'Anti Bug Protection',     '🛡️'),
    mk('anticall',         'anticall',        'Anti Call (Reject Calls)','📵'),
    mk('antidelete',       'antidelete',      'Anti Delete',             '🗑️'),
    mk('antideletestatus', 'antideletestatus','Anti Delete Status',      '📸'),
    mk('antiedit',         'antiedit',        'Anti Edit Logger',        '✏️'),
    mk('autobio',          'autobio',         'Auto Bio Update',         '📝'),
    mk('autoblock',        'autoblock',       'Auto Block Non-Contacts', '🚫'),
    mk('antiflood',        'antiflood',       'Anti Flood',              '🌊'),
    mk('antiviewonce',     'antiviewonce',    'Anti View Once',          '🔓'),
    mk('autoreact',        'autoreact',       'Auto React',              '❤️'),
    mk('autoreactstatus',  'autoreactstatus', 'Auto React to Status',    '😍'),
    mk('autoread',         'autoread',        'Auto Read Messages',      '👁️'),
    mk('autorecord',       'autorecording',   'Auto Recording',          '🎙️'),
    mk('autorecordtyping', 'autorecording',   'Auto Record + Typing',    '🎙️'),
    mk('autotype',         'autotyping',      'Auto Typing Indicator',   '⌨️'),
    mk('autoviewstatus',   'autoviewstatus',  'Auto View Status',        '👀'),
    mk('chatbot',          'chatbot',         'AI Chatbot',              '🤖'),
];

};

// ── module: plugins/bridge_run.js ──────────────────────────────────────────
__bundleModules["plugins/bridge_run"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES — bridge_run.js  (20-session edition)                   ║
// ║  .run <sessionId>  — spawn a bot instance (up to 20 simultaneous)      ║
// ║  .runstop <id>     — stop a running instance                           ║
// ║  .runlist          — list all running instances                        ║
// ║  .runrestart <id>  — force-restart a specific instance                 ║
// ║  .bridge <token>   — connect Telegram bridge                           ║
// ║  .webconnect <url> — connect website to bridge                         ║
// ════════════════════════════════════════════════════════════════════════════
'use strict';

const fs      = require('fs');
const path    = require('path');
const { fork } = require('child_process');
const config  = require('./settings');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat, { react:{text:e,key:m.key} }).catch(()=>{});
const sleep = ms => new Promise(r => setTimeout(r, ms));

const L = global._L || {
    ok:   m => console.log(`  ✔ ${m}`),
    warn: m => console.log(`  ⚠ ${m}`),
    err:  m => console.error(`  ✖ ${m}`),
    info: m => console.log(`  ℹ ${m}`),
};

// ── Global instance registry ───────────────────────────────────────────────
if (!global._liamInstances)   global._liamInstances   = new Map();
if (!global._liamBridge)      global._liamBridge       = { token:'', connected:false };
if (!global._liamWebConnect)  global._liamWebConnect   = { url:'', connected:false };

const instances = global._liamInstances;
const bridge    = global._liamBridge;
if (!bridge.token && config.bridgeToken) bridge.token = config.bridgeToken;
if (!bridge.token && process.env.BRIDGE_TOKEN) bridge.token = process.env.BRIDGE_TOKEN;
try { const _bf = path.join(__dirname, '.bridge_token'); if (!bridge.token && fs.existsSync(_bf)) bridge.token = fs.readFileSync(_bf, 'utf8').trim(); } catch (_) {}
if (bridge.token) bridge.connected = true;

// ── Hard cap: 20 concurrent sub-instances ─────────────────────────────────
// ── Hard cap: 50 concurrent sub-instances ────────────────────────────────
const MAX_INSTANCES = 50;

// ── Session decode ─────────────────────────────────────────────────────────
function decodeSession(sessionId) {
    const s   = (sessionId || '').trim();
    const b64 = s.replace(/^LIAM:?~/i, '');
    if (!b64 || b64 === s) return null;
    for (const enc of ['base64', 'base64url']) {
        try {
            const text = Buffer.from(b64, enc).toString('utf8');
            const obj  = JSON.parse(text);
            if (obj && (obj.noiseKey || obj.signedIdentityKey || obj.me || obj.registered !== undefined))
                return obj;
        } catch { /* try next */ }
    }
    return null;
}

// ── Instance health / state ────────────────────────────────────────────────
function instState(id) {
    return instances.get(id) || null;
}

// ── Spawn one child instance ──────────────────────────────────────────────
// Stability design:
//   • Staggered start (100ms×slot) prevents mass connection storms
//   • Exponential back-off capped at 3 min (not 1 min) for 50-session load
//   • MAX_RESTARTS bumped to 12 — Baileys sometimes needs >8 retries on flaky nets
//   • startTimer extended to 90s — Render/Railway cold starts can be slow
//   • Fatal exit codes (401 loggedOut, 403 badSession) skip restart entirely
//   • Child stdout/stderr filtered for noise; important lines forwarded
//   • sock.ws?.close() + ev.removeAllListeners() before any new fork attempt

// Codes that mean the session is permanently dead — never restart
const FATAL_EXIT_SIGNALS = new Set([]); // OOM kills (SIGKILL) are restarted like any other exit
const FATAL_STDOUT_PHRASES = [
    'bad session file',       // 403
    'device loggedout',       // 401
    'logged out',             // 401
    'multidevice not supported',
];

// Heap budget per sub-session: share ~55% of the container memory between all running sessions
function _childHeapMB() {
    let limit = require('os').totalmem() / 1048576;
    try { for (const p of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
        const v = fs.readFileSync(p, 'utf8').trim(); const n = Number(v) / 1048576;
        if (v && v !== 'max' && n > 32 && n < 65536) { limit = n; break; } } } catch (_) {}
    return Math.max(64, Math.min(512, Math.floor(limit * 0.55 / (instances.size + 1))));
}

function spawnChild(opts) {
    const {
        sock,
        m,
        instanceId,
        sessionDir,
        isRestart = false,
    } = opts;

    // ── Stagger: delay start by (slot index × 150ms) to avoid auth flood ──
    const slotIndex = instances.size;
    const staggerMs = isRestart ? 0 : slotIndex * 150;

    const _doSpawn = () => {
        const child = fork(path.join(__dirname, 'index.js'), [], {
            env: {
                ...process.env,
                LIAM_SESSION_DIR: sessionDir,
                LIAM_INSTANCE_ID: instanceId,
                LIAM_PARENT_JID:  m?.chat || '',
                // ── Clear ALL parent session vars — child must be isolated ──
                SESSION_ID:       '',
                LIAM_SESSION_ID:  '',
                PAIR_NUMBER:      '',
                PHONE_NUMBER:     '',
                LIAM_NUMBER:      '',
                // ── Increase Node.js heap for large multi-session deployments ──
                NODE_OPTIONS:     (process.env.NODE_OPTIONS || '') + ` --max-old-space-size=${_childHeapMB()} --expose-gc`,
            },
            detached: false,
            silent:   true,
        });

        const inst      = instances.get(instanceId) || {};
        const spawnedAt = Date.now();
        let started     = false;
        let fatalSeen   = false;
        let exitCount   = inst.exitCount || 0;
        let startTimer;

        const NOISE = [
            'EKEYTYPE','Bad MAC','rate-overlimit','item-not-found',
            'Socket connection timeout','write EPIPE','read ECONNRESET',
            'ECONNRESET','EPIPE','unexpected server response',
        ];

        // ── stdout: watch for ONLINE signal and fatal phrases ─────────────
        child.stdout?.on('data', d => {
            const txt = d.toString();
            const lines = txt.split('\n').map(l => l.trim()).filter(Boolean);
            for (const line of lines) {
                process.stdout.write(`[${instanceId}] ${line}\n`);
                if (!started && (line.includes('ONLINE') || line.includes('successfully connected') || line.includes('IS NOW ONLINE')))
                    started = true;
                if (FATAL_STDOUT_PHRASES.some(p => line.toLowerCase().includes(p)))
                    fatalSeen = true;
            }
        });

        child.stderr?.on('data', d => {
            const txt = d.toString();
            const lines = txt.split('\n').map(l => l.trim()).filter(Boolean);
            for (const line of lines) {
                if (!NOISE.some(x => line.includes(x)))
                    process.stderr.write(`[${instanceId}] ERR: ${line}\n`);
            }
        });

        // ── IPC: child sends CONNECTED once WhatsApp socket is open ──────
        child.on('message', async msg => {
            if (msg.type !== 'CONNECTED') return;
            started = true;
            clearTimeout(startTimer);
            const existing = instances.get(instanceId) || {};
            instances.set(instanceId, {
                ...existing,
                pid:        child.pid,
                child,
                num:        msg.number || '?',
                startedAt:  existing.startedAt || Date.now(),
                sessionDir,
                exitCount,
                status:     'online',
            });
            if (!isRestart && sock && m) {
                await sock.sendMessage(m.chat, {
                    text:
                        `✅ *Bot Instance Connected!*\n\n` +
                        `🆔 ID   : \`${instanceId}\`\n` +
                        `📱 Num  : *+${msg.number || '?'}*\n` +
                        `⚡ PID  : ${child.pid}\n` +
                        `📊 Total: *${instances.size} / ${MAX_INSTANCES}*\n\n` +
                        `━━━━━━━━━━━━━━━━━━━━━━\n\n${sig()}`
                }, { quoted: m }).catch(() => {});
            } else if (isRestart) {
                L.ok(`[${instanceId}] Reconnected (#${exitCount}) as +${msg.number || '?'}`);
            }
        });

        // ── child process error (fork failure) ────────────────────────────
        child.on('error', async e => {
            L.err(`[${instanceId}] fork error: ${e.message}`);
            if (!isRestart && sock && m)
                sock.sendMessage(m.chat, { text: `❌ Instance fork error: ${e.message}\n\n${sig()}` }, { quoted: m }).catch(() => {});
        });

        // ── child exit ────────────────────────────────────────────────────
        child.on('exit', (code, signal) => {
            clearTimeout(startTimer);
            const current = instances.get(instanceId);

            // ── Intentional stop (.runstop / SIGTERM) ─────────────────────
            if (!instances.has(instanceId) || signal === 'SIGTERM') {
                instances.delete(instanceId);
                L.warn(`[${instanceId}] Stopped cleanly (code=${code} sig=${signal})`);
                return;
            }

            // ── Fatal session (logged out / bad session) — never restart ──
            if (fatalSeen || code === 1 && fatalSeen) {
                try { fs.writeFileSync(path.join(sessionDir, '.dead'), String(Date.now())); } catch (_) {}   // don't auto-restore dead sessions
                instances.delete(instanceId);
                L.err(`[${instanceId}] Fatal session error — not restarting (logged out / bad session).`);
                if (sock && m)
                    sock.sendMessage(m.chat, {
                        text: `⛔ *Instance \`${instanceId}\` has a dead session.*\n\nLogged out or bad session — re-pair this number.\n\n${sig()}`
                    }, { quoted: m }).catch(() => {});
                return;
            }

            // ── OOM kill — don't spam restarts ────────────────────────────
            if (FATAL_EXIT_SIGNALS.has(signal)) {
                instances.delete(instanceId);
                L.err(`[${instanceId}] Killed by OS (${signal}) — likely OOM. Not restarting.`);
                return;
            }

            if (Date.now() - spawnedAt > 10 * 60 * 1000) exitCount = 0;   // it ran fine for a while — start the back-off over
            exitCount++;
            instances.set(instanceId, { ...current, status: 'crashed', exitCount, child: null, pid: null });

            // ── Auto-restart with exponential back-off ────────────────────
            // 12 attempts, cap at 3 min — enough to survive long WA server outages
            const MAX_RESTARTS = Infinity;   // never give up on a session
            if (exitCount <= MAX_RESTARTS) {
                const delay_ms = Math.min(3000 * Math.pow(1.7, Math.min(exitCount, 12) - 1), 180000);
                L.warn(`[${instanceId}] Exited (code=${code}). Restart in ${(delay_ms/1000).toFixed(0)}s (attempt ${exitCount}/${MAX_RESTARTS})`);
                setTimeout(() => {
                    if (!instances.has(instanceId)) return; // was stopped while waiting
                    instances.set(instanceId, { ...instances.get(instanceId), status: 'restarting' });
                    spawnChild({ sock, m, instanceId, sessionDir, isRestart: true });
                }, delay_ms);
            } else {
                instances.delete(instanceId);
                L.err(`[${instanceId}] Permanently failed after ${exitCount} restarts`);
                if (sock && m)
                    sock.sendMessage(m.chat, {
                        text: `💀 *Instance \`${instanceId}\` gave up after ${exitCount} restarts.*\n\nCheck the session or re-pair.\n\n${sig()}`
                    }, { quoted: m }).catch(() => {});
            }
        });

        // Update registry immediately
        instances.set(instanceId, {
            ...(instances.get(instanceId) || {}),
            pid:        child.pid,
            child,
            num:        (instances.get(instanceId) || {}).num || '?',
            startedAt:  (instances.get(instanceId) || {}).startedAt || Date.now(),
            sessionDir,
            exitCount,
            status:     'starting',
        });

        // ── Startup timeout: 90s (cold starts on free-tier can be slow) ──
        startTimer = setTimeout(() => {
            if (!started) {
                L.warn(`[${instanceId}] Startup timeout (90s) — session may be expired.`);
                child.kill('SIGKILL');          // not SIGTERM: the exit handler then restarts it instead of treating it as a manual stop
                if (!isRestart && sock && m)
                    sock.sendMessage(m.chat, {
                        text: `⏱️ Instance \`${instanceId}\` timed out after 90s — session may be expired.\n\n${sig()}`
                    }, { quoted: m }).catch(() => {});
            }
        }, 90000);

        return child;
    };

    // ── Stagger the actual fork to avoid auth flood ───────────────────────
    if (staggerMs > 0) {
        setTimeout(_doSpawn, staggerMs);
    } else {
        _doSpawn();
    }
}

// Bring every saved sub-session back after the main bot (re)starts
global._restoreInstances = () => {
    try {
        const base = path.join(__dirname, 'sessions');
        const ids = fs.existsSync(base) ? fs.readdirSync(base).filter(d => /^inst_/.test(d)) : [];
        let slot = 0;
        for (const id of ids) {
            const dir = path.join(base, id);
            if (!fs.existsSync(path.join(dir, 'creds.json')) || fs.existsSync(path.join(dir, '.dead')) || instances.has(id)) continue;
            instances.set(id, { sessionDir: dir, status: 'starting', exitCount: 0, startedAt: Date.now() });
            setTimeout(() => spawnChild({ sock: null, m: null, instanceId: id, sessionDir: dir, isRestart: true }), 5000 * slot++);
            L.ok(`[${id}] restoring saved session…`);
        }
    } catch (e) { L.err('restore sessions failed: ' + e.message); }
};

// ═════════════════════════════════════════════════════════════════════════════
//  .run <sessionId>
// ═════════════════════════════════════════════════════════════════════════════
async function runInstance(sock, m, ctx) {
    if (!ctx.isCreator) return ctx.reply(config.message.owner);

    const raw = ctx.args[0] || ctx.text;
    if (!raw) {
        return ctx.reply(
            `❓ *Usage:* \`.run <session_id>\`\n\n` +
            `Paste a LIAM:~ session ID to start a second bot instance.\n` +
            `Get session IDs: https://liam-scanner.onrender.com/pair\n\n` +
            `📊 Running: *${instances.size} / ${MAX_INSTANCES}*\n\n${sig()}`
        );
    }

    const decoded = decodeSession(raw);
    if (!decoded) {
        return ctx.reply(
            `❌ *Invalid session ID format.*\n\n` +
            `Expected format: \`LIAM:~...\`\n\n` +
            `Get one at: https://liam-scanner.onrender.com/pair\n` +
            `⚠️ Use a *different* phone number, not the same as this bot.\n\n${sig()}`
        );
    }

    // Guard: same number as parent
    const mainNum  = (sock.user?.id || '').replace(/:\d+@.*/, '');
    const childNum = (decoded?.me?.id || decoded?.me?.phone || '')
        .replace(/:\d+@.*/, '').replace('@s.whatsapp.net', '');
    if (childNum && mainNum && childNum === mainNum) {
        return ctx.reply(
            `❌ *Cannot run the same number twice!*\n\n` +
            `This session belongs to *+${mainNum}* — the same as the main bot.\n\n` +
            `👉 Pair a *different* phone number:\n` +
            `1. https://liam-scanner.onrender.com/pair\n` +
            `2. Enter a different number → copy LIAM:~\n` +
            `3. \`.run LIAM:~...\`\n\n${sig()}`
        );
    }

    // Hard cap check
    if (instances.size >= MAX_INSTANCES) {
        return ctx.reply(
            `🚫 *Maximum session cap reached!*\n\n` +
            `Hard limit: *${MAX_INSTANCES} instances*\n` +
            `Running now: *${instances.size}*\n\n` +
            `Stop one with \`.runstop <id>\` first.\n\n${sig()}`
        );
    }

    // Detect duplicate session (same creds already running)
    for (const [id, inst] of instances) {
        const existingCreds = path.join(inst.sessionDir || '', 'creds.json');
        try {
            const existing = JSON.parse(fs.readFileSync(existingCreds, 'utf8'));
            const exNum = (existing?.me?.id || '').replace(/:\d+@.*/, '').replace('@s.whatsapp.net','');
            if (exNum && childNum && exNum === childNum) {
                return ctx.reply(
                    `⚠️ *Session +${childNum} already running!*\n\n` +
                    `Instance ID: \`${id}\`\n` +
                    `Status: *${inst.status || 'online'}*\n\n` +
                    `Use \`.runstop ${id}\` to stop it first.\n\n${sig()}`
                );
            }
        } catch { /* no creds yet, skip */ }
    }

    const instanceId = `inst_${Date.now()}`;
    const sessionDir = path.join(__dirname, 'sessions', instanceId);
    fs.mkdirSync(sessionDir, { recursive: true });

    try {
        fs.writeFileSync(path.join(sessionDir, 'creds.json'), JSON.stringify(decoded));
    } catch(e) {
        return ctx.reply(`❌ Failed to write session: ${e.message}\n\n${sig()}`);
    }

    await react(sock, m, '🚀');
    await ctx.reply(
        `⏳ *Spawning bot instance…*\n\n` +
        `🆔 \`${instanceId}\`\n` +
        `📊 Slot: *${instances.size + 1} / ${MAX_INSTANCES}*\n\n${sig()}`
    );

    spawnChild({ sock, m, instanceId, sessionDir, isRestart: false });
}

// ═════════════════════════════════════════════════════════════════════════════
//  .runstop <id>
// ═════════════════════════════════════════════════════════════════════════════
async function runStop(sock, m, ctx) {
    if (!ctx.isCreator) return ctx.reply(config.message.owner);
    const id = ctx.args[0];
    if (!id) return ctx.reply(`❓ Usage: *.runstop <instance_id>*\n\n${sig()}`);

    const inst = instances.get(id);
    if (!inst) return ctx.reply(`❌ Instance \`${id}\` not found.\n\nUse *.runlist* to see running instances.\n\n${sig()}`);

    // Mark deleted BEFORE killing so exit handler skips auto-restart
    instances.delete(id);
    try { inst.child?.kill('SIGTERM'); } catch(_) {}

    // Clean up session dir
    try {
        const sd = inst.sessionDir;
        if (sd && fs.existsSync(sd)) fs.rmSync(sd, { recursive: true, force: true });
    } catch(_) {}

    await react(sock, m, '🛑');
    ctx.reply(
        `🛑 *Instance Stopped*\n\n` +
        `🆔 \`${id}\`\n` +
        `📱 +${inst.num || '?'}\n` +
        `📊 Running: *${instances.size} / ${MAX_INSTANCES}*\n\n${sig()}`
    );
}

// ═════════════════════════════════════════════════════════════════════════════
//  .runrestart <id>
// ═════════════════════════════════════════════════════════════════════════════
async function runRestart(sock, m, ctx) {
    if (!ctx.isCreator) return ctx.reply(config.message.owner);
    const id = ctx.args[0];
    if (!id) return ctx.reply(`❓ Usage: *.runrestart <instance_id>*\n\n${sig()}`);

    const inst = instances.get(id);
    if (!inst) return ctx.reply(`❌ Instance \`${id}\` not found.\n\n${sig()}`);

    // Kill current child without removing from registry
    try { inst.child?.kill('SIGTERM'); } catch(_) {}
    inst.exitCount = 0;
    inst.status    = 'restarting';
    instances.set(id, inst);

    await react(sock, m, '🔄');
    await ctx.reply(`🔄 *Restarting \`${id}\`…*\n\n${sig()}`);

    setTimeout(() => {
        spawnChild({ sock, m, instanceId: id, sessionDir: inst.sessionDir, isRestart: true });
    }, 2000);
}

// ═════════════════════════════════════════════════════════════════════════════
//  .runlist
// ═════════════════════════════════════════════════════════════════════════════
async function runList(sock, m, ctx) {
    if (!ctx.isCreator) return ctx.reply(config.message.owner);

    if (instances.size === 0) {
        return ctx.reply(`📋 *No running instances.*\n\nStart one with *.run <session_id>*\n\n${sig()}`);
    }

    const lines = [];
    let idx = 1;
    for (const [id, inst] of instances) {
        const upSec = inst.startedAt ? Math.floor((Date.now() - inst.startedAt)/1000) : 0;
        const upStr = upSec >= 3600
            ? `${Math.floor(upSec/3600)}h ${Math.floor(upSec%3600/60)}m`
            : `${Math.floor(upSec/60)}m ${upSec%60}s`;
        const statusIcon = {
            online:     '🟢', starting: '🟡', restarting: '🔄',
            crashed:    '🔴', stopped:   '⚫',
        }[inst.status || 'online'] || '❓';
        lines.push(
            `${idx}. ${statusIcon} *+${inst.num || '?'}*\n` +
            `   🆔 \`${id}\`\n` +
            `   ⏱️ Up: ${upStr}  💥 Crashes: ${inst.exitCount || 0}`
        );
        idx++;
    }

    ctx.reply(
        `📋 *Running Instances — LIAM EYES*\n` +
        `━━━━━━━━━━━━━━━━━━━━━━\n` +
        `📊 *${instances.size} / ${MAX_INSTANCES}* slots used\n\n` +
        lines.join('\n\n') +
        `\n\n${sig()}`
    );
}

// ═════════════════════════════════════════════════════════════════════════════
//  .bridge <token>
// ═════════════════════════════════════════════════════════════════════════════
function saveBridgeToken(token) {
    bridge.token = token;
    bridge.connected = true;
    config.bridgeToken = token;
    try { fs.writeFileSync(path.join(__dirname, '.bridge_token'), token); } catch(_) {}
    try {
        const sp = path.join(__dirname, 'settings.js');
        let src = fs.readFileSync(sp, 'utf8');
        src = src.replace(/bridgeToken:\s*[\"'][^\"']*[\"']/, `bridgeToken: "${token}"`);
        fs.writeFileSync(sp, src);
    } catch(_) {}
    try { const br = __bundleRequire('library/bridge'); if (br.setToken) br.setToken(token); } catch(_) {}
}

// .bridgetoken — generate ONE token used by both the WhatsApp bot and the Telegram bot
async function genBridgeToken(sock, m, ctx) {
    if (!ctx.isCreator) return ctx.reply(config.message.owner);
    const token = 'LIAM-BRIDGE-' + require('crypto').randomBytes(16).toString('hex');
    await react(sock, m, '🔑');
    saveBridgeToken(token);
    const base = (config.publicUrl || process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
    const url  = base ? base + '/bridge' : '<your-bot-url>/bridge';
    ctx.reply(
        `🔑 *Bridge token generated*\n\n` +
        `\`${token}\`\n\n` +
        `🌐 URL: \`${url}\`\n\n` +
        `*In your Telegram bot send:*\n\`/link ${token} ${url}\`\n\n` +
        `_Same token works on both sides. WhatsApp side is already linked._\n` +
        `_On Render, also set env BRIDGE_TOKEN so it survives redeploys._\n\n${sig()}`
    );
}

async function runBridge(sock, m, ctx) {
    if (!ctx.isCreator) return ctx.reply(config.message.owner);
    const token = (ctx.args[0] || '').trim();
    if (!token || !token.startsWith('LIAM-BRIDGE-')) {
        return ctx.reply(
            `❓ *Usage:* \`.bridge <token>\`\n\n` +
            `Get token from Telegram: @liameyesrelay_bot → /watoken\n` +
            `Then: \`.bridge LIAM-BRIDGE-xxxx\`\n\n${sig()}`
        );
    }
    await react(sock, m, '🌉');
    bridge.token = token;
    bridge.connected = true;
    config.bridgeToken = token;
    try {
        const sp = path.join(__dirname, 'settings.js');
        let src = fs.readFileSync(sp, 'utf8');
        src = src.replace(/bridgeToken:\s*["'][^"']*["']/, `bridgeToken: "${token}"`);
        fs.writeFileSync(sp, src);
    } catch(_) {}
    try { const br = __bundleRequire('library/bridge'); if (br.setToken) br.setToken(token); } catch(_) {}
    ctx.reply(
        `✅ *Telegram Bridge Connected!*\n\n` +
        `🔑 Token: \`${token.slice(0,20)}…\`\n\n` +
        `_Messages from WA will now forward to Telegram_\n\n${sig()}`
    );
}

// ═════════════════════════════════════════════════════════════════════════════
//  .webconnect <url>
// ═════════════════════════════════════════════════════════════════════════════
async function webConnect(sock, m, ctx) {
    if (!ctx.isCreator) return ctx.reply(config.message.owner);
    const url = (ctx.args[0] || '').trim();
    if (!url || !url.startsWith('http')) {
        return ctx.reply(`❓ *Usage:* \`.webconnect <url>\`\n\nExample: \`.webconnect https://my-site.com/bridge\`\n\n${sig()}`);
    }
    await react(sock, m, '🌐');
    global._liamWebConnect = { url, connected: true };
    ctx.reply(`✅ *Web Bridge Connected!*\n\n🌐 \`${url}\`\n\n${sig()}`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  Plugin exports
// ═════════════════════════════════════════════════════════════════════════════
module.exports = [
    {
        command: 'run', category: 'multisession', owner: true,
        description: 'Spawn a new bot instance (.run <LIAM:~session>)',
        execute: runInstance,
    },
    {
        command: 'runstop', category: 'multisession', owner: true,
        description: 'Stop a running bot instance (.runstop <id>)',
        execute: runStop,
    },
    {
        command: 'runlist', category: 'multisession', owner: true,
        description: 'List all running bot instances',
        execute: runList,
    },
    {
        command: 'runrestart', category: 'multisession', owner: true,
        description: 'Force-restart a specific instance (.runrestart <id>)',
        execute: runRestart,
    },
    {
        command: 'bridgetoken', category: 'multisession', owner: true,
        description: 'Generate a token shared by WhatsApp + Telegram bot',
        execute: genBridgeToken,
    },
    {
        command: 'tgtoken', category: 'multisession', owner: true,
        description: 'Alias of .bridgetoken',
        execute: genBridgeToken,
    },
    {
        command: 'bridge', category: 'multisession', owner: true,
        description: 'Link Telegram bot (.bridge <LIAM-BRIDGE-token>)',
        execute: runBridge,
    },
    {
        command: 'webconnect', category: 'multisession', owner: true,
        description: 'Connect website to bridge (.webconnect <url>)',
        execute: webConnect,
    },
];

};

// ── module: plugins/cool_features.js ───────────────────────────────────────
__bundleModules["plugins/cool_features"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// Cool Extra Features — sticker, tts, weather, quote, fact, joke, calculator, qr, translate
const config = require('./settings');
const axios  = require('axios');

module.exports = [

{
        command: 'toimg', description: 'Convert sticker to image', category: 'tools',
        execute: async (sock, m, { reply }) => {
            const q = m.quoted || m;
            if (!(q?.msg?.mimetype || '').includes('webp')) return reply('❗ Reply to a sticker!');
            try {
                const buf = await sock.downloadMediaMessage(q.msg || q);
                await sock.sendMessage(m.chat, { image: buf, caption: '🖼️ *Converted!*\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒' }, { quoted: m });
                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } });
            } catch (e) { reply('❌ ' + e.message); }
        }
    },
    {
        command: 'fact', description: 'Random interesting fact', category: 'fun',
        execute: async (sock, m, { reply }) => {
            try {
                const { data } = await axios.get('https://uselessfacts.jsph.pl/random.json?language=en', { timeout: 5000 });
                reply(`💡 *Random Fact*\n\n${data.text}\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);
            } catch (_) { reply('💡 Did you know? Honey never spoils — archaeologists have found 3000-year-old honey in Egyptian tombs!'); }
        }
    },
    {
        command: 'joke', description: 'Random joke', category: 'fun',
        execute: async (sock, m, { reply }) => {
            try {
                const { data } = await axios.get('https://official-joke-api.appspot.com/random_joke', { timeout: 5000 });
                reply(`😂 *Joke Time*\n\n*${data.setup}*\n\n${data.punchline}\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);
            } catch (_) { reply('😂 Why don\'t scientists trust atoms? Because they make up everything!'); }
        }
    },
    {
        command: 'quote', description: 'Random inspirational quote', category: 'fun',
        execute: async (sock, m, { reply }) => {
            const quotes = [
                ['The only way to do great work is to love what you do.','Steve Jobs'],
                ['Stay hungry, stay foolish.','Steve Jobs'],
                ['In the middle of every difficulty lies opportunity.','Albert Einstein'],
                ['It does not matter how slowly you go as long as you do not stop.','Confucius'],
                ['The secret of getting ahead is getting started.','Mark Twain'],
                ['Life is what happens when you\'re busy making other plans.','John Lennon'],
                ['The future belongs to those who believe in the beauty of their dreams.','Eleanor Roosevelt'],
                ['You miss 100% of the shots you don\'t take.','Wayne Gretzky'],
                ['Whether you think you can or you think you can\'t, you\'re right.','Henry Ford'],
                ['The best time to plant a tree was 20 years ago. The second best is now.','Chinese Proverb']
            ];
            const [q, a] = quotes[~~(Math.random() * quotes.length)];
            reply(`✨ *Quote of the Moment*\n\n"${q}"\n\n— *${a}*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);
        }
    },
    {
        command: 'calc', description: 'Calculator — evaluate math expression', category: 'tools',
        execute: async (sock, m, { text, prefix, reply }) => {
            if (!text) return reply(`🔢 Usage: *${prefix}calc 5 * 9 + 3*`);
            try {
                const safe = text.replace(/[^0-9+\-*/.()%^ ]/g,'');
                const result = Function(`"use strict"; return (${safe})`)();
                reply(`🔢 *Calculator*\n\n\`${text}\`\n\n= *${result}*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);
            } catch (_) { reply('❌ Invalid expression!'); }
        }
    },
{
        command: 'tts', description: 'Text to speech (audio)', category: 'tools',
        execute: async (sock, m, { text, prefix, reply }) => {
            if (!text) return reply(`🔊 Usage: *${prefix}tts Hello World*`);
            await sock.sendMessage(m.chat, { react: { text: '🔊', key: m.key } });
            try {
                const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(text)}&tl=en&client=tw-ob`;
                await sock.sendMessage(m.chat, { audio: { url }, mimetype: 'audio/mpeg', ptt: true }, { quoted: m });
                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } });
            } catch (_) { reply('❌ TTS failed. Try a shorter text.'); }
        }
    },
    {
        command: 'time', description: 'Current time for a timezone/city', category: 'tools',
        execute: async (sock, m, { text, reply }) => {
            const tz = text || 'Africa/Nairobi';
            try {
                const now = new Date().toLocaleString('en-US', { timeZone: tz, dateStyle: 'full', timeStyle: 'long' });
                reply(`🕒 *Time — ${tz}*\n\n${now}\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);
            } catch (_) { reply('❌ Invalid timezone. Use format like *Africa/Nairobi* or *America/New_York*'); }
        }
    },
    {
        command: 'speed', description: 'Test bot response speed', category: 'general',
        execute: async (sock, m, { reply }) => {
            const start = Date.now();
            await sock.sendMessage(m.chat, { react: { text: '⚡', key: m.key } });
            const ping = Date.now() - start;
            const mem = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);
            reply(`⚡ *Speed Test*\n\n> 🏓 Response: ${ping}ms\n> 💾 RAM Used: ${mem}MB\n> 🕒 ${new Date().toLocaleString()}\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);
        }
    },
    {
        command: 'info', description: 'Get info about a WhatsApp user (reply/mention)', category: 'tools',
        execute: async (sock, m, { reply, quoted }) => {
            const target = m.quoted?.sender || m.mentionedJid?.[0] || m.sender;
            const num = target.split('@')[0];
            let pp = config.thumbUrl;
            try { pp = await sock.profilePictureUrl(target, 'image'); } catch (_) {}
            await sock.sendMessage(m.chat, {
                image: { url: pp },
                caption:
                    `👤 *User Info*\n` +
                    `━━━━━━━━━━━━━━━━\n` +
                    `> 📱 *Number:* +${num}\n` +
                    `> 🔗 *JID:* ${target}\n` +
                    `> 💬 *WA.me:* wa.me/${num}\n` +
                    `━━━━━━━━━━━━━━━━\n` +
                    `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`
            }, { quoted: m });
        }
    },
    {
        command: 'profilepic', description: 'Get profile picture of user', category: 'tools',
        execute: async (sock, m, { reply }) => {
            const target = m.quoted?.sender || m.mentionedJid?.[0] || m.sender;
            try {
                const pp = await sock.profilePictureUrl(target, 'image');
                await sock.sendMessage(m.chat, { image: { url: pp }, caption: `📸 Profile Picture\n+${target.split('@')[0]}\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒` }, { quoted: m });
            } catch (_) { reply('❌ No profile picture available or privacy settings block it.'); }
        }
    }
];

};

// ── module: plugins/dominate.js ────────────────────────────────────────────
__bundleModules["plugins/dominate"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
'use strict';
const fs   = require('fs');
const path = require('path');
const config = require('./settings');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

const _DFILE = path.join(__dirname, 'Resources', 'dominate.json');
const _dLoad = () => { try { return JSON.parse(fs.readFileSync(_DFILE, 'utf8')); } catch { return {}; } };
const _dSave = d  => { try { fs.writeFileSync(_DFILE, JSON.stringify(d, null, 2)); } catch {} };
let _dom = _dLoad();
const ds = {
    get:    jid     => _dom[jid] || null,
    set: (jid, obj) => { _dom[jid] = obj; _dSave(_dom); },
    del:    jid     => { delete _dom[jid]; _dSave(_dom); },
};

module.exports._ds = ds;

module.exports = [
{
    command: 'dominate', category: 'group', group: true,
    execute: async (sock, m, ctx) => {
        if (!ctx.isCreator && !ctx.isAdmins) return ctx.reply(`⚠️ Admins only!\n\n${sig()}`);
        const arg = (ctx.args[0] || '').toLowerCase();
        const jid = m.chat;
        const current = !!ds.get(jid);
        const on = arg === 'on' ? true : arg === 'off' ? false : !current;

        if (on === current && (arg === 'on' || arg === 'off')) {
            await react(sock, m, on ? '✅' : 'ℹ️');
            return ctx.reply(`👑 *Dominate* is already *${on ? '✅ ON' : '❌ OFF'}*\n\n${sig()}`);
        }

        if (on) {
            ds.set(jid, { blocked: 0, on: Date.now() });
            await react(sock, m, '👑');
            return ctx.reply(
                `👑 *Dominate*\n\n╔═══════════════════╗\n║  ✅  E N A B L E D  ║\n╚═══════════════════╝\n\n_LIAM EYES is now the only active bot._\n_Other bot commands deleted._\n\n${sig()}`
            );
        } else {
            ds.del(jid);
            await react(sock, m, '❌');
            return ctx.reply(
                `👑 *Dominate*\n\n╔══════════════════════╗\n║  ❌  D I S A B L E D  ║\n╚══════════════════════╝\n\n_Normal mode restored._\n\n${sig()}`
            );
        }
    }
},
];

};

// ── module: plugins/download_tools.js ──────────────────────────────────────
__bundleModules["plugins/download_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ═══════════════════════════════════════════════════════════════════════════
// ║  LIAM EYES — download_tools.js  (all free APIs, no keys needed)       ║
// ═══════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const config = require('./settings');

const sig    = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react  = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});
const UA     = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0';
const ctxAd  = (title, body) => ({ externalAdReply:{
    title, body, thumbnailUrl: config.thumbUrl,
    sourceUrl: config.pairingSite, mediaType:1
}});

const dlFail = (e) => String(e?.message || e).split('\n')[0].slice(0, 220);
const runSocial = async (sock, m, text, reply, opts) => {
    const { emoji, label, audio } = opts;
    const url = (text || '').trim().split(/\s+/)[0];
    await react(sock, m, emoji);
    try {
        const dl = await MEDIA.socialDownload(url, { audio: !!audio });
        await MEDIA.sendDownloaded(sock, m, dl, `${emoji} *${label}*${dl.title && dl.title !== 'media' ? `\n${dl.title.slice(0, 120)}` : ''}\n\n${sig()}`);
        await react(sock, m, '✅');
    } catch (e) {
        await react(sock, m, '❌');
        reply(`❌ ${label} failed: ${dlFail(e)}\n\n${sig()}`);
    }
};
const socialCmd = (command, usage, opts) => ({
    command, category: 'download',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❓ *.${command} <url>*\n${usage}\n\n${sig()}`);
        return runSocial(sock, m, text, reply, opts);
    }
});

module.exports = [

socialCmd('tiktok',      '_TikTok video or photo post_',                 { emoji: '🎵', label: 'TikTok' }),
socialCmd('tiktokaudio', '_Sound of a TikTok_',                          { emoji: '🎵', label: 'TikTok audio', audio: true }),
socialCmd('instagram',   '_Only public posts/reels_',                    { emoji: '📸', label: 'Instagram' }),
socialCmd('facebook',    '_Public videos/reels_',                        { emoji: '📘', label: 'Facebook' }),
socialCmd('twitter',     '_Tweet with video/image_',                     { emoji: '🐦', label: 'Twitter/X' }),

// ── .song / song2 ─────────────────────────────────────────────────────────

{
    command:'song2', category:'audio',
    execute: async (sock,m,ctx) => {
        const pl = [].concat(__bundleRequire('plugins/play')).find(p=>p.command==='play2');
        return pl?.execute(sock,m,ctx);
    }
},

// ── .video / videodoc ─────────────────────────────────────────────────────

{
    command:'videodoc', category:'video',
    execute: async (sock,m,{text,reply}) => {
        if (!text) return reply(`❓ *.videodoc <name or URL>*\n_Sends video as file_\n\n${sig()}`);
        await react(sock,m,'📄');
        try {
            const {dlVideo} = __bundleRequire('library/dl');
            const yts = require('yt-search');
            let vid;
            if (/^https?:\/\//i.test(text)) vid={url:text,title:'Video'};
            else { const r=await yts(text); vid=r.videos?.[0]; if(!vid) throw new Error('No results'); }
            const result = await dlVideo(vid.url,'360');
            await sock.sendMessage(m.chat,{
                document:{url:result.url},mimetype:'video/mp4',
                fileName:`${(result.title||vid.title||'video').slice(0,50)}.mp4`,
                caption:`📄 *${result.title||vid.title}*\n\n${sig()}`
            },{quoted:m});
            await react(sock,m,'✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ Failed: ${e.message}\n\n${sig()}`); }
    }
},

// ── .image — search or download ───────────────────────────────────────────
{
    command:'image', category:'image',
    execute: async (sock,m,{text,reply}) => {
        if (!text) return reply(`❓ *.image <search term or URL>*\n\n${sig()}`);
        await react(sock,m,'🖼️');
        try {
            let url;
            if (/^https?:\/\//i.test(text)) {
                url = text;
            } else {
                // Use Unsplash source (no key needed)
                url = `https://source.unsplash.com/800x600/?${encodeURIComponent(text)}&t=${Date.now()}`;
            }
            await sock.sendMessage(m.chat,{image:{url},caption:`🖼️ *${text}*\n\n${sig()}`},{quoted:m});
            await react(sock,m,'✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ Image failed: ${e.message}\n\n${sig()}`); }
    }
},

// ── .apk ─────────────────────────────────────────────────────────────────
{
    command:'apk', category:'download',
    execute: async (sock,m,{text,reply}) => {
        if (!text) return reply(`❓ *.apk <app name>*\n\n${sig()}`);
        await react(sock,m,'📱');
        try {
            const q = encodeURIComponent(text);
            reply(`📱 *APK Search: ${text}*\n\n🔗 APKPure: https://apkpure.com/search?q=${q}\n🔗 APKMirror: https://www.apkmirror.com/?post_type=app_release&searchtype=app&s=${q}\n\n⚠️ _Only download from trusted sources!_\n\n${sig()}`);
            await react(sock,m,'✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ APK search failed\n\n${sig()}`); }
    }
},

// ── .gdrive ───────────────────────────────────────────────────────────────
{
    command:'gdrive', category:'download',
    execute: async (sock,m,{text,reply}) => {
        if (!text) return reply(`❓ *.gdrive <google drive url>*\n\n${sig()}`);
        await react(sock,m,'📁');
        try {
            const match = text.match(/[-\w]{25,}/);
            if (!match) throw new Error('Invalid Google Drive URL — paste full share link');
            const id  = match[0];
            const url = `https://drive.google.com/uc?export=download&id=${id}`;
            reply(`📁 *Google Drive*\n\nDirect download link:\n${url}\n\n_Tap to download_\n\n${sig()}`);
            await react(sock,m,'✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}\n\n${sig()}`); }
    }
},

// ── .gitclone ─────────────────────────────────────────────────────────────
{
    command:'gitclone', category:'download',
    execute: async (sock,m,{text,reply}) => {
        if (!text) return reply(`❓ *.gitclone <github url>*\n\n${sig()}`);
        await react(sock,m,'🐙');
        try {
            const match = text.match(/github\.com\/([^/]+)\/([^/\s?#]+)/);
            if (!match) throw new Error('Invalid GitHub URL');
            const [,user,repo] = match;
            const {data} = await axios.get(`https://api.github.com/repos/${user}/${repo}`,{timeout:10000});
            const zipUrl = `https://github.com/${user}/${repo}/archive/refs/heads/${data.default_branch||'main'}.zip`;
            reply(`🐙 *${data.full_name}*\n\n⭐ ${data.stargazers_count}  🍴 ${data.forks_count}  📝 ${data.language||'?'}\n${data.description||''}\n\n📦 ZIP: ${zipUrl}\n\n${sig()}`);
            await react(sock,m,'✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}\n\n${sig()}`); }
    }
},

// ── .itunes ───────────────────────────────────────────────────────────────
{
    command:'itunes', category:'search',
    execute: async (sock,m,{text,reply}) => {
        if (!text) return reply(`❓ *.itunes <song name>*\n\n${sig()}`);
        await react(sock,m,'🍎');
        try {
            const {data} = await axios.get(`https://itunes.apple.com/search?term=${encodeURIComponent(text)}&entity=song&limit=5`,{timeout:10000});
            if (!data.results?.length) throw new Error('No results');
            const list = data.results.slice(0,5).map((r,i)=>
                `*${i+1}.* ${r.trackName} — ${r.artistName}\n   💿 ${r.collectionName||''} (${new Date(r.releaseDate||0).getFullYear()})\n   🎧 Preview: ${r.previewUrl||'none'}`
            ).join('\n\n');
            reply(`🍎 *iTunes: ${text}*\n\n${list}\n\n${sig()}`);
            await react(sock,m,'✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ iTunes failed: ${e.message}\n\n${sig()}`); }
    }
},

// ── .mediafire ────────────────────────────────────────────────────────────
{
    command:'mediafire', category:'download',
    execute: async (sock,m,{text,reply}) => {
        if (!text) return reply(`❓ *.mediafire <mediafire url>*\n\n${sig()}`);
        await react(sock,m,'🗂️');
        try {
            const key = text.split('/').filter(Boolean).pop()?.split('?')[0];
            if (!key) throw new Error('Invalid MediaFire URL');
            const {data} = await axios.get(`https://www.mediafire.com/api/1.5/file/get_info.php?quick_key=${key}&response_format=json`,{timeout:15000});
            const file = data?.response?.file_info;
            if (!file) throw new Error('File not found or link is private');
            const size = (file.size/1024/1024).toFixed(2);
            const dl   = file.links?.normal_download;
            reply(`🗂️ *MediaFire*\n\n📄 ${file.filename}\n📦 ${size} MB\n\n⬇️ ${dl}\n\n${sig()}`);
            await react(sock,m,'✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ MediaFire: ${e.message}\n\n${sig()}`); }
    }
},

// ── .savestatus ───────────────────────────────────────────────────────────

// ── .download ─────────────────────────────────────────────────────────────
{
    command:'download', category:'download',
    execute: async (sock,m,{text,reply}) => {
        if (!text) return reply(`❓ *.download <url>*\n_Any direct file link, or a TikTok/Instagram/Facebook/X/YouTube link_\n\n${sig()}`);
        const url = text.trim().split(/\s+/)[0];
        await react(sock,m,'⬇️');
        try {
            if (/\.(mp4|mp3|m4a|jpe?g|png|webp|gif|pdf|zip|apk|docx?|xlsx?|pptx?)(\?|$)/i.test(url)) {
                const buf = await MEDIA.fetchBuffer(url);
                const ft  = await FileType.fromBuffer(buf).catch(()=>null);
                const mime = ft?.mime || 'application/octet-stream';
                const ext  = ft?.ext || (url.split('?')[0].split('.').pop() || 'bin');
                if (mime.startsWith('image/')) await sock.sendMessage(m.chat,{image:buf,caption:`⬇️ Downloaded\n\n${sig()}`},{quoted:m});
                else if (mime.startsWith('video/')) await sock.sendMessage(m.chat,{video:buf,caption:`⬇️ Downloaded\n\n${sig()}`},{quoted:m});
                else if (mime.startsWith('audio/')) await sock.sendMessage(m.chat,{audio:buf,mimetype:mime},{quoted:m});
                else await sock.sendMessage(m.chat,{document:buf,fileName:`download.${ext}`,mimetype:mime,caption:`⬇️ Downloaded\n\n${sig()}`},{quoted:m});
            } else {
                const dl = await MEDIA.socialDownload(url);
                await MEDIA.sendDownloaded(sock, m, dl, `⬇️ *${(dl.title||'Downloaded').slice(0,100)}*\n\n${sig()}`);
            }
            await react(sock,m,'✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ Download failed: ${dlFail(e)}\n\n${sig()}`); }
    }
},

// ── .pin (image search) ────────────────────────────────────────────────────
// NOTE: source.unsplash.com (the old endpoint) was shut down — replaced with
// Openverse, a free/no-key CC-licensed image search API.
{
    command:'pin', category:'image',
    execute: async (sock,m,{text,reply}) => {
        if (!text) return reply(`❓ *.pin <search term>*\n\n${sig()}`);
        await react(sock,m,'📌');
        try {
            const axios = require('axios');
            const { data } = await axios.get('https://api.openverse.engineering/v1/images/', {
                params: { q: text, page_size: 20 }, timeout: 15000,
            });
            const pics = (data?.results || []).filter(p => p.url);
            if (!pics.length) throw new Error('No images found for that search.');
            const pick = pics[Math.floor(Math.random() * pics.length)];
            await sock.sendMessage(m.chat, { image: { url: pick.url }, caption: `📌 *${text}*\n\n${sig()}` }, { quoted: m });
            await react(sock,m,'✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ Failed: ${e.message}\n\n${sig()}`); }
    }
},

// ── .telesticker ─────────────────────────────────────────────────────────
{
    command:'telesticker', category:'download',
    execute: async (sock,m,{text,reply}) => {
        reply(`🎭 *Telegram Sticker Packs*\n\nTo get stickers from Telegram:\n1️⃣ Open @Stickers bot on Telegram\n2️⃣ Send /addsticker to start\n\nOr use WebP converter: https://ezgif.com/webp-to-png\n\n${sig()}`);
    }
},

];

};

// ── module: plugins/ephoto_tools.js ────────────────────────────────────────
__bundleModules["plugins/ephoto_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — EPHOTO360 TOOLS  (34 commands)
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const config = require('./settings');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (sock, m, e) => sock.sendMessage(m.chat, { react: { text: e, key: m.key } }).catch(() => {});

// ── Ephoto360 API wrapper ─────────────────────────────────────────────────
const ephoto = async (endpoint, text) => {
    const { data } = await axios.get(`https://api.ephoto360.com/${endpoint}?text=${encodeURIComponent(text)}`,
        { timeout: 25000, headers: { 'User-Agent': 'LIAM-EYES/2.0' } });
    return data?.imageUrl || data?.result || data?.url || data?.image;
};

// ── AI image-text generator (pollinations-based) ─────────────────────────
const genTextEffect = async (style, text) => {
    const prompt = `${style} text effect design with the text "${text}", high quality, digital art`;
    return `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=800&height=400&nologo=true&seed=${Date.now()}`;
};

// ── Send result image ─────────────────────────────────────────────────────
const sendResult = async (sock, m, reply, url, label, text) => {
    if (!url) throw new Error('No image URL returned');
    await sock.sendMessage(m.chat, {
        image: { url },
        caption: `✨ *${label}*\n📝 Text: _${text}_\n\n${sig()}`,
        contextInfo: { externalAdReply: {
            title: `𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 — ${label}`, body: '👁️ EPhoto360 Effect',
            thumbnailUrl: config.thumbUrl, sourceUrl: config.pairingSite, mediaType: 1,
        }},
    }, { quoted: m });
};

// ── Build a command for each EPhoto style ────────────────────────────────
const makeCmd = (command, category, label, style, apiPath) => ({
    command, category,
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❓ Usage: *.${command} <text>*\nExample: _.${command} LIAM EYES_\n\n${sig()}`);
        await react(sock, m, '🎨');
        try {
            let url;
            if (apiPath) {
                try { url = await ephoto(apiPath, text); } catch (_) {}
            }
            if (!url) url = await genTextEffect(style, text);
            await sendResult(sock, m, reply, url, label, text);
            await react(sock, m, '✅');
        } catch (e) {
            await react(sock, m, '❌');
            reply(`❌ *${label} failed:* ${e.message}\n\n${sig()}`);
        }
    }
});

module.exports = [
    makeCmd('1917style',       'ephoto', '1917 Style',           '1917 movie cinematic vintage sepia',       '1917-text-effect'),
    makeCmd('advancedglow',    'ephoto', 'Advanced Glow',        'advanced neon glow electric blue',         'advanced-glow-text'),
    makeCmd('blackpinklogo',   'ephoto', 'Blackpink Logo',       'BLACKPINK K-pop logo pink black diamond',  'blackpink-logo'),
    makeCmd('blackpinkstyle',  'ephoto', 'Blackpink Style',      'BLACKPINK K-pop style pink glitter',       'blackpink-text'),
    makeCmd('cartoonstyle',    'ephoto', 'Cartoon Style',        'cartoon comic book pop art bold outline',   'cartoon-text'),
    makeCmd('deletingtext',    'ephoto', 'Deleting Text',        'text being deleted pixel glitch erase',    'deleting-text'),
    makeCmd('dragonball',      'ephoto', 'Dragon Ball',          'Dragon Ball Z golden energy flames saiyan','dragonball-text'),
    makeCmd('effectclouds',    'ephoto', 'Effect Clouds',        'clouds sky heavenly white fluffy text',    'clouds-text'),
    makeCmd('flag3dtext',      'ephoto', '3D Flag Text',         '3D waving flag country colors realistic',  'flag-3d-text'),
    makeCmd('flagtext',        'ephoto', 'Flag Text',            'flag colors patriotic country text',       'flag-text'),
    makeCmd('freecreate',      'ephoto', 'Free Create',          'creative artistic custom digital design',  'free-create'),
    makeCmd('galaxystyle',     'ephoto', 'Galaxy Style',         'galaxy space stars nebula cosmic purple',  'galaxy-text'),
    makeCmd('galaxywallpaper', 'ephoto', 'Galaxy Wallpaper',     'galaxy wallpaper milky way stars universe','galaxy-wallpaper'),
    makeCmd('glitchtext',      'ephoto', 'Glitch Text',          'digital glitch RGB split error VHS',       'glitch-text'),
    makeCmd('glowingtext',     'ephoto', 'Glowing Text',         'bright glowing neon light halo white',     'glowing-text'),
    makeCmd('gradienttext',    'ephoto', 'Gradient Text',        'beautiful gradient rainbow color fade',    'gradient-text'),
    makeCmd('graffiti',        'ephoto', 'Graffiti',             'street graffiti spray paint urban wall',   'graffiti-text'),
    makeCmd('incandescent',    'ephoto', 'Incandescent',         'incandescent hot metal burning ember glow','incandescent-text'),
    makeCmd('lighteffects',    'ephoto', 'Light Effects',        'light rays bokeh golden particles shine',  'light-effects-text'),
    makeCmd('logomaker',       'ephoto', 'Logo Maker',           'professional clean modern logo design',    'logo-maker'),
    makeCmd('luxurygold',      'ephoto', 'Luxury Gold',          'luxury gold metallic premium elegant',     'luxury-gold-text'),
    makeCmd('makingneon',      'ephoto', 'Making Neon',          'making neon sign workshop realistic',      'neon-making'),
    makeCmd('matrix',          'ephoto', 'Matrix',               'Matrix green code digital rain falling',   'matrix-text'),
    makeCmd('multicoloredneon','ephoto', 'Multicolored Neon',    'multicolor neon sign vibrant rainbow glow','multicolor-neon'),
    makeCmd('neonglitch',      'ephoto', 'Neon Glitch',          'neon glitch cyberpunk RGB split glow',     'neon-glitch'),
    makeCmd('papercutstyle',   'ephoto', 'Paper Cut Style',      'paper cut shadow layered craft art',       'paper-cut-text'),
    makeCmd('pixelglitch',     'ephoto', 'Pixel Glitch',         'pixel art glitch 8-bit retro game error',  'pixel-glitch'),
    makeCmd('royaltext',       'ephoto', 'Royal Text',           'royal crown gold medieval regal ornate',   'royal-text'),
    makeCmd('sand',            'ephoto', 'Sand Text',            'sand beach letters carved sun desert',     'sand-text'),
    makeCmd('summerbeach',     'ephoto', 'Summer Beach',         'summer beach tropical sunny ocean waves',  'summer-beach-text'),
    makeCmd('topography',      'ephoto', 'Topography',           'topographic map lines contour terrain',    'topography-text'),
    makeCmd('typography',      'ephoto', 'Typography',           'beautiful typography font art design',     'typography-art'),
    makeCmd('watercolortext',  'ephoto', 'Watercolor Text',      'watercolor paint brush artistic soft',     'watercolor-text'),
    makeCmd('writetext',       'ephoto', 'Write Text',           'handwriting pen ink signature cursive',    'write-text'),
];

};

// ── module: plugins/extra_features.js ──────────────────────────────────────
__bundleModules["plugins/extra_features"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// Extra Cool Features — 8ball, ship, roast, tictactoe, poll, broadcast, lyrics, gpt-style, hug, slap
const config = require('./settings');
const axios  = require('axios');

module.exports = [

{
        command: 'dare', description: 'Random dare challenge', category: 'fun',
        execute: async (sock, m, { reply }) => {
            const dares = [
                'Send a voice note singing the chorus of any song 🎤',
                'Change your WhatsApp status to "I lost a dare" for 1 hour 😂',
                'Send a selfie with the silliest face you can make 🤪',
                'Tag 3 people and tell them something nice 💛',
                'Write a 3-sentence story using only emojis 📖',
                'Send a GIF that describes your personality perfectly 🎭',
                'Guess the first name of everyone in this chat 🔍',
                'Do 10 pushups and send proof 💪'
            ];
            await sock.sendMessage(m.chat, { react: { text: '😈', key: m.key } });
            reply(`😈 *DARE*\n\n${dares[~~(Math.random() * dares.length)]}\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    },
    {
        command: 'truth', description: 'Random truth question', category: 'fun',
        execute: async (sock, m, { reply }) => {
            const truths = [
                'What\'s the most embarrassing thing you\'ve Googled? 🔍',
                'Have you ever lied to get out of plans? Be honest! 😅',
                'What\'s your biggest fear you haven\'t told anyone? 😨',
                'What\'s the last lie you told? 🤥',
                'Who in this chat would you call at 3AM? 📞',
                'What\'s something you pretend to like but actually don\'t? 🙂',
                'What\'s the weirdest thing you do when you\'re alone? 🤷',
                'Have you ever blamed someone else for something you did? 😬'
            ];
            await sock.sendMessage(m.chat, { react: { text: '🎯', key: m.key } });
            reply(`🎯 *TRUTH*\n\n${truths[~~(Math.random() * truths.length)]}\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐓 👁️`);
        }
    },
{
        command: 'rps', description: 'Rock Paper Scissors vs bot', category: 'fun',
        execute: async (sock, m, { text, prefix, reply }) => {
            const choices = ['rock', 'paper', 'scissors'];
            const emojis  = { rock: '🪨', paper: '📄', scissors: '✂️' };
            const pick = (text || '').toLowerCase().trim();
            if (!choices.includes(pick)) return reply(`✂️ Usage: *${prefix}rps rock* | *paper* | *scissors*`);
            const bot = choices[~~(Math.random() * 3)];
            let result;
            if (pick === bot) result = "🤝 It's a tie!";
            else if ((pick==='rock'&&bot==='scissors')||(pick==='paper'&&bot==='rock')||(pick==='scissors'&&bot==='paper')) result = '🏆 You win!';
            else result = '🤖 Bot wins!';
            await sock.sendMessage(m.chat, { react: { text: result.includes('You') ? '🏆' : result.includes('tie') ? '🤝' : '🤖', key: m.key } });
            reply(`✂️ *Rock Paper Scissors*\n\n👤 You: ${emojis[pick]} *${pick}*\n🤖 Bot: ${emojis[bot]} *${bot}*\n\n*${result}*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    },
{
        command: 'number', description: 'Random number between range', category: 'fun',
        execute: async (sock, m, { args, prefix, reply }) => {
            const min = parseInt(args[0]) || 1;
            const max = parseInt(args[1]) || 100;
            if (min >= max) return reply(`❓ Usage: *${prefix}number 1 100*`);
            const rand = ~~(Math.random() * (max - min + 1)) + min;
            reply(`🔢 *Random Number*\n\nRange: ${min}–${max}\nResult: *${rand}*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    },
{
        command: 'rate', description: 'Bot rates something or someone /100', category: 'fun',
        execute: async (sock, m, { text, prefix, reply }) => {
            if (!text) return reply(`⭐ Usage: *${prefix}rate your cooking*`);
            const score = ~~(Math.random() * 101);
            const stars = '⭐'.repeat(Math.ceil(score/20));
            const comment = score >= 90 ? 'Legendary! 🔥' : score >= 70 ? 'Pretty solid! 💛' : score >= 50 ? 'Could be better 😅' : score >= 30 ? 'Needs work... 🤔' : 'Absolutely not 💀';
            reply(`⭐ *LIAM EYES Rating*\n\n"${text}" — *${score}/100*\n${stars}\n\n${comment}\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    },
    {
        command: 'aesthetic', description: 'Convert text to aesthetic style', category: 'fun',
        execute: async (sock, m, { text, prefix, reply }) => {
            if (!text) return reply(`✨ Usage: *${prefix}aesthetic liam eyes*`);
            const map = 'abcdefghijklmnopqrstuvwxyz';
            const aes = 'ａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ';
            const out = text.toLowerCase().split('').map(c => {
                const i = map.indexOf(c);
                return i >= 0 ? aes[i] : c === ' ' ? '　' : c;
            }).join('');
            reply(`✨ *Aesthetic*\n\n${out}\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    },
    {
        command: 'hug', description: 'Send a virtual hug', category: 'fun',
        execute: async (sock, m, { reply, sender }) => {
            const num = sender.split('@')[0];
            const hugs = ['(っ˘̩╭╮˘̩)っ', 'づ｡◕‿‿◕｡づ', '(づ￣ ³￣)づ', '⊂(•‿•⊂)', '(⊃｡•́‿•̀｡)⊃'];
            const hug = hugs[~~(Math.random() * hugs.length)];
            await sock.sendMessage(m.chat, { react: { text: '🤗', key: m.key } });
            reply(`🤗 *Virtual Hug!*\n\n${hug}\n\nSending warmth to everyone! 💛\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    }
];

};

// ── module: plugins/fun_boost.js ───────────────────────────────────────────
__bundleModules["plugins/fun_boost"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  LIAM EYES — fun_boost.js  (Fun, uptime, presence, entertainment)      ║
// ╚══════════════════════════════════════════════════════════════════════════╝
'use strict';
const axios  = require('axios');
const config = require('./settings');
const sig    = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react  = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

// ── Uptime formatter ──────────────────────────────────────────────────────────
const fmt = s => {
    const d=~~(s/86400), h=~~(s%86400/3600), m=~~(s%3600/60), sc=~~(s%60);
    return [d&&`${d}d`,h&&`${h}h`,m&&`${m}m`,`${sc}s`].filter(Boolean).join(' ');
};

// ── Tiny data pools ───────────────────────────────────────────────────────────
const JOKES = [
    "Why don't scientists trust atoms?\nBecause they make up everything! 😂",
    "I told my wife she was drawing her eyebrows too high.\nShe looked surprised! 😳",
    "Why do cows wear bells?\nBecause their horns don't work! 🐄",
    "What do you call a fake noodle?\nAn impasta! 🍝",
    "Why can't a bicycle stand on its own?\nIt's two-tired! 🚲",
    "What do you call cheese that isn't yours?\nNacho cheese! 🧀",
    "I'm reading a book on anti-gravity.\nIt's impossible to put down! 📚",
    "Why did the scarecrow win an award?\nHe was outstanding in his field! 🌾",
    "Why can't an egg tell a joke?\nIt would crack up! 🥚",
    "What do you call a pony with a cough?\nA little hoarse! 🐴",
];
const FACTS = [
    "🐝 Honey never spoils — archaeologists found 3000-year-old honey in Egyptian tombs!",
    "🦈 Sharks are older than trees — they've existed for ~450 million years.",
    "🌙 A day on Venus is longer than a year on Venus.",
    "🐙 Octopuses have three hearts and blue blood.",
    "🍌 Bananas are slightly radioactive due to potassium-40.",
    "🦋 Butterflies taste with their feet.",
    "⚡ Lightning strikes Earth about 100 times per second.",
    "🧠 Your brain uses about 20% of your body's energy.",
    "🌊 The Pacific Ocean is wider than the Moon.",
    "🔥 Hot water can freeze faster than cold water — the Mpemba effect.",
];
const ROASTS = [
    "You're like a cloud ☁️ — when you disappear, it's a beautiful day.",
    "I'd roast you harder but my mom said I'm not allowed to burn trash 🗑️",
    "You're proof that evolution can go in reverse 🦴",
    "I've seen better arguments in a shampoo bottle 🧴",
    "You're not stupid, you just have bad luck thinking 🧠",
];
const COMPLIMENTS = [
    "You're genuinely one of the most thoughtful people I know! 💫",
    "The world is better because you're in it 🌍✨",
    "You have the kind of energy that lights up every room 🔆",
    "Your smile could charge a solar panel ☀️",
    "You make complicated things look easy — that's a superpower 💪",
];
const QUOTES = [
    "\"The only way to do great work is to love what you do.\" — Steve Jobs",
    "\"In the middle of every difficulty lies opportunity.\" — Albert Einstein",
    "\"It does not matter how slowly you go as long as you do not stop.\" — Confucius",
    "\"Life is what happens when you're busy making other plans.\" — John Lennon",
    "\"The future belongs to those who believe in the beauty of their dreams.\" — Eleanor Roosevelt",
    "\"Success is not final, failure is not fatal: it is the courage to continue that counts.\" — Winston Churchill",
    "\"If you tell the truth, you don't have to remember anything.\" — Mark Twain",
    "\"Strive not to be a success, but rather to be of value.\" — Albert Einstein",
];
const EIGHTBALL = [
    "✅ It is certain","✅ Without a doubt","✅ Yes, definitely",
    "✅ You may rely on it","✅ As I see it, yes","✅ Most likely",
    "🟡 Reply hazy, try again","🟡 Ask again later","🟡 Cannot predict now",
    "🟡 Concentrate and ask again","❌ Don't count on it",
    "❌ Very doubtful","❌ My sources say no","❌ Outlook not so good",
];
const pick = arr => arr[~~(Math.random()*arr.length)];

// ── TRIVIA pool ───────────────────────────────────────────────────────────────
const TRIVIA = [
    { q:"What planet is closest to the Sun?",         a:"Mercury",          hint:"It has no moons" },
    { q:"How many sides does a hexagon have?",         a:"6",                hint:"Think honeycomb" },
    { q:"What is the chemical symbol for gold?",       a:"Au",               hint:"From Latin 'Aurum'" },
    { q:"Which country invented pizza?",               a:"Italy",            hint:"Think of Rome" },
    { q:"What is the longest river in the world?",     a:"Nile",             hint:"It's in Africa" },
    { q:"How many bones are in the adult human body?", a:"206",              hint:"More than 200" },
    { q:"What gas do plants absorb from the air?",     a:"Carbon dioxide",   hint:"CO₂" },
    { q:"Who painted the Mona Lisa?",                  a:"Leonardo da Vinci",hint:"Italian renaissance" },
];
const triviaActive = new Map(); // chat → { q, a, hint, asked }

module.exports = [

// ── .uptime ──────────────────────────────────────────────────────────────────
{
    command:'uptime', category:'general', description:'Show bot uptime & system info',
    execute: async (sock,m,{reply}) => {
        const up  = process.uptime();
        const mem = (process.memoryUsage().heapUsed/1024/1024).toFixed(1);
        const rss = (process.memoryUsage().rss/1024/1024).toFixed(1);
        await react(sock,m,'⚡');
        reply(
            `⚡ *LIAM EYES — System Status*\n\n` +
            `⏱️ *Uptime:*    ${fmt(up)}\n` +
            `💾 *Heap RAM:*  ${mem}MB\n` +
            `🧠 *Total RAM:* ${rss}MB\n` +
            `🔢 *Node:*      ${process.version}\n` +
            `📅 *Started:*   ${new Date(Date.now()-up*1000).toLocaleString('en-KE',{timeZone:'Africa/Nairobi'})}\n\n` +
            sig()
        );
    }
},

// ── .joke ─────────────────────────────────────────────────────────────────────

// ── .fact ─────────────────────────────────────────────────────────────────────

// ── .quote ────────────────────────────────────────────────────────────────────

// ── .roast ────────────────────────────────────────────────────────────────────
{
    command:'roast', category:'fun', description:'Get roasted 🔥',
    execute: async (sock,m,{reply,pushname}) => {
        await react(sock,m,'🔥');
        reply(`🔥 *Roasting ${pushname}*\n\n${pick(ROASTS)}\n\n_No cap, all love 💚_\n\n${sig()}`);
    }
},

// ── .compliment ───────────────────────────────────────────────────────────────
{
    command:'compliment', category:'fun', description:'Get a compliment 💫',
    execute: async (sock,m,{reply,pushname}) => {
        await react(sock,m,'💝');
        reply(`💝 *Hey ${pushname}!*\n\n${pick(COMPLIMENTS)}\n\n${sig()}`);
    }
},

// ── .8ball ────────────────────────────────────────────────────────────────────
{
    command:'8ball', category:'fun', description:'Ask the magic 8ball a yes/no question',
    execute: async (sock,m,{text,reply,prefix}) => {
        if (!text) return reply(`🎱 *Usage:* ${prefix}8ball <your question>\n\nExample: ${prefix}8ball Will I be rich?\n\n${sig()}`);
        await react(sock,m,'🎱');
        reply(`🎱 *Magic 8-Ball*\n\n❓ _${text}_\n\n${pick(EIGHTBALL)}\n\n${sig()}`);
    }
},

// ── .trivia ───────────────────────────────────────────────────────────────────
{
    command:'trivia', category:'fun', description:'Answer a trivia question',
    execute: async (sock,m,{text,reply,prefix}) => {
        const existing = triviaActive.get(m.chat);
        // .trivia answer <text>
        if (text?.toLowerCase().startsWith('answer ') || text?.toLowerCase().startsWith('ans ')) {
            if (!existing) return reply(`❓ No active trivia! Start one with ${prefix}trivia\n\n${sig()}`);
            const guess = text.replace(/^(answer|ans)\s+/i,'').trim().toLowerCase();
            if (existing.a.toLowerCase().includes(guess) || guess.includes(existing.a.toLowerCase())) {
                triviaActive.delete(m.chat);
                await react(sock,m,'🏆');
                reply(`🏆 *CORRECT!* 🎉\n\n✅ Answer: *${existing.a}*\n\n${sig()}`);
            } else {
                reply(`❌ *Wrong!* Try again or type *${prefix}trivia hint*\n\n${sig()}`);
            }
            return;
        }
        if (text?.toLowerCase() === 'hint') {
            if (!existing) return reply(`❓ No active trivia!\n\n${sig()}`);
            reply(`💡 *Hint:* ${existing.hint}\n\n${sig()}`);
            return;
        }
        if (text?.toLowerCase() === 'skip' || text?.toLowerCase() === 'give up') {
            if (!existing) return reply(`❓ No active trivia!\n\n${sig()}`);
            triviaActive.delete(m.chat);
            reply(`🏳️ *Skipped!* The answer was: *${existing.a}*\n\n${sig()}`);
            return;
        }
        // Start new trivia
        const q = pick(TRIVIA);
        triviaActive.set(m.chat, q);
        reply(
            `🧩 *TRIVIA TIME!*\n\n` +
            `❓ ${q.q}\n\n` +
            `📝 Reply: *${prefix}trivia answer <your answer>*\n` +
            `💡 Hint: *${prefix}trivia hint*\n` +
            `🏳️ Give up: *${prefix}trivia skip*\n\n` +
            sig()
        );
    }
},

// ── .wyr ─ Would You Rather ──────────────────────────────────────────────────
{
    command:'wyr', category:'fun', description:'Would you rather?',
    execute: async (sock,m,{reply}) => {
        const pairs = [
            ['fly but only 1 metre off the ground ✈️','run at 100km/h 🏃'],
            ['speak every language 🌍','play every instrument 🎸'],
            ['know the future 🔮','change the past ⏪'],
            ['never be cold 🌞','never be hot ❄️'],
            ['always be 10 min early ⏰','always be 20 min late 😬'],
            ['live with no internet for 1 year 📵','live with no music for 1 year 🔇'],
            ['be invisible 👻','read minds 🧠'],
            ['win $1M today 💰','earn $10K/month forever 📈'],
        ];
        const [a,b] = pick(pairs);
        await react(sock,m,'🤔');
        reply(`🤔 *Would You Rather?*\n\n🅰️ ${a}\n\n              OR\n\n🅱️ ${b}\n\n_Reply A or B!\n\n${sig()}`);
    }
},

// ── .coinflip ─────────────────────────────────────────────────────────────────
{
    command:'coinflip', category:'fun', description:'Flip a coin',
    execute: async (sock,m,{reply}) => {
        await react(sock,m,'🪙');
        const res = Math.random() < 0.5 ? '🪙 *HEADS!*' : '🪙 *TAILS!*';
        reply(`${res}\n\n_The coin has spoken._\n\n${sig()}`);
    }
},

// ── .dice ─────────────────────────────────────────────────────────────────────
{
    command:'dice', category:'fun', description:'Roll dice',
    execute: async (sock,m,{text,reply}) => {
        await react(sock,m,'🎲');
        const sides  = Math.min(100, Math.max(2, parseInt(text) || 6));
        const result = ~~(Math.random()*sides)+1;
        const faces  = {1:'⚀',2:'⚁',3:'⚂',4:'⚃',5:'⚄',6:'⚅'};
        reply(`🎲 *Rolled a ${sides}-sided die!*\n\n${faces[result]||''} *${result}*\n\n${sig()}`);
    }
},

// ── .choose ───────────────────────────────────────────────────────────────────
{
    command:'choose', category:'fun', description:'Let the bot decide for you',
    execute: async (sock,m,{text,prefix,reply}) => {
        if (!text || !text.includes(',')) return reply(`❓ *Usage:* ${prefix}choose <option1>, <option2>, ...\n\nExample: ${prefix}choose Pizza, Burger, Sushi\n\n${sig()}`);
        await react(sock,m,'🎯');
        const opts = text.split(',').map(o=>o.trim()).filter(Boolean);
        const chosen = pick(opts);
        reply(`🎯 *Decision Made!*\n\nOptions: _${opts.join(' | ')}_\n\n✅ I choose: *${chosen}*\n\n${sig()}`);
    }
},

// ── .moodring ─────────────────────────────────────────────────────────────────
{
    command:'moodring', category:'fun', description:'Read your mood by your name vibration',
    execute: async (sock,m,{pushname,reply}) => {
        const moods = [
            '🔴 Passionate & intense — you\'re on fire today!',
            '🟠 Creative & energetic — big ideas incoming!',
            '🟡 Happy & optimistic — sunshine vibes ☀️',
            '🟢 Calm & balanced — zen mode activated 🧘',
            '🔵 Thoughtful & focused — deep thinker alert!',
            '🟣 Mysterious & intuitive — psychic energy today!',
            '⚪ Neutral & adaptable — chameleon energy!',
            '🩷 Loving & caring — your heart is huge today!',
        ];
        const hash = [...(pushname||'User')].reduce((a,c)=>a+c.charCodeAt(0),0);
        await react(sock,m,'💍');
        reply(`💍 *Mood Ring — ${pushname}*\n\n${moods[hash%moods.length]}\n\n_Based on your name's cosmic vibration 🌌_\n\n${sig()}`);
    }
},

// ── .ship ─────────────────────────────────────────────────────────────────────
{
    command:'ship', category:'fun', description:'Ship two names together for compatibility %',
    execute: async (sock,m,{text,prefix,reply}) => {
        if (!text || !text.includes(',')) return reply(`💑 *Usage:* ${prefix}ship <name1>, <name2>\n\n${sig()}`);
        const [a,b] = text.split(',').map(s=>s.trim());
        const score = ((a+b).split('').reduce((x,c)=>x+c.charCodeAt(0),0))%101;
        const bar   = '❤️'.repeat(~~(score/20))+'🖤'.repeat(5-~~(score/20));
        const msg   = score >= 80 ? 'SOULMATES! 💍' : score >= 60 ? 'Strong match! 🔥' : score >= 40 ? 'Good friends... for now 😏' : score >= 20 ? 'It\'s complicated 😅' : 'Just friends 🤝';
        await react(sock,m,'💘');
        reply(`💘 *Compatibility*\n\n💑 ${a} + ${b}\n\n${bar}\n\n*${score}%* — ${msg}\n\n${sig()}`);
    }
},

// ── .afk ─────────────────────────────────────────────────────────────────────
{
    command:'afk', category:'general', description:'Set AFK status — bot replies on your behalf',
    execute: async (sock,m,{text,reply,sender}) => {
        global._afkUsers = global._afkUsers || new Map();
        global._afkUsers.set(sender, { reason: text || 'Away from keyboard', since: Date.now() });
        await react(sock,m,'💤');
        reply(`💤 *AFK mode on!*\n\n_Reason: ${text||'AFK'}_\n\nI'll let people know you're away.\nType anything to come back.\n\n${sig()}`);
    }
},

];

};

// ── module: plugins/fun_extra.js ───────────────────────────────────────────
__bundleModules["plugins/fun_extra"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ════════════════════════════════════════════════════════════════════════════
'use strict';
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';

// ── .flirt ────────────────────────────────────────────────────────────────────
const flirts = [
    "If you were a vegetable, you'd be a cute-cumber 🥒😏",
    "Are you a magician? Because whenever I look at you, everyone else disappears ✨",
    "Do you have a name, or can I call you mine? 💕",
    "Are you a parking ticket? Because you've got 'Fine' written all over you 😂",
    "Is your name Google? Because you have everything I've been searching for 🔍❤️",
    "If beauty were time, you'd be an eternity 😍",
    "Do you believe in love at first chat, or should I message you again? 💬💖",
    "Are you a wifi password? Because I feel a strong connection 📶❤️",
    "You must be a broom because you swept me off my feet 🧹😘",
    "If you were a fruit, you'd be a fineapple 🍍👑",
    "Are you the sun? Because you light up my world ☀️🌍",
    "If my heart was a house, you'd be home 🏡❤️",
    "Do you have a map? I keep getting lost in your eyes 🗺️😍",
    "Are you made of copper and tellurium? Because you're CuTe 🧪💕",
    "I must be a snowflake because I've fallen for you ❄️💖",
    "If kisses were raindrops, I'd send you a storm 🌧️💋",
    "You're the reason I check my phone every 5 seconds 📱😏",
    "Is this real or am I dreaming? Either way, don't wake me up 😴💕",
    "You must be tired — you've been running through my mind all day 🏃❤️",
    "Even in a parallel universe, I'd still choose you 🌌💖",
];

// ── .kill and .wake are in message.js as built-ins (use global state) ─────────

module.exports = [
    // ── .flirt ───────────────────────────────────────────────────────────────
    {
        command: 'flirt',
        category: 'fun',
        execute: async (sock, m, ctx) => {
            const target = ctx.quoted?.sender
                ? `@${ctx.quoted.sender.split('@')[0]}`
                : ctx.text
                    ? ctx.text
                    : `@${ctx.senderNum}`;
            const line   = flirts[~~(Math.random() * flirts.length)];
            ctx.reply(`😍 *To: ${target}*\n\n💌 ${line}\n\n${sig()}`);
        }
    },

    // ── .kill (proxy — real logic in message.js global) ──────────────────────
    {
        command: 'kill',
        category: 'owner',
        owner: true,
        execute: async (sock, m, ctx) => {
            // Handled as built-in in message.js — this entry just ensures it
            // appears in the OWNER MENU command list
            if (!ctx.isCreator) return ctx.reply(config.message.owner);
            if (global._botKill) global._botKill();
            ctx.reply(`🔴 *Bot Paused*\n\nNo longer responding to others.\nUse *.wake* to resume.\n\n${sig()}`);
        }
    },

    // ── .wake ─────────────────────────────────────────────────────────────────
    {
        command: 'wake',
        category: 'owner',
        owner: true,
        execute: async (sock, m, ctx) => {
            if (!ctx.isCreator) return ctx.reply(config.message.owner);
            if (global._botWake) global._botWake();
            ctx.reply(`🟢 *Bot Active*\n\nBack online! 🚀\n\n${sig()}`);
        }
    },

    // ── .menustyle (category=menustyle so it appears in menu 21) ─────────────
    {
        command: 'menustyle',
        category: 'menustyle',
        execute: async (sock, m, ctx) => {
            // Actual logic is in message.js built-in handler
            // This entry ensures it shows in the MENU STYLE category (item 21)
            const n = parseInt(ctx.args[0]);
            if (!ctx.isCreator && !ctx.isSudo) return ctx.reply(config.message.owner);
            if (!n || n < 1 || n > 4) {
                const curr  = config.menuStyle || 1;
                const icons = { 1:'🔢 Numbered', 2:'📋 List', 3:'🗂️ Classic', 4:'✒️ Cursive' };
                return ctx.reply(
                    `🎨 *Menu Style*\n\n` +
                    `*Current:* Style ${curr} — ${icons[curr]}\n\n` +
                    `*Styles:*\n` +
                    `│ *1* — Numbered _(reply with number)_\n` +
                    `│ *2* — List _(all commands visible)_\n` +
                    `│ *3* — Classic _(box headers)_\n` +
                    `│ *4* — Cursive _(flower/script)_\n\n` +
                    `*Usage:*\n` +
                    `  *.numbered*  *.list*  *.classic*  *.cursive*\n\n${sig()}`
                );
            }
            config.menuStyle = n;
            const names = { 1:'Numbered', 2:'List', 3:'Classic', 4:'Cursive' };
            ctx.reply(`✅ Menu style → *${n} (${names[n]})*\n\nType *.menu* to see it.\n\n${sig()}`);
        }
    },

    // ── .setmenustyle (alias) ─────────────────────────────────────────────────
    {
        command: 'setmenustyle',
        category: 'menustyle',
        execute: async (sock, m, ctx) => {
            // Same as .menustyle
            const n = parseInt(ctx.args[0]);
            if (!ctx.isCreator && !ctx.isSudo) return ctx.reply(config.message.owner);
            if (!n || n < 1 || n > 4) return ctx.reply(`Usage: *.setmenustyle 1/2/3/4*\n\n${sig()}`);
            config.menuStyle = n;
            const names = { 1:'Numbered', 2:'List', 3:'Classic', 4:'Cursive' };
            ctx.reply(`✅ Menu style → *${n} (${names[n]})*\n\nType *.menu* to see it.\n\n${sig()}`);
        }
    },

    // ── .showstyle ────────────────────────────────────────────────────────────
    {
        command: 'showstyle',
        category: 'menustyle',
        execute: async (sock, m, ctx) => {
            const curr  = config.menuStyle || 1;
            const names = { 1:'Numbered', 2:'List', 3:'Classic', 4:'Cursive' };
            ctx.reply(`🎨 *Current Menu Style:* ${curr} — *${names[curr]}*\n\n${sig()}`);
        }
    },
];

};

// ── module: plugins/fun_games.js ───────────────────────────────────────────
__bundleModules["plugins/fun_games"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — FUN + GAMES  (7+3 = 10 commands)
//  fact, jokes, memes, quotes, trivia, truthdetector, xxqc
//  dare, truth, truthordare
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const config = require('./settings');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (sock, m, e) => sock.sendMessage(m.chat, { react: { text: e, key: m.key } }).catch(() => {});
const rand  = arr => arr[Math.floor(Math.random() * arr.length)];

// ── Static fallback data ─────────────────────────────────────────────────
const QUOTES = [
    ['The only way to do great work is to love what you do.','Steve Jobs'],
    ['Stay hungry, stay foolish.','Steve Jobs'],
    ['In the middle of every difficulty lies opportunity.','Albert Einstein'],
    ['It does not matter how slowly you go as long as you do not stop.','Confucius'],
    ['The secret of getting ahead is getting started.','Mark Twain'],
    ['Life is what happens when you are busy making other plans.','John Lennon'],
    ['You miss 100% of the shots you do not take.','Wayne Gretzky'],
    ['Whether you think you can or think you cannot — you are right.','Henry Ford'],
    ['The future belongs to those who believe in the beauty of their dreams.','Eleanor Roosevelt'],
    ['Hardships often prepare ordinary people for extraordinary destiny.','C.S. Lewis'],
    ['Jifunze kwa bidii, kwa sababu elimu ni ufunguo wa mafanikio.','Methali ya Kiswahili'],
    ['Umoja ni nguvu, utengano ni udhaifu.','Methali ya Afrika']
];
const TRUTHS = [
    'What is the most embarrassing thing you have ever done?',
    'Have you ever lied to get out of trouble?',
    'What is your biggest fear?',
    'Who is your secret crush?',
    'What is the worst thing you have eaten?',
    'Have you ever cheated on a test?',
    'What is your biggest pet peeve?',
    'What is something you have never told anyone?',
    'Have you ever stolen anything?',
    'What is your most used emoji and why?',
    'Ni nani unayempenda zaidi katika maisha yako?',
    'Je, umewahi kudanganya mtu unayempenda?'
];
const DARES = [
    'Send a voice note singing any song for 15 seconds',
    'Change your WhatsApp profile photo for 1 hour',
    'Send a screenshot of your most recent Google search',
    'Send an ugly selfie',
    'Write a love poem to the last person you texted',
    'Send a voice note saying "I love you" in 5 different languages',
    'Change your display name to LIAM EYES BOT for 30 minutes',
    'Send a voice note doing your best impression of an animal',
    'Share your most embarrassing photo',
    'Text your crush "hey stranger 👀" right now'
];
const TRIVIA = [
    { q: 'What planet is closest to the sun?', a: 'Mercury' },
    { q: 'How many sides does a hexagon have?', a: '6' },
    { q: 'What is the capital of Kenya?', a: 'Nairobi' },
    { q: 'Who wrote Romeo and Juliet?', a: 'William Shakespeare' },
    { q: 'What is H₂O commonly known as?', a: 'Water' },
    { q: 'Which animal is the fastest on land?', a: 'Cheetah' },
    { q: 'How many continents are there?', a: '7' },
    { q: 'What year did the Titanic sink?', a: '1912' },
    { q: 'What is the largest ocean on Earth?', a: 'Pacific Ocean' },
    { q: 'Who painted the Mona Lisa?', a: 'Leonardo da Vinci' },
    { q: 'Nchi gani ndiyo kubwa zaidi barani Afrika?', a: 'Algeria' },
    { q: 'What is the national language of Brazil?', a: 'Portuguese' }
];

module.exports = [

    // ═════════════ FUN COMMANDS ═════════════

{ command: 'jokes', category: 'fun',
      execute: async (sock, m, { reply }) => {
        await react(sock, m, '😂');
        try {
            const { data } = await axios.get('https://official-joke-api.appspot.com/random_joke', { timeout: 6000 });
            reply(`😂 *Joke Time!*\n━━━━━━━━━━━━━━━━\n*${data.setup}*\n\n${data.punchline} 😆\n\n${sig()}`);
        } catch {
            const jokes = [
                ['Why don\'t scientists trust atoms?', 'Because they make up everything! 😂'],
                ['Why did the scarecrow win an award?', 'Because he was outstanding in his field! 🌾'],
                ['I told my wife she was drawing her eyebrows too high.', 'She looked surprised. 😮'],
                ['Nikamwambia mtu "Unaonekana mchoka". Akasema "Ndio, nimechoka na wewe!" 😂', '']
            ];
            const [setup, punch] = rand(jokes);
            reply(`😂 *Joke Time!*\n━━━━━━━━━━━━━━━━\n*${setup}*\n${punch ? '\n' + punch : ''}\n\n${sig()}`);
        }
      }
    },

    { command: 'quotes', category: 'fun',
      execute: async (sock, m, { reply }) => {
        await react(sock, m, '💭');
        try {
            const { data } = await axios.get('https://api.quotable.io/random', { timeout: 6000 });
            reply(`💭 *Quote of the Moment*\n━━━━━━━━━━━━━━━━\n_"${data.content}"_\n\n— *${data.author}*\n\n${sig()}`);
        } catch {
            const [quote, author] = rand(QUOTES);
            reply(`💭 *Quote of the Moment*\n━━━━━━━━━━━━━━━━\n_"${quote}"_\n\n— *${author}*\n\n${sig()}`);
        }
      }
    },

    { command: 'memes', category: 'fun',
      execute: async (sock, m, { reply }) => {
        await react(sock, m, '😆');
        try {
            const { data } = await axios.get('https://meme-api.com/gimme', { timeout: 10000 });
            if (!data?.url) throw new Error('No meme');
            await sock.sendMessage(m.chat, {
                image: { url: data.url },
                caption: `😆 *${data.title}*\n📌 r/${data.subreddit} • 👍 ${data.ups}\n\n${sig()}`,
            }, { quoted: m });
            await react(sock, m, '✅');
        } catch {
            reply(`😆 *Meme Time!*\n━━━━━━━━━━━━━━━━\n_When you run .memes but the API is down_ 😂\n\nVisit: reddit.com/r/memes\n\n${sig()}`);
        }
      }
    },
{ command: 'truthdetector', category: 'fun',
      execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❓ Usage: *.truthdetector <statement>*\nExample: _.truthdetector I love studying_\n\n${sig()}`);
        await react(sock, m, '🔍');
        const percent = Math.floor(Math.random() * 101);
        const verdict = percent > 70 ? '✅ TRUE' : percent > 40 ? '🤔 HALF TRUE' : '❌ LIE DETECTED';
        reply(`🔍 *LIAM Truth Detector™*\n━━━━━━━━━━━━━━━━\n📋 Statement: _"${text}"_\n\n${'█'.repeat(Math.floor(percent/10))}${'░'.repeat(10-Math.floor(percent/10))} ${percent}%\n\n*Verdict: ${verdict}*\n\n_Results are scientifically accurate* 😂_\n*(not really)\n\n${sig()}`);
      }
    },

    { command: 'xxqc', category: 'fun',
      execute: async (sock, m, { reply, pushname }) => {
        await react(sock, m, '💝');
        const percent = Math.floor(Math.random() * 101);
        const hearts = '❤️'.repeat(Math.min(5, Math.ceil(percent/20)));
        const level = percent > 80 ? 'DEEPLY IN LOVE 💘' : percent > 60 ? 'CRUSHING HARD 💕' : percent > 40 ? 'STARTING TO FEEL IT 💓' : percent > 20 ? 'JUST FRIENDS 🤝' : 'NO SPARKS YET 💔';
        reply(`💝 *LIAM Love Meter™*\n━━━━━━━━━━━━━━━━\n👤 ${pushname}\n\n${hearts} ${percent}%\n\n*Status: ${level}*\n\n_Results certified by LIAM EYES dating algorithm™ 😂_\n\n${sig()}`);
      }
    },

    // ═════════════ GAMES COMMANDS ═════════════

{ command: 'truthordare', category: 'games',
      execute: async (sock, m, { reply, pushname }) => {
        const isTruth = Math.random() > 0.5;
        if (isTruth) {
            const t = rand(TRUTHS);
            reply(`🎮 *TRUTH or DARE — You got TRUTH!*\n━━━━━━━━━━━━━━━━\n👤 ${pushname}:\n\n*"${t}"*\n\n_Answer honestly! No lying allowed 🤞_\n\n${sig()}`);
        } else {
            const d = rand(DARES);
            reply(`🎮 *TRUTH or DARE — You got DARE!*\n━━━━━━━━━━━━━━━━\n👤 ${pushname}:\n\n*"${d}"*\n\n_Do it or be forever shamed! 😤_\n\n${sig()}`);
        }
      }
    }

];

};

// ── module: plugins/group_tools.js ─────────────────────────────────────────
__bundleModules["plugins/group_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — GROUP TOOLS  (54 commands)
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const config = require('./settings');
const fs     = require('fs');
const path   = require('path');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (sock, m, e) => sock.sendMessage(m.chat, { react: { text: e, key: m.key } }).catch(() => {});
const fixJid = j => (j || '').replace(/:\d+@/g, '@');

// Runtime stores
const groupCodes   = new Map(); // groupId → [ codes ]
const groupAllowed = new Map(); // groupId → [ jids ]
const groupKick    = new Map(); // groupId → { cancelled }

// ── Admin-check shortcut ──────────────────────────────────────────────────
const reqAdmin = (ctx, reply) => {
    if (!ctx.isBotAdmins) { reply(`❌ *Bot must be admin for this command!*\n\n${sig()}`); return false; }
    if (!ctx.isAdmins && !ctx.isCreator) { reply(`❌ *You must be an admin!*\n\n${sig()}`); return false; }
    return true;
};

// ── Mention all participants ──────────────────────────────────────────────
const mentionAll = (participants) => participants.map(p => p.id).join('\n');

module.exports = [

    // ── .kick ────────────────────────────────────────────────────────────────
    {
        command: 'kick', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            const target = m.quoted?.sender || ctx.args[0]?.replace(/[^0-9]/g, '') + '@s.whatsapp.net';
            if (!target || target === '@s.whatsapp.net') return ctx.reply(`❓ Reply to a message or mention a user.\n\n${sig()}`);
            await react(sock, m, '🚫');
            await sock.groupParticipantsUpdate(m.chat, [fixJid(target)], 'remove');
            ctx.reply(`✅ *Kicked!* @${target.split('@')[0]} has been removed.\n\n${sig()}`);
        }
    },

    // ── .promote ─────────────────────────────────────────────────────────────
    {
        command: 'promote', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            const target = m.quoted?.sender || ctx.args[0]?.replace(/[^0-9]/g, '') + '@s.whatsapp.net';
            if (!target || target === '@s.whatsapp.net') return ctx.reply(`❓ Reply to a message or mention user.\n\n${sig()}`);
            await react(sock, m, '👑');
            await sock.groupParticipantsUpdate(m.chat, [fixJid(target)], 'promote');
            ctx.reply(`✅ @${target.split('@')[0]} has been *promoted to admin!* 👑\n\n${sig()}`);
        }
    },

    // ── .demote ──────────────────────────────────────────────────────────────
    {
        command: 'demote', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            const target = m.quoted?.sender || ctx.args[0]?.replace(/[^0-9]/g, '') + '@s.whatsapp.net';
            if (!target || target === '@s.whatsapp.net') return ctx.reply(`❓ Reply to a message or mention user.\n\n${sig()}`);
            await react(sock, m, '⬇️');
            await sock.groupParticipantsUpdate(m.chat, [fixJid(target)], 'demote');
            ctx.reply(`✅ @${target.split('@')[0]} has been *demoted from admin.*\n\n${sig()}`);
        }
    },

    // ── .add ─────────────────────────────────────────────────────────────────
    {
        command: 'add', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            const num = ctx.args[0]?.replace(/[^0-9]/g, '');
            if (!num) return ctx.reply(`❓ Usage: *.add <number>*\nExample: _.add 254712345678_\n\n${sig()}`);
            await react(sock, m, '➕');
            const res = await sock.groupParticipantsUpdate(m.chat, [num + '@s.whatsapp.net'], 'add');
            const status = res?.[0]?.status;
            if (status === 200) ctx.reply(`✅ *@${num} added successfully!*\n\n${sig()}`);
            else if (status === 403) ctx.reply(`❌ *${num} has their privacy set to not allow adds.*\nSend invite link instead.\n\n${sig()}`);
            else if (status === 408) ctx.reply(`❌ *${num} is not on WhatsApp.*\n\n${sig()}`);
            else ctx.reply(`⚠️ Status: ${status}\n\n${sig()}`);
        }
    },

    // ── .link ─────────────────────────────────────────────────────────────────
    {
        command: 'link', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!ctx.isBotAdmins) return ctx.reply(`❌ Bot must be admin!\n\n${sig()}`);
            await react(sock, m, '🔗');
            const code = await sock.groupInviteCode(m.chat);
            ctx.reply(`🔗 *Group Invite Link*\n\nhttps://chat.whatsapp.com/${code}\n\n⚠️ Share carefully!\n\n${sig()}`);
        }
    },

    // ── .invite ───────────────────────────────────────────────────────────────
    {
        command: 'invite', category: 'group', group: true,
        execute: async (sock, m, ctx) => {
            if (!ctx.isBotAdmins) return ctx.reply(`❌ Bot must be admin!\n\n${sig()}`);
            const code = await sock.groupInviteCode(m.chat);
            const link = `https://chat.whatsapp.com/${code}`;
            await sock.sendMessage(m.chat, {
                text: `🔗 *${ctx.groupName}*\n\n${link}\n\n${sig()}`
            }, { quoted: m });
        }
    },

    // ── .resetlink ────────────────────────────────────────────────────────────
    {
        command: 'resetlink', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            await react(sock, m, '🔄');
            await sock.groupRevokeInvite(m.chat);
            const code = await sock.groupInviteCode(m.chat);
            ctx.reply(`✅ *Invite link reset!*\n\nNew link: https://chat.whatsapp.com/${code}\n\n${sig()}`);
        }
    },

    // ── .open / .close ────────────────────────────────────────────────────────
    {
        command: 'open', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            await react(sock, m, '🔓');
            await sock.groupSettingUpdate(m.chat, 'not_announcement');
            ctx.reply(`🔓 *Group opened!* Everyone can now send messages.\n\n${sig()}`);
        }
    },
    {
        command: 'close', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            await react(sock, m, '🔒');
            await sock.groupSettingUpdate(m.chat, 'announcement');
            ctx.reply(`🔒 *Group locked!* Only admins can now send messages.\n\n${sig()}`);
        }
    },

    // ── .tag / .tagall / .tagadmin ────────────────────────────────────────────
    {
        command: 'tag', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const text = ctx.text || '👋';
            const mentions = ctx.participants.map(p => p.id);
            await sock.sendMessage(m.chat, {
                text: `📢 *${text}*\n\n${mentions.map(j => `@${j.split('@')[0]}`).join(' ')}`,
                mentions
            }, { quoted: m });
        }
    },
    {
        command: 'tagall', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const mentions = ctx.participants.map(p => p.id);
            const text = ctx.text || '📢 *Attention everyone!*';
            await sock.sendMessage(m.chat, {
                text: `${text}\n\n${mentions.map(j => `@${j.split('@')[0]}`).join(' ')} `,
                mentions,
            }, { quoted: m });
        }
    },
    {
        command: 'tagadmin', category: 'group', group: true,
        execute: async (sock, m, ctx) => {
            const admins = ctx.groupAdmins;
            if (!admins.length) return ctx.reply(`❌ No admins found.\n\n${sig()}`);
            const text = ctx.text || '📢 Admins, your attention please!';
            await sock.sendMessage(m.chat, {
                text: `${text}\n\n${admins.map(j => `@${j.split('@')[0]}`).join(' ')}`,
                mentions: admins,
            }, { quoted: m });
        }
    },
    {
        command: 'hidetag', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const mentions = ctx.participants.map(p => p.id);
            const text = ctx.text || ctx.config?.watermark || '👁️ LIAM EYES';
            await sock.sendMessage(m.chat, { text, mentions }, { quoted: m });
        }
    },
    {
        command: 'mediatag', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const q = m.quoted;
            if (!q) return ctx.reply(`❗ Reply to a media message.\n\n${sig()}`);
            const mentions = ctx.participants.map(p => p.id);
            const mime = (q.msg || q).mimetype || '';
            const buf  = await sock.downloadMediaMessage(q);
            if (mime.includes('image'))
                await sock.sendMessage(m.chat, { image: buf, caption: ctx.text || '📢', mentions }, { quoted: m });
            else if (mime.includes('video'))
                await sock.sendMessage(m.chat, { video: buf, caption: ctx.text || '📢', mentions }, { quoted: m });
        }
    },
    {
        command: 'antitag', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features = config.features || {};
            config.features.antitag = !config.features.antitag;
            const on = config.features.antitag;
            await react(sock, m, on ? '🛡️' : '❌');
            ctx.reply(`🛡️ *Anti-Tag* is now *${on ? '✅ ON' : '❌ OFF'}*\n\n${sig()}`);
        }
    },
    {
        command: 'antitagadmin', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features = config.features || {};
            config.features.antitagadmin = !config.features.antitagadmin;
            const on = config.features.antitagadmin;
            await react(sock, m, on ? '🛡️' : '❌');
            ctx.reply(`🛡️ *Anti-Tag Admin* is now *${on ? '✅ ON' : '❌ OFF'}*\n\n${sig()}`);
        }
    },

    // ── .setgroupname / .setdesc / .setppgroup / .delppgroup / .getgrouppp ───
    {
        command: 'setgroupname', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!ctx.text) return ctx.reply(`❓ Usage: *.setgroupname <name>*\n\n${sig()}`);
            if (!reqAdmin(ctx, ctx.reply)) return;
            await react(sock, m, '✏️');
            await sock.groupUpdateSubject(m.chat, ctx.text);
            ctx.reply(`✅ *Group name changed to:* ${ctx.text}\n\n${sig()}`);
        }
    },
    {
        command: 'setdesc', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!ctx.text) return ctx.reply(`❓ Usage: *.setdesc <description>*\n\n${sig()}`);
            if (!reqAdmin(ctx, ctx.reply)) return;
            await react(sock, m, '📝');
            await sock.groupUpdateDescription(m.chat, ctx.text);
            ctx.reply(`✅ *Group description updated!*\n\n${sig()}`);
        }
    },
    {
        command: 'setppgroup', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            const q = m.quoted;
            if (!q) return ctx.reply(`❗ Reply to an image to set as group icon.\n\n${sig()}`);
            await react(sock, m, '🖼️');
            const buf = await sock.downloadMediaMessage(q);
            await sock.updateProfilePicture(m.chat, buf);
            ctx.reply(`✅ *Group photo updated!*\n\n${sig()}`);
        }
    },
    {
        command: 'delppgroup', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            await react(sock, m, '🗑️');
            await sock.removeProfilePicture(m.chat);
            ctx.reply(`✅ *Group photo removed!*\n\n${sig()}`);
        }
    },
    {
        command: 'getgrouppp', category: 'group', group: true,
        execute: async (sock, m, ctx) => {
            await react(sock, m, '🖼️');
            try {
                const url = await sock.profilePictureUrl(m.chat, 'image');
                await sock.sendMessage(m.chat, { image: { url }, caption: `🖼️ *${ctx.groupName} — Group Photo*\n\n${sig()}` }, { quoted: m });
            } catch { ctx.reply(`❌ Could not fetch group photo.\n\n${sig()}`); }
        }
    },

    // ── .totalmembers ─────────────────────────────────────────────────────────
    {
        command: 'totalmembers', category: 'group', group: true,
        execute: async (sock, m, ctx) => {
            const total  = ctx.participants.length;
            const admins = ctx.groupAdmins.length;
            ctx.reply(`👥 *${ctx.groupName}*\n\n👤 Total Members: *${total}*\n👑 Admins: *${admins}*\n👶 Regular: *${total - admins}*\n\n${sig()}`);
        }
    },

    // ── .poll ────────────────────────────────────────────────────────────────
    {
        command: 'poll', category: 'group', group: true,
        execute: async (sock, m, ctx) => {
            if (ctx.args.length < 3) return ctx.reply(`❓ Usage: *.poll Question | Option1 | Option2 | ...*\nExample: _.poll Favorite color | Red | Blue | Green_\n\n${sig()}`);
            const parts = ctx.text.split('|').map(s => s.trim());
            const question = parts[0];
            const options  = parts.slice(1);
            if (options.length < 2) return ctx.reply(`❗ Need at least 2 options\n\n${sig()}`);
            await react(sock, m, '📊');
            await sock.sendMessage(m.chat, {
                poll: { name: question, values: options, selectableCount: 1 }
            }, { quoted: m });
        }
    },

    // ── .welcome ──────────────────────────────────────────────────────────────
    {
        command: 'welcome', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features.welcome = !config.features.welcome;
            const on = config.features.welcome;
            await react(sock, m, on ? '👋' : '❌');
            ctx.reply(`👋 *Welcome Messages* are now *${on ? '✅ ON' : '❌ OFF'}*\n\n${sig()}`);
        }
    },

    // ── .kickall ─────────────────────────────────────────────────────────────
    {
        command: 'kickall', category: 'group', group: true, admin: true, owner: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            const botId  = (sock.user?.id || '').split(':')[0] + '@s.whatsapp.net';
            const targets = ctx.participants.filter(p => !p.admin && p.id !== botId).map(p => p.id);
            if (!targets.length) return ctx.reply(`❌ No regular members to kick.\n\n${sig()}`);
            await react(sock, m, '🚫');
            ctx.reply(`⚠️ *Kicking ${targets.length} members...*\n\n${sig()}`);
            for (const jid of targets) {
                await sock.groupParticipantsUpdate(m.chat, [jid], 'remove').catch(() => {});
                await new Promise(r => setTimeout(r, 500));
            }
            ctx.reply(`✅ *Kicked ${targets.length} members!*\n\n${sig()}`);
        }
    },

    // ── .kickinactive ────────────────────────────────────────────────────────
    {
        command: 'kickinactive', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            ctx.reply(`ℹ️ *Kick Inactive*\n\nThis feature tracks message activity.\n_Currently, manual tracking is not enabled._\n_Use .kickall to remove all non-admins._\n\n${sig()}`);
        }
    },

    // ── .listactive / .listinactive ───────────────────────────────────────────
    {
        command: 'listactive', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const admins = ctx.groupAdmins.map(j => `👑 @${j.split('@')[0]}`).join('\n');
            const others = ctx.participants.filter(p => !p.admin).map(p => `👤 @${p.id.split('@')[0]}`).join('\n');
            ctx.reply(`📋 *${ctx.groupName} — Members*\n\n*Admins (${ctx.groupAdmins.length}):*\n${admins}\n\n*Members (${ctx.participants.length - ctx.groupAdmins.length}):*\n${others}\n\n${sig()}`);
        }
    },
    {
        command: 'listinactive', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            ctx.reply(`ℹ️ *List Inactive*\n\nActivity tracking is not currently enabled.\nUse *.listactive* to see all members.\n\n${sig()}`);
        }
    },

    // ── .approve / .approveall / .disapproveall / .reject ─────────────────────
    {
        command: 'listrequests', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            try {
                const req = await sock.groupRequestParticipantsList(m.chat);
                if (!req?.length) return ctx.reply(`ℹ️ No pending join requests.\n\n${sig()}`);
                const list = req.map((r, i) => `${i+1}. @${r.jid.split('@')[0]}`).join('\n');
                ctx.reply(`📋 *Pending Requests (${req.length}):*\n\n${list}\n\n${sig()}`);
            } catch { ctx.reply(`❌ Could not fetch requests.\n\n${sig()}`); }
        }
    },
    {
        command: 'approve', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const target = m.quoted?.sender || ctx.args[0]?.replace(/[^0-9]/g,'') + '@s.whatsapp.net';
            if (!target || target === '@s.whatsapp.net') return ctx.reply(`❓ Reply to a request message or provide number.\n\n${sig()}`);
            await react(sock, m, '✅');
            await sock.groupRequestParticipantsUpdate(m.chat, [fixJid(target)], 'approve');
            ctx.reply(`✅ @${target.split('@')[0]} approved!\n\n${sig()}`);
        }
    },
    {
        command: 'approveall', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            await react(sock, m, '✅');
            try {
                const req = await sock.groupRequestParticipantsList(m.chat);
                if (!req?.length) return ctx.reply(`ℹ️ No pending requests.\n\n${sig()}`);
                for (const r of req)
                    await sock.groupRequestParticipantsUpdate(m.chat, [r.jid], 'approve').catch(() => {});
                ctx.reply(`✅ Approved *${req.length} requests!*\n\n${sig()}`);
            } catch (e) { ctx.reply(`❌ Error: ${e.message}\n\n${sig()}`); }
        }
    },
    {
        command: 'disapproveall', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            await react(sock, m, '❌');
            try {
                const req = await sock.groupRequestParticipantsList(m.chat);
                if (!req?.length) return ctx.reply(`ℹ️ No pending requests.\n\n${sig()}`);
                for (const r of req)
                    await sock.groupRequestParticipantsUpdate(m.chat, [r.jid], 'reject').catch(() => {});
                ctx.reply(`❌ Rejected *${req.length} requests!*\n\n${sig()}`);
            } catch (e) { ctx.reply(`❌ Error: ${e.message}\n\n${sig()}`); }
        }
    },
    {
        command: 'reject', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const target = m.quoted?.sender || ctx.args[0]?.replace(/[^0-9]/g,'') + '@s.whatsapp.net';
            if (!target || target === '@s.whatsapp.net') return ctx.reply(`❓ Reply to request or provide number.\n\n${sig()}`);
            await react(sock, m, '❌');
            await sock.groupRequestParticipantsUpdate(m.chat, [fixJid(target)], 'reject').catch(() => {});
            ctx.reply(`❌ Request from @${target.split('@')[0]} rejected.\n\n${sig()}`);
        }
    },

    // ── .addcode / .delcode / .listcode ───────────────────────────────────────
    {
        command: 'addcode', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const code = ctx.text?.toUpperCase();
            if (!code) return ctx.reply(`❓ Usage: *.addcode <code>*\n\n${sig()}`);
            if (!groupCodes.has(m.chat)) groupCodes.set(m.chat, []);
            groupCodes.get(m.chat).push(code);
            ctx.reply(`✅ Code *${code}* added!\nUsers can join with: *.join ${code}*\n\n${sig()}`);
        }
    },
    {
        command: 'delcode', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const code = ctx.text?.toUpperCase();
            if (!code) return ctx.reply(`❓ Usage: *.delcode <code>*\n\n${sig()}`);
            const list = groupCodes.get(m.chat) || [];
            const idx  = list.indexOf(code);
            if (idx === -1) return ctx.reply(`❌ Code *${code}* not found.\n\n${sig()}`);
            list.splice(idx, 1);
            ctx.reply(`✅ Code *${code}* removed!\n\n${sig()}`);
        }
    },
    {
        command: 'listcode', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const codes = groupCodes.get(m.chat) || [];
            if (!codes.length) return ctx.reply(`ℹ️ No codes set for this group.\n\n${sig()}`);
            ctx.reply(`📋 *Group Codes:*\n\n${codes.map((c,i) => `${i+1}. \`${c}\``).join('\n')}\n\n${sig()}`);
        }
    },

    // ── .allow / .delallowed / .listallowed ───────────────────────────────────
    {
        command: 'allow', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const target = m.quoted?.sender || ctx.args[0]?.replace(/[^0-9]/g,'') + '@s.whatsapp.net';
            if (!target || target === '@s.whatsapp.net') return ctx.reply(`❓ Mention or reply to a user.\n\n${sig()}`);
            if (!groupAllowed.has(m.chat)) groupAllowed.set(m.chat, []);
            groupAllowed.get(m.chat).push(fixJid(target));
            ctx.reply(`✅ @${target.split('@')[0]} is now *allowed* even when group is locked.\n\n${sig()}`);
        }
    },
    {
        command: 'delallowed', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const target = m.quoted?.sender || ctx.args[0]?.replace(/[^0-9]/g,'') + '@s.whatsapp.net';
            const list   = groupAllowed.get(m.chat) || [];
            const idx    = list.indexOf(fixJid(target));
            if (idx !== -1) list.splice(idx, 1);
            ctx.reply(`✅ @${target.split('@')[0]} removed from allowed list.\n\n${sig()}`);
        }
    },
    {
        command: 'listallowed', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const list = groupAllowed.get(m.chat) || [];
            if (!list.length) return ctx.reply(`ℹ️ Allowed list is empty.\n\n${sig()}`);
            ctx.reply(`📋 *Allowed Users:*\n\n${list.map((j,i) => `${i+1}. @${j.split('@')[0]}`).join('\n')}\n\n${sig()}`);
        }
    },

    // ── .userid ───────────────────────────────────────────────────────────────
    {
        command: 'userid', category: 'group', group: true,
        execute: async (sock, m, ctx) => {
            const target = m.quoted?.sender || ctx.sender;
            ctx.reply(`🆔 *User ID*\n\nJID: \`${target}\`\nNumber: *+${target.split('@')[0]}*\n\n${sig()}`);
        }
    },

    // ── .vcf ─────────────────────────────────────────────────────────────────
    {
        command: 'vcf', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            await react(sock, m, '📇');
            const vcfData = ctx.participants.map(p => {
                const num = p.id.split('@')[0];
                return `BEGIN:VCARD\nVERSION:3.0\nFN:+${num}\nTEL:+${num}\nEND:VCARD`;
            }).join('\n');
            const buf = Buffer.from(vcfData, 'utf8');
            await sock.sendMessage(m.chat, {
                document: buf, filename: `${ctx.groupName.slice(0,30)}_members.vcf`,
                mimetype: 'text/vcard', caption: `📇 *${ctx.participants.length} contacts exported*\n\n${sig()}`,
            }, { quoted: m });
            await react(sock, m, '✅');
        }
    },

    // ── .tosgroup ─────────────────────────────────────────────────────────────
    {
        command: 'tosgroup', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const q = m.quoted;
            if (!q) return ctx.reply(`❗ Reply to a message to forward to all groups.\n\n${sig()}`);
            ctx.reply(`ℹ️ *Group broadcast requires accessing all groups.*\n_Use .tostatus to post to your status instead._\n\n${sig()}`);
        }
    },

    // ── .announcements ───────────────────────────────────────────────────────
    {
        command: 'announcements', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!ctx.text) return ctx.reply(`❓ Usage: *.announcements <message>*\n\n${sig()}`);
            const mentions = ctx.participants.map(p => p.id);
            await sock.sendMessage(m.chat, {
                text: `📢 *ANNOUNCEMENT*\n━━━━━━━━━━━━━━━━━━\n${ctx.text}\n━━━━━━━━━━━━━━━━━━\n_${ctx.groupName}_\n\n${sig()}`,
                mentions,
            }, { quoted: m });
        }
    },

    // ── .editsettings ────────────────────────────────────────────────────────
    {
        command: 'editsettings', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            if (!reqAdmin(ctx, ctx.reply)) return;
            const arg = ctx.args[0];
            if (arg === 'adminsonly') {
                await sock.groupSettingUpdate(m.chat, 'locked');
                ctx.reply(`🔒 *Only admins can edit group info now.*\n\n${sig()}`);
            } else {
                await sock.groupSettingUpdate(m.chat, 'unlocked');
                ctx.reply(`🔓 *All members can edit group info.*\n\n${sig()}`);
            }
        }
    },

    // ── .closetime / .opentime ────────────────────────────────────────────────
    {
        command: 'closetime', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const time = ctx.text;
            if (!time) return ctx.reply(`❓ Usage: *.closetime <HH:MM>*\nExample: _.closetime 22:00_\n\n${sig()}`);
            config.closeTime = time;
            ctx.reply(`🔒 *Group will auto-close at ${time}*\n\n${sig()}`);
        }
    },
    {
        command: 'opentime', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            const time = ctx.text;
            if (!time) return ctx.reply(`❓ Usage: *.opentime <HH:MM>*\nExample: _.opentime 06:00_\n\n${sig()}`);
            config.openTime = time;
            ctx.reply(`🔓 *Group will auto-open at ${time}*\n\n${sig()}`);
        }
    },

    // ── Anti-group features ────────────────────────────────────────────────────
    {
        command: 'antilink', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features.antilink = !config.features.antilink;
            const on = config.features.antilink;
            await react(sock, m, on ? '🛡️' : '❌');
            ctx.reply(`🛡️ *Anti-Link* is now *${on ? '✅ ON' : '❌ OFF'}*\n\n${sig()}`);
        }
    },
    {
        command: 'antilinkgc', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features.antilinkgc = !config.features.antilinkgc;
            const on = config.features.antilinkgc;
            await react(sock, m, on ? '🛡️' : '❌');
            ctx.reply(`🛡️ *Anti Group-Link* is now *${on ? '✅ ON' : '❌ OFF'}*\n_Blocks WhatsApp group links specifically_\n\n${sig()}`);
        }
    },
    {
        command: 'antibadword', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features.antibadword = !config.features.antibadword;
            const on = config.features.antibadword;
            await react(sock, m, on ? '🛡️' : '❌');
            ctx.reply(`🛡️ *Anti-Bad Word* is now *${on ? '✅ ON' : '❌ OFF'}*\n\n${sig()}`);
        }
    },
    {
        command: 'antibot', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features.antibot = !config.features.antibot;
            const on = config.features.antibot;
            await react(sock, m, on ? '🤖' : '❌');
            ctx.reply(`🤖 *Anti-Bot* is now *${on ? '✅ ON' : '❌ OFF'}*\n_Removes bots that join the group_\n\n${sig()}`);
        }
    },
    {
        command: 'antidemote', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features.antidemote = !config.features.antidemote;
            const on = config.features.antidemote;
            await react(sock, m, on ? '🛡️' : '❌');
            ctx.reply(`🛡️ *Anti-Demote* is now *${on ? '✅ ON' : '❌ OFF'}*\n_Kicks anyone who demotes the bot_\n\n${sig()}`);
        }
    },
    {
        command: 'antiforeign', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features.antiforeign = !config.features.antiforeign;
            const on = config.features.antiforeign;
            await react(sock, m, on ? '🛡️' : '❌');
            ctx.reply(`🛡️ *Anti-Foreign* is now *${on ? '✅ ON' : '❌ OFF'}*\n_Removes members with foreign country codes_\n\n${sig()}`);
        }
    },
    {
        command: 'antigroupmention', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features.antigroupmention = !config.features.antigroupmention;
            const on = config.features.antigroupmention;
            await react(sock, m, on ? '🛡️' : '❌');
            ctx.reply(`🛡️ *Anti-Group-Mention* is now *${on ? '✅ ON' : '❌ OFF'}*\n_Deletes messages that @mention all_\n\n${sig()}`);
        }
    },
    {
        command: 'antisticker', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            config.features.antisticker = !config.features.antisticker;
            const on = config.features.antisticker;
            await react(sock, m, on ? '🛡️' : '❌');
            ctx.reply(`🛡️ *Anti-Sticker* is now *${on ? '✅ ON' : '❌ OFF'}*\n\n${sig()}`);
        }
    },

    // ── .cancelkick ───────────────────────────────────────────────────────────
    {
        command: 'cancelkick', category: 'group', group: true, admin: true,
        execute: async (sock, m, ctx) => {
            groupKick.set(m.chat, { cancelled: true });
            ctx.reply(`✅ *Kick operation cancelled!*\n\n${sig()}`);
        }
    },

];

};

// ── module: plugins/image_tools.js ─────────────────────────────────────────
__bundleModules["plugins/image_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// LIAM EYES — IMAGE TOOLS (2 commands): remini, wallpaper
'use strict';
const axios  = require('axios');
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

module.exports = [
  ...__bundleRequire('library/imageedit'),   // local image editor (blur, grey, sepia, enhance, …)
  ...__bundleRequire('library/diag'),        // .diag — self-test for downloads & editing
  { command:'remini', category:'image',
    execute: async (sock,m,{reply}) => {
      const q = m.quoted||m;
      const mime = (q.msg||q).mimetype||'';
      if(!mime.includes('image')) return reply(`❗ *Reply to an image to enhance it!*\n\n${sig()}`);
      await react(sock,m,'✨');
      try {
        const buf = await sock.downloadMediaMessage(q);
        const FormData = require('form-data');
        const form = new FormData();
        form.append('image', buf, {filename:'photo.jpg',contentType:'image/jpeg'});
        const {data} = await axios.post('https://inferenceengine.vyro.ai/enhance',form,
          {headers:{...form.getHeaders(),'User-Agent':'okhttp/4.9.3'},timeout:30000,responseType:'arraybuffer'});
        await sock.sendMessage(m.chat,{
          image:Buffer.from(data),caption:`✨ *Image Enhanced (Remini)*\n\n${sig()}`
        },{quoted:m});
        await react(sock,m,'✅');
      } catch(e){
        // online enhancer failed → local enhancer (always available)
        try {
          const buf2 = await sock.downloadMediaMessage(q);
          const out  = await __bundleRequire('library/imageedit').enhanceBuffer(buf2);
          await sock.sendMessage(m.chat,{image:out,caption:`✨ *Image Enhanced*\n\n${sig()}`},{quoted:m});
          await react(sock,m,'✅');
        } catch(e2){await react(sock,m,'❌');reply(`❌ Enhance failed: ${e2.message}\n\n${sig()}`);}
      }
    }
  },

  { command:'wallpaper', category:'image',
    execute: async (sock,m,{text,reply}) => {
      const q = text||'abstract nature 4k';
      await react(sock,m,'🖼️');
      try {
        const queries = q.split(',').map(s=>s.trim()).slice(0,3);
        const results = [];
        for(const qr of queries){
          const url = `https://loremflickr.com/1920/1080/${encodeURIComponent(qr)}&${Date.now()}`;
          results.push({url,label:qr});
        }
        for(const r of results){
          await sock.sendMessage(m.chat,{
            image:{url:r.url},caption:`🖼️ *Wallpaper: ${r.label}*\n📐 1920×1080\n\n${sig()}`
          },{quoted:m});
          await new Promise(r2=>setTimeout(r2,500));
        }
        await react(sock,m,'✅');
      } catch(e){await react(sock,m,'❌');reply(`❌ Wallpaper failed: ${e.message}\n\n${sig()}`);}
    }
  },
];

};

// ── module: plugins/keepalive.js ───────────────────────────────────────────
__bundleModules["plugins/keepalive"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  LIAM EYES — keepalive.js  (always online, anti-idle, health beats)    ║
// ╚══════════════════════════════════════════════════════════════════════════╝
'use strict';
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';

// ── Global keep-alive engine (starts once, shared across restarts) ────────────
// Presence: always online — sends presenceUpdate every 2 min so WhatsApp
// never marks bot as "last seen" and disconnects drop-idle logic
let _kaStarted = false;

const startKeepalive = sock => {
    if (_kaStarted) return;
    _kaStarted = true;

    // ── Presence ping every 2 min ─────────────────────────────────────────
    const presencePing = setInterval(() => {
        try { sock.sendPresenceUpdate('available').catch(() => {}); } catch(_) {}
    }, 2 * 60 * 1000);

    // (the old self-DM heartbeat that sent + deleted a message in your own chat is gone — it left "You deleted this message" behind.
    //  The presence ping above keeps the session alive, and the supervisor restarts the bot if it ever freezes.)
    const heartbeat = null;

    // Cleanup on process exit
    process.once('SIGINT', () => { clearInterval(presencePing); clearInterval(heartbeat); });
    process.once('SIGTERM',() => { clearInterval(presencePing); clearInterval(heartbeat); });
};

// Auto-start when module is first loaded (sock injected via global)
setImmediate(() => { if (global._waSocket) startKeepalive(global._waSocket); });

module.exports = [
// ── .ping (enhanced with keepalive status) ───────────────────────────────────
{
    command:'ping2', category:'general', description:'Ping + keepalive status',
    execute: async (sock,m,{reply}) => {
        startKeepalive(sock); // ensure started
        const start = Date.now();
        await sock.sendMessage(m.chat, { react: { text: '🏓', key: m.key } });
        const lat = Date.now() - start;
        const up  = process.uptime();
        const d=~~(up/86400),h=~~(up%86400/3600),mn=~~(up%3600/60),s=~~(up%60);
        reply(
            `🏓 *Pong!*\n\n` +
            `⚡ *Latency:*  ${lat}ms\n` +
            `⏱️ *Uptime:*   ${d}d ${h}h ${mn}m ${s}s\n` +
            `🔋 *Keepalive:* ${_kaStarted ? '✅ Active' : '❌ Stopped'}\n` +
            `🌐 *Presence:*  ${sock.user ? '✅ Online' : '❌ Off'}\n\n` +
            sig()
        );
    }
},
// ── .ka ─ toggle keepalive ────────────────────────────────────────────────────
{
    command:'ka', category:'owner', description:'Toggle keepalive heartbeat (owner)', owner:true,
    execute: async (sock,m,{isCreator,reply}) => {
        if (!isCreator) return reply(config.message?.owner || '⚠️ Owner only!');
        config.features = config.features || {};
        config.features.keepalive = !config.features.keepalive;
        const on = config.features.keepalive;
        if (on) startKeepalive(sock);
        await sock.sendMessage(m.chat, { react: { text: on?'💚':'🔴', key: m.key } });
        reply(`${on?'💚':'🔴'} *Keepalive heartbeat:* ${on?'ON ✅':'OFF ❌'}\n\n${sig()}`);
    }
},
];

};

// ── module: plugins/media_tools.js ─────────────────────────────────────────
__bundleModules["plugins/media_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ─────────────────────────────────────────────────────────────────────────────
//  LIAM EYES — Media & Identity Tools
//  .pair  .share  .tostatus  .toprofile  .tomenuimg
//  .autobio  .menustyle
// ─────────────────────────────────────────────────────────────────────────────
const config = require('./settings');
const fs     = require('fs');
const path   = require('path');
const pino   = require('pino');

// ── Fancy bold-sans font ─────────────────────────────────────────────────────
function fancy(text) {
    const map = {
        A:'𝗔',B:'𝗕',C:'𝗖',D:'𝗗',E:'𝗘',F:'𝗙',G:'𝗚',H:'𝗛',I:'𝗜',J:'𝗝',K:'𝗞',L:'𝗟',
        M:'𝗠',N:'𝗡',O:'𝗢',P:'𝗣',Q:'𝗤',R:'𝗥',S:'𝗦',T:'𝗧',U:'𝗨',V:'𝗩',W:'𝗪',X:'𝗫',
        Y:'𝗬',Z:'𝗭',
        a:'𝗮',b:'𝗯',c:'𝗰',d:'𝗱',e:'𝗲',f:'𝗳',g:'𝗴',h:'𝗵',i:'𝗶',j:'𝗷',k:'𝗸',l:'𝗹',
        m:'𝗺',n:'𝗻',o:'𝗼',p:'𝗽',q:'𝗾',r:'𝗿',s:'𝘀',t:'𝘁',u:'𝘂',v:'𝘃',w:'𝘄',x:'𝘅',
        y:'𝘆',z:'𝘇',
        '0':'𝟬','1':'𝟭','2':'𝟮','3':'𝟯','4':'𝟰','5':'𝟱','6':'𝟲','7':'𝟳','8':'𝟴','9':'𝟵',
    };
    return text.split('').map(c => map[c] || c).join('');
}

// ── Auto-bio interval handle ─────────────────────────────────────────────────
let _bioClock = null;

// ── Media download helper ────────────────────────────────────────────────────
const dlMedia = async (sock, q) => {
    const { downloadContentFromMessage } = await import('@whiskeysockets/baileys');
    const mime   = (q.msg || q).mimetype || '';
    const type   = q.mtype ? q.mtype.replace(/Message/gi, '') : mime.split('/')[0];
    const stream = await downloadContentFromMessage(q.msg || q, type);
    let buf = Buffer.from([]);
    for await (const c of stream) buf = Buffer.concat([buf, c]);
    return buf;
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

module.exports = [

    // ─────────────────────────────────────────────────────────────────────────
    //  .pair <number>
    //  Spawns a temporary socket, gets a pairing code, sends the bare code
    //  first (easy copy), then replies to it with step-by-step instructions.
    //  When the number pairs, sends bare Session ID first, then instructions.
    // ─────────────────────────────────────────────────────────────────────────
    {
        command: 'pair',
        category: 'owner',
        owner: true,
        execute: async (sock, m, { args, reply, isCreator, prefix }) => {
            if (!isCreator) return reply(config.message.owner);

            const num = (args[0] || '').replace(/\D/g, '');
            if (!num || num.length < 7) {
                return reply(
                    `📱 *LIAM EYES — Pair a Number*\n\n` +
                    `Usage: *${prefix}pair 254712345678*\n\n` +
                    `Enter full number with country code, no + or spaces.\n\n` +
                    `Or use the pairing site: ${config.pairingSite}\n\n` +
                    `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
                );
            }

            await sock.sendMessage(m.chat, { react: { text: '⏳', key: m.key } });
            await reply(`⏳ _Connecting to pairing server for +${num}… (may take 20s if server is waking)_`);

            // ── Use pairing site API ──────────────────────────────────────────
            // The pairing site creates a dedicated socket that stays alive
            // until the user enters the code AND the session is saved.
            // Direct socket from bot conflicts on panel hosting.
            const siteBase = (config.pairingSite || 'https://liam-pannel.onrender.com/pair')
                .replace(/\/pair\b.*$/, '');

            // Step 1: Wake the server with a health ping first
            try {
                const healthUrl = siteBase + '/ping';
                const hU = new URL(healthUrl);
                await new Promise(res => {
                    const req = (hU.protocol === 'https:' ? require('https') : require('http'))
                        .get({ hostname: hU.hostname, path: '/ping', timeout: 5000 }, res);
                    req.on('error', () => res());
                    req.on('timeout', () => { req.destroy(); res(); });
                });
            } catch (_) {}

            // Step 2: Request pairing code
            let code = null, pairSid = null, apiError = null;
            try {
                const apiUrl = siteBase + '/code?number=' + encodeURIComponent(num);
                const u = new URL(apiUrl);
                const resp = await new Promise((resolve, reject) => {
                    const req = (u.protocol === 'https:' ? require('https') : require('http'))
                        .get(
                            { hostname: u.hostname, path: u.pathname + u.search,
                              timeout: 30000, headers: { 'User-Agent': 'LIAM-EYES/1.0' } },
                            (res) => {
                                let data = '';
                                res.on('data', d => data += d);
                                res.on('end', () => {
                                    try { resolve(JSON.parse(data)); }
                                    catch { resolve({ error: 'Bad response: ' + data.slice(0,80) }); }
                                });
                            }
                        );
                    req.on('error', reject);
                    req.on('timeout', () => { req.destroy(); reject(new Error('Pairing server timeout — it may still be waking. Try again in 30 seconds.')); });
                });
                if (resp.error) apiError = resp.error;
                else if (resp.code) { code = resp.code; pairSid = resp.sid; }
                else apiError = 'No code in response';
            } catch (e) { apiError = e.message; }

            if (!code) {
                await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } });
                return reply(
                    `❌ *Could not get pairing code*\n\n` +
                    `Reason: ${apiError || 'Unknown'}\n\n` +
                    `*Fixes:*\n` +
                    `• Log out all WhatsApp Web sessions on +${num}\n` +
                    `• Wait 30s (server may be waking) then try again\n` +
                    `• Use the site directly: ${config.pairingSite}\n\n` +
                    `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
                );
            }

            // ── Send the code ─────────────────────────────────────────────────
            await sock.sendMessage(m.chat, { react: { text: '🔑', key: m.key } });

            const codeMsg = await sock.sendMessage(m.chat, {
                text: `*${code}*`,
                contextInfo: { externalAdReply: {
                    title: '𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 — Pairing Code',
                    body: `📱 +${num}  •  ⏱️ Valid 60 seconds`,
                    thumbnailUrl: config.thumbUrl, sourceUrl: config.pairingSite, mediaType: 1,
                }}
            }, { quoted: m });

            await sock.sendMessage(m.chat, {
                text:
                    `📲 *How to link:*\n` +
                    `1️⃣ Open WhatsApp on *+${num}*\n` +
                    `2️⃣ Tap ⋮ Menu → *Linked Devices*\n` +
                    `3️⃣ Tap *Link with Phone Number*\n` +
                    `4️⃣ Enter the code above ↑\n\n` +
                    `⏱️ _Code expires in 60 seconds!_\n\n` +
                    `━━━━━━━━━━━━━━━━━━━━━━\n` +
                    `📦 *After linking:*\n` +
                    `A session ID (LIAM~...) will be sent to *+${num}'s* WhatsApp DM.\n\n` +
                    `1️⃣ Copy the LIAM~ message\n` +
                    `2️⃣ Panel → Startup/Env → set *SESSION_ID = LIAM~...*\n` +
                    `3️⃣ Click *Start/Restart*\n\n` +
                    `⚠️ _This code links a new session — set SESSION_ID to deploy!_\n\n` +
                    `> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`
            }, { quoted: codeMsg });
        }
    },

    {
        command: 'poststatus',
        category: 'tostatus',
        owner: true,
        execute: async (sock, m, { reply, isCreator }) => {
            if (!isCreator) return reply(config.message.owner);
            const q    = m.quoted || m;
            const mime = (q.msg || q).mimetype || '';
            if (!mime.includes('image') && !mime.includes('video'))
                return reply('❗ *Reply to an image or video* to post it as your status!');

            await sock.sendMessage(m.chat, { react: { text: '📤', key: m.key } });
            try {
                const buf = await dlMedia(sock, q);
                const payload = mime.includes('video')
                    ? { video: buf, caption: config.tagline }
                    : { image: buf, caption: config.tagline };
                await sock.sendMessage('status@broadcast', payload, { statusJidList: (global._statusRecipients ? global._statusRecipients() : []).concat([(sock.user?.id||'').split(':')[0] + '@s.whatsapp.net']) });
                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } });
                reply(`✅ *${fancy('Posted to Status!')}*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
            } catch (e) { reply(`❌ Failed: ${e.message}`); }
        }
    },

    // ─────────────────────────────────────────────────────────────────────────
    //  .toprofile — reply to an image → set as BOT's profile picture
    //  (strips the :0 device suffix from sock.user.id before calling updateProfilePicture)
    // ─────────────────────────────────────────────────────────────────────────
    {
        command: 'toprofile',
        category: 'media',
        owner: true,
        execute: async (sock, m, { reply, isCreator }) => {
            if (!isCreator) return reply(config.message.owner);
            const q    = m.quoted || m;
            const mime = (q.msg || q).mimetype || '';
            if (!mime.includes('image'))
                return reply('❗ *Reply to an image* to set it as the bot\'s profile picture!');

            await sock.sendMessage(m.chat, { react: { text: '🖼️', key: m.key } });
            try {
                const buf    = await dlMedia(sock, q);
                // Baileys returns id like "254712345678:0@s.whatsapp.net" — strip device suffix
                const botJid = (sock.user?.id || '').replace(/:\d+@/, '@');
                await sock.updateProfilePicture(botJid, buf);
                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } });
                reply(`✅ *${fancy('Bot Profile Pic Updated!')}*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
            } catch (e) { reply(`❌ Failed: ${e.message}\n_Ensure bot has permission to update its profile._`); }
        }
    },

    // ─────────────────────────────────────────────────────────────────────────
    //  .tomenuimg — reply to an image → replace .menu thumbnail
    // ─────────────────────────────────────────────────────────────────────────
    {
        command: 'tomenuimg',
        category: 'media',
        owner: true,
        execute: async (sock, m, { reply, isCreator }) => {
            if (!isCreator) return reply(config.message.owner);
            const q    = m.quoted || m;
            const mime = (q.msg || q).mimetype || '';
            if (!mime.includes('image'))
                return reply('❗ *Reply to an image* to set it as the menu thumbnail!');

            await sock.sendMessage(m.chat, { react: { text: '🖼️', key: m.key } });
            try {
                const buf     = await dlMedia(sock, q);
                const imgPath = path.join(__dirname, 'Resources', 'image.jpg');
                fs.writeFileSync(imgPath, buf);
                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } });
                reply(`✅ *${fancy('Menu Image Updated!')}*\n\n_Type .menu to see the new look!_\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
            } catch (e) { reply(`❌ Failed: ${e.message}`); }
        }
    },

    // ─────────────────────────────────────────────────────────────────────────
    //  .menustyle 1|2|3|4
    // ─────────────────────────────────────────────────────────────────────────

];

};

// ── module: plugins/multisession_tools.js ──────────────────────────────────
__bundleModules["plugins/multisession_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ════════════════════════════════════════════════════════════════════════════
'use strict';
const fs     = require('fs');
const path   = require('path');
const config = require('./settings');
const auth   = __bundleRequire('library/auth');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const OW    = ctx => ctx.isCreator;

const BACKUP = () => path.join(__dirname, 'sessions', 'backup');
const SESSION = () => path.join(__dirname, 'sessions');

module.exports = [

// ─────────────────────────────────────────────────────────────────────────
//  .sessionid — get current bot session ID / session for a number
// ─────────────────────────────────────────────────────────────────────────
{
    command: 'mysession', category: 'multisession', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(config.message.owner);
        const sessionDir = SESSION();
        const creds = path.join(sessionDir, 'creds.json');
        if (!fs.existsSync(creds)) return ctx.reply(`❌ No active session found.\n\n${sig()}`);
        const raw = fs.readFileSync(creds);
        const sid = 'LIAM~' + Buffer.from(raw).toString('base64url');
        await react(sock, m, '🔑');
        const sidMsg = await sock.sendMessage(m.chat, { text: sid }, { quoted: m });
        await sleep(500);
        sock.sendMessage(m.chat, {
            text: `🔑 *Your Current Bot Session ID*\n\n👆 Long-press the LIAM~ message above → *Copy*\n\n⚠️ _Never share this with anyone!_\n\n${sig()}`
        }, { quoted: sidMsg });
    }
},

// ─────────────────────────────────────────────────────────────────────────
//  .getsession <number> — retrieve saved session ID for a number
// ─────────────────────────────────────────────────────────────────────────
{
    command: 'getsession', category: 'multisession', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(config.message.owner);
        const num = (ctx.args[0] || '').replace(/\D/g, '');
        if (!num) return ctx.reply(`❓ Usage: *.getsession <number>*\nExample: _.getsession 254712345678_\n\n${sig()}`);

        const bDir = BACKUP();
        if (!fs.existsSync(bDir)) return ctx.reply(`❌ No backup directory.\n_Pair a number first._\n\n${sig()}`);

        const files = fs.readdirSync(bDir).filter(f => f.includes(num) && f.endsWith('.json'));
        if (!files.length) return ctx.reply(`❌ No saved session for +${num}\n\n_Sessions are auto-saved after .pair_\n\n${sig()}`);

        const data = JSON.parse(fs.readFileSync(path.join(bDir, files.sort().pop()), 'utf8'));
        const age  = Math.round((Date.now() - data.ts) / 60000);

        await react(sock, m, '🔑');
        const sidMsg = await sock.sendMessage(m.chat, { text: data.sid }, { quoted: m });
        await sleep(500);
        sock.sendMessage(m.chat, {
            text: `📋 *Session for +${num}*\n⏱️ Saved ${age} min ago\n\n👆 Long-press → Copy LIAM~ above\n\n${sig()}`
        }, { quoted: sidMsg });
    }
},

// ─────────────────────────────────────────────────────────────────────────
//  .listsessions — list all saved session backups
// ─────────────────────────────────────────────────────────────────────────
{
    command: 'listsessions', category: 'multisession', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(config.message.owner);
        const bDir = BACKUP();
        if (!fs.existsSync(bDir)) return ctx.reply(`❌ No backup directory.\n\n${sig()}`);

        const files = fs.readdirSync(bDir).filter(f => f.endsWith('.json'));
        if (!files.length) return ctx.reply(`📋 *No saved sessions yet.*\n_Pair a number with .pair to save one._\n\n${sig()}`);

        const list = files.slice(-20).map((f, i) => {
            try {
                const d = JSON.parse(fs.readFileSync(path.join(bDir, f), 'utf8'));
                const num = d.num || f.split('_')[1] || '?';
                const age = Math.round((Date.now() - d.ts) / 60000);
                return `${i + 1}. 📱 +${num}  ⏱️ ${age < 60 ? age + 'min' : Math.round(age/60) + 'hr'} ago`;
            } catch { return `${i+1}. 📁 ${f}`; }
        }).join('\n');

        ctx.reply(`📋 *Saved Session Backups*\n━━━━━━━━━━━━━━━━\n${list}\n\n_Use .getsession <number> to retrieve_\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────
//  .delsession <number> — delete a saved session backup
// ─────────────────────────────────────────────────────────────────────────
{
    command: 'delsession', category: 'multisession', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(config.message.owner);
        const num = (ctx.args[0] || '').replace(/\D/g, '');
        if (!num) return ctx.reply(`❓ Usage: *.delsession <number>*\n\n${sig()}`);

        const bDir = BACKUP();
        if (!fs.existsSync(bDir)) return ctx.reply(`❌ No backup directory.\n\n${sig()}`);

        const files = fs.readdirSync(bDir).filter(f => f.includes(num) && f.endsWith('.json'));
        if (!files.length) return ctx.reply(`❌ No session found for +${num}\n\n${sig()}`);

        files.forEach(f => { try { fs.unlinkSync(path.join(bDir, f)); } catch (_) {} });
        await react(sock, m, '🗑️');
        ctx.reply(`🗑️ *Deleted ${files.length} session backup(s) for +${num}*\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────
//  .activesessions — how many linked devices / active WA sessions
// ─────────────────────────────────────────────────────────────────────────
{
    command: 'activesessions', category: 'multisession', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(config.message.owner);
        try {
            const devices = await sock.getLinkedDevices?.() || [];
            // Session limit is looked up per-number, hidden from display
            const limit   = auth.getSessionLimit(ctx.senderNum, config.sessionLimits?.default || 3);
            ctx.reply(
                `📱 *Active Sessions — LIAM EYES*\n\n` +
                `🔗 Linked Devices: *${devices.length || 1}*\n` +
                `📊 Session Limit: *${limit}*\n` +
                `📶 Status: *Online*\n\n` +
                `${sig()}`
            );
        } catch {
            ctx.reply(`📱 *Active Sessions*\n\n🔗 Session: *Active (connected)*\n\n${sig()}`);
        }
    }
},

// ─────────────────────────────────────────────────────────────────────────
//  .setlimit <n> — set session limit for regular users
// ─────────────────────────────────────────────────────────────────────────
{
    command: 'setlimit', category: 'multisession', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(config.message.owner);
        const n = parseInt(ctx.args[0]);
        if (!n || n < 1 || n > 10) return ctx.reply(`❓ Usage: *.setlimit <1-10>*\nCurrent: *${config.sessionLimits?.default || 3}*\n\n${sig()}`);
        if (!config.sessionLimits) config.sessionLimits = {};
        config.sessionLimits.default = n;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Session limit set to ${n}*\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────
//  .getlink — get invite link for the pairing site
// ─────────────────────────────────────────────────────────────────────────
{
    command: 'getlink', category: 'multisession', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(config.message.owner);
        ctx.reply(
            `🔗 *LIAM EYES — Pairing Site*\n\n` +
            `${config.pairingSite}\n\n` +
            `_Share this with anyone who wants to pair a number_\n\n` +
            `${sig()}`
        );
    }
},

];

};

// ── module: plugins/other_tools.js ─────────────────────────────────────────
__bundleModules["plugins/other_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — OTHER TOOLS  (category: other)
//  Commands here: pair, share  (ping/runtime/time/botstatus/repo in others_extended)
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

module.exports = [

{
    command: 'share', category: 'other',
    execute: async (sock, m, { reply }) => {
        const site = config.pairingSite || 'https://liam-pannel.onrender.com/pair';
        reply(
            `📤 *Share LIAM EYES*\n\n` +
            `🔗 Pairing Site: ${site}\n` +
            `📦 GitHub: ${config.github}\n` +
            `📡 Channel: ${config.channel}\n\n` +
            `_Share with friends who want a WhatsApp bot!_\n\n${sig()}`
        );
    }
},

{
    command: 'changelog', category: 'other',
    execute: async (sock, m, { reply }) => {
        reply(
            `📋 *LIAM EYES Changelog*\n\n` +
            `*v14 — Latest*\n` +
            `✅ 325+ commands\n` +
            `✅ 4 menu styles (numbered dropdown, classic, cursive, grid)\n` +
            `✅ Bilingual AI chatbot (Swahili + English)\n` +
            `✅ Customizable status react emojis\n` +
            `✅ Session ID backup & recovery\n` +
            `✅ Anti-delete → DM forwarding\n` +
            `✅ Status view → DM forwarding\n` +
            `✅ Sports: 9 leagues + wrestling\n` +
            `✅ Encrypted admin credentials\n\n` +
            `*v13* — Menu styles, chatbot\n` +
            `*v12* — .pair split-message flow\n` +
            `*v11* — Pairing site optimization\n` +
            `*v10* — .pair, .share, 3 menu styles\n\n` +
            `${sig()}`
        );
    }
},

{
    command: 'features', category: 'other',
    execute: async (sock, m, { reply }) => {
        reply(
            `⚡ *LIAM EYES Features*\n\n` +
            `🤖 AI Tools — GPT, Gemini, Blackbox, DALL-E\n` +
            `🎵 Audio — MP3, pitch, effects, TTS\n` +
            `⬇️ Downloads — TikTok, Instagram, YouTube, Spotify\n` +
            `🖼️ Ephoto360 — 34 text effects\n` +
            `😂 Fun — Facts, jokes, memes, trivia\n` +
            `🎮 Games — Truth or dare, riddles\n` +
            `👥 Groups — Full admin toolkit (55+ commands)\n` +
            `🌄 Image — Remini enhance, wallpapers\n` +
            `👑 Owner — Full control panel\n` +
            `🕌 Religion — Quran & Bible\n` +
            `🔍 Search — Define, IMDB, lyrics, weather\n` +
            `⚙️ Settings — 60+ customization options\n` +
            `⚽ Sports — 9 leagues + wrestling\n` +
            `🛠️ Tools — 35+ utilities\n` +
            `📤 Status — Post to status\n` +
            `🌍 Translate — 100+ languages\n` +
            `🎬 Video — Convert, extract audio\n\n` +
            `_Total: 325+ commands_\n\n${sig()}`
        );
    }
},

{
    command: 'help2', category: 'other',
    execute: async (sock, m, { prefix, reply }) => {
        reply(
            `❓ *Quick Help Guide*\n\n` +
            `*Menu:*\n${prefix}menu — Show all categories\n` +
            `${prefix}menu 5 — Open category 5 directly\n` +
            `_Reply with a number_ → See commands\n\n` +
            `*Session:*\n${prefix}session — Show bot session ID\n` +
            `${prefix}pair — Pair a new number\n\n` +
            `*Settings:*\n${prefix}chatbot on — Enable AI chat\n` +
            `${prefix}mode public/private\n` +
            `${prefix}setmenu 1/2/3/4 — Change menu style\n\n` +
            `*Owner:*\n${prefix}restart — Restart bot\n` +
            `${prefix}reload — Reload plugins\n\n` +
            `${sig()}`
        );
    }
},

{
    command: 'about', category: 'other',
    execute: async (sock, m, { reply }) => {
        reply(
            `👁️ *About LIAM EYES*\n\n` +
            `LIAM EYES is a powerful, open-source WhatsApp bot built with Baileys.\n\n` +
            `🔹 Version: Alpha\n` +
            `🔹 Commands: 325+\n` +
            `🔹 Language: Node.js\n` +
            `🔹 Framework: @whiskeysockets/baileys\n` +
            `🔹 AI: Pollinations.ai (free)\n` +
            `🔹 Platform: Cross-platform\n\n` +
            `_👁️ Your Eyes in the WhatsApp World_\n\n` +
            `${sig()}`
        );
    }
},

];

};

// ── module: plugins/others_extended.js ─────────────────────────────────────
__bundleModules["plugins/others_extended"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — OTHERS / EXTRA COMMANDS  (~25 commands)
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const config = require('./settings');
const os     = require('os');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});
const sleep = ms => new Promise(r => setTimeout(r,ms));

// In-memory AFK store
const afkStore = new Map(); // jid → { reason, ts }

module.exports = [

// ─────────────────────────────────────────────────────────────────────────────
//  .botstatus — detailed bot status
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'botstatus', category: 'other',
    execute: async (sock, m, { reply, prefix, pushname }) => {
        const up    = process.uptime();
        const upStr = `${~~(up/86400)}d ${~~(up%86400/3600)}h ${~~(up%3600/60)}m`;
        const mem   = process.memoryUsage();
        const ping  = Math.max(0, Date.now() - (m.messageTimestamp || 0) * 1000);
        const cmds  = (global._PL && global._PL.count) ? global._PL.count() : (global._PL?.plugins?.size || '');
        const feats = Object.entries(config.features||{}).filter(([,v])=>v).map(([k])=>k);
        const box = [
            `╔═══════════╗`,
            `╔〚 *${config.settings?.title || '𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒'}* 〛╗`,
            `║✫ *ᴜsᴇʀ:* ${m.pushName || pushname || 'User'}`,
            `║✫ *ᴘʀᴇғɪx:* ${prefix || config.prefix || '.'}`,
            `║✫ *ᴍᴏᴅᴇ:* ${sock.public ? 'ᴘᴜʙʟɪᴄ' : 'ᴘʀɪᴠᴀᴛᴇ'}`,
            `║✫ *ᴄᴍᴅs:* ${cmds}`,
            `║✫ *ᴘɪɴɢ:* ${ping}ᴍs`,
            `║✫ *ʀᴀᴍ:* ${(mem.rss/1024/1024).toFixed(0)}ᴍʙ`,
            `║✫ *ᴜᴘ:* ${upStr}`,
            `║✫ *ʜᴏsᴛ:* ${global._hostName || 'ᴘᴀɴᴇʟ'}`,
            `╚═══════════╝`,
        ].join('\n');
        const txt = `${box}\n\n*Active features:*\n${feats.length ? feats.map(k => `✅ ${k}`).join('\n') : '_(none)_'}`;
        if (global._botImage) await sock.sendMessage(m.chat, { image: global._botImage, caption: txt });   // ← bot image: .botstatus and .menu only
        else reply(txt);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .ping / .ping2
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
//  .runtime — uptime info
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'runtime', category: 'other',
    execute: async (sock, m, { reply }) => {
        const up = process.uptime();
        reply(`⏱️ *Bot Runtime*\n\n⚡ ${~~(up/86400)}d ${~~(up%86400/3600)}h ${~~(up%3600/60)}m ${~~(up%60)}s\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .time — show current time for timezone
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
//  .repo — show GitHub repo
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'repo', category: 'other',
    execute: async (sock, m, { reply }) => {
        reply(`📦 *LIAM EYES Repository*\n\n🔗 ${config.github || 'https://github.com/Dialmw/LIAM-EYES'}\n\n⭐ Star us on GitHub!\n📡 Subscribe: ${config.channel}\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .afk — set AFK mode
// ─────────────────────────────────────────────────────────────────────────────

{
    command: 'unafk', category: 'general',
    execute: async (sock, m, { reply, sender, pushname }) => {
        const data = afkStore.get(sender);
        if (!data) return reply(`❗ You weren't AFK.\n\n${sig()}`);
        const away = Math.round((Date.now() - data.ts) / 60000);
        afkStore.delete(sender);
        await react(sock, m, '👋');
        reply(`✅ *${pushname} is back!*\n\nWas AFK for ${away} minute(s)\nReason was: _${data.reason}_\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .note / .notes / .deletenote — quick notes
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'note', category: 'general',
    execute: async (sock, m, { text, reply, sender }) => {
        if (!text) return reply(`❗ Usage: *.note <text>*\n\n${sig()}`);
        if (!config._notes) config._notes = new Map();
        if (!config._notes.has(sender)) config._notes.set(sender, []);
        config._notes.get(sender).push({ text, ts: Date.now() });
        await react(sock, m, '📝');
        reply(`📝 *Note saved!*\n\n_"${text}"_\n\nView with *.notes*\n\n${sig()}`);
    }
},
{
    command: 'notes', category: 'general',
    execute: async (sock, m, { reply, sender }) => {
        const list = config._notes?.get(sender) || [];
        if (!list.length) return reply(`📝 *No notes* — use *.note <text>* to add one\n\n${sig()}`);
        const out = list.map((n,i) => `${i+1}. ${n.text}`).join('\n');
        reply(`📝 *Your Notes (${list.length})*\n\n${out}\n\nDelete: *.deletenote <number>*\n\n${sig()}`);
    }
},
{
    command: 'deletenote', category: 'general',
    execute: async (sock, m, { args, reply, sender }) => {
        const i = parseInt(args[0]) - 1;
        const list = config._notes?.get(sender) || [];
        if (!list.length) return reply(`❗ No notes to delete.\n\n${sig()}`);
        if (isNaN(i) || i < 0 || i >= list.length) return reply(`❗ Valid number: 1-${list.length}\n\n${sig()}`);
        const [removed] = list.splice(i, 1);
        await react(sock, m, '🗑️');
        reply(`🗑️ *Deleted note ${i+1}*\n\n_"${removed.text}"_\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .pm — send private message (bot to user DM)
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'pm', category: 'general', owner: true,
    execute: async (sock, m, { args, text, isCreator, reply }) => {
        if (!isCreator) return reply('👑 Owner only!\n\n' + sig());
        const num = args[0]?.replace(/\D/g,'');
        const msg = args.slice(1).join(' ');
        if (!num || !msg) return reply(`❗ Usage: *.pm <number> <message>*\n\n${sig()}`);
        const jid = num + '@s.whatsapp.net';
        try {
            await sock.sendMessage(jid, { text: `👁️ *Message from LIAM EYES Owner*\n\n${msg}\n\n${sig()}` });
            await react(sock, m, '✅');
            reply(`✅ *Message sent to +${num}*\n\n${sig()}`);
        } catch(e){ reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .color — show color information for hex code
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'color', category: 'general',
    execute: async (sock, m, { args, reply }) => {
        const hex = (args[0] || '').replace('#','');
        if (!hex || !/^[0-9a-fA-F]{3,6}$/.test(hex)) return reply(`❗ Usage: *.color <hex>*\nExample: _.color ff5733_\n\n${sig()}`);
        const full = hex.length === 3 ? hex.split('').map(c=>c+c).join('') : hex.padEnd(6,'0');
        const r=parseInt(full.slice(0,2),16), g=parseInt(full.slice(2,4),16), b=parseInt(full.slice(4,6),16);
        const img = `https://singlecolorimage.com/get/${full}/200x100`;
        try {
            await sock.sendMessage(m.chat,{image:{url:img},caption:
                `🎨 *Color #${full.toUpperCase()}*\n\n🔴 R: ${r} · 🟢 G: ${g} · 🔵 B: ${b}\n💡 Hex: #${full.toUpperCase()}\n\n${sig()}`
            },{quoted:m});
        } catch(e){ reply(`🎨 Color #${full.toUpperCase()}\nR:${r} G:${g} B:${b}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .speedtest — internet speed estimate
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'speedtest', category: 'other',
    execute: async (sock, m, { reply }) => {
        await react(sock, m, '⚡');
        const start = Date.now();
        try {
            await axios.get('https://httpbin.org/bytes/512000', { timeout: 12000, responseType: 'arraybuffer' });
            const ms   = Date.now() - start;
            const mbps = ((0.512 * 8) / (ms / 1000)).toFixed(1);
            reply(`⚡ *Speed Test*\n\n📥 Download: ~${mbps} Mbps\n⏱️ Latency: ${ms}ms\n\n_Note: This is an estimate based on bot server speed_\n\n${sig()}`);
        } catch(e){ reply(`❌ Speed test failed: ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .weather2 — detailed weather (second provider)
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'weather2', category: 'search',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❗ Usage: *.weather2 <city>*\n\n${sig()}`);
        await react(sock, m, '🌤️');
        try {
            const { data } = await axios.get(`https://wttr.in/${encodeURIComponent(text)}?format=4`, { timeout: 8000 });
            reply(`🌤️ *Weather*\n\n${data}\n\n${sig()}`);
            await react(sock, m, '✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .horoscope — daily horoscope
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'horoscope', category: 'fun',
    execute: async (sock, m, { args, reply }) => {
        const signs = ['aries','taurus','gemini','cancer','leo','virgo','libra','scorpio','sagittarius','capricorn','aquarius','pisces'];
        const sign  = (args[0] || '').toLowerCase();
        if (!signs.includes(sign))
            return reply(`❗ Usage: *.horoscope <sign>*\nSigns: ${signs.join(', ')}\n\n${sig()}`);
        await react(sock, m, '🔮');
        try {
            const { data } = await axios.post(`https://horoscope-app-api.vercel.app/api/v1/get-horoscope/daily?sign=${sign}&day=TODAY`, {}, { timeout: 8000 });
            const h = data?.data;
            reply(`🔮 *${sign.charAt(0).toUpperCase()+sign.slice(1)} Horoscope*\n\n${h?.horoscope_data || 'The stars are aligning... try again.'}\n\n${sig()}`);
            await react(sock, m, '✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .meme2 — fetch meme with search (alternative)
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'meme2', category: 'fun',
    execute: async (sock, m, { args, reply }) => {
        await react(sock, m, '😂');
        try {
            const sub = args.length ? args.join('+') : 'funny';
            const { data } = await axios.get(`https://meme-api.com/gimme/${sub}`, { timeout: 10000 });
            if (!data?.url) throw new Error('No meme found');
            await sock.sendMessage(m.chat,{
                image:{url:data.url},
                caption:`😂 *${data.title||'Meme'}*\n👆 r/${data.subreddit||'memes'}\n\n${sig()}`
            },{quoted:m});
            await react(sock, m, '✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .riddle — random riddle
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'riddle', category: 'fun',
    execute: async (sock, m, { reply }) => {
        const riddles = [
            { q: "I speak without a mouth and hear without ears. I have no body, but I come alive with the wind. What am I?", a: "An echo" },
            { q: "The more you take, the more you leave behind. What am I?", a: "Footsteps" },
            { q: "What has hands but can't clap?", a: "A clock" },
            { q: "What gets wetter the more it dries?", a: "A towel" },
            { q: "What can travel around the world while staying in one corner?", a: "A stamp" },
            { q: "I have cities, but no houses live there. I have mountains, but no trees grow there. I have water, but no fish swim there. What am I?", a: "A map" },
            { q: "The more you have of it, the less you see. What is it?", a: "Darkness" },
        ];
        const r = riddles[Math.floor(Math.random()*riddles.length)];
        await react(sock, m, '🧩');
        await reply(`🧩 *Riddle*\n\n_${r.q}_\n\n||Answer: ${r.a}||  ← swipe/tap to reveal\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .wouldyou — would you rather
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'wouldyou', category: 'games',
    execute: async (sock, m, { reply }) => {
        const questions = [
            "Would you rather be invisible or be able to fly?",
            "Would you rather always speak your mind or never speak at all?",
            "Would you rather live in the past or the future?",
            "Would you rather be famous but broke or unknown but rich?",
            "Would you rather lose all your memories or never create new ones?",
            "Would you rather have unlimited money or unlimited time?",
            "Would you rather be able to talk to animals or speak every language?",
        ];
        const q = questions[Math.floor(Math.random()*questions.length)];
        reply(`🤔 *Would You Rather?*\n\n${q}\n\nReply with A or B!\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .compliment — send a random compliment
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
//  .roast — playful roast
// ─────────────────────────────────────────────────────────────────────────────

];

};

// ── module: plugins/owner_controls.js ──────────────────────────────────────
__bundleModules["plugins/owner_controls"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — OWNER CONTROLS  (~44 commands)
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const fs     = require('fs');
const path   = require('path');
const os     = require('os');
const { exec } = require('child_process');
const config = require('./settings');
const { encrypt } = __bundleRequire('library/liam');

const sig     = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react   = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});
const OW      = ctx => ctx.isCreator;
const ownerErr= '👑 This command is for the bot owner only!\n\n' + sig();
const getTmp  = ext => path.join(os.tmpdir(), `liam_${Date.now()}${ext}`);
const sleep   = ms => new Promise(r => setTimeout(r, ms));
const fixJid  = j  => (j||'').replace(/:\d+@/g,'@');

// ── Warn system (in-memory) ────────────────────────────────────────────────
const warnStore = new Map(); // jid → count
const getWarn = jid => warnStore.get(jid) || 0;
const addWarn = jid => { warnStore.set(jid, (warnStore.get(jid)||0)+1); return warnStore.get(jid); };
const resetWarn = jid => warnStore.set(jid, 0);

// ── AZA store (auto-reply) ─────────────────────────────────────────────────
const azaStore = new Map(); // keyword → reply text

module.exports = [

// ─────────────────────────────────────────────────────────────────────────────
//  .owner — show owner contact card
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'owner', category: 'owner',
    execute: async (sock, m, { reply }) => {
        const num = config.owner || '';
        await sock.sendMessage(m.chat, {
            contacts: {
                displayName: '𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 Owner',
                contacts: [{ vcard: `BEGIN:VCARD\nVERSION:3.0\nFN:LIAM EYES Owner\nTEL;type=CELL;type=VOICE;waid=${num}:+${num}\nEND:VCARD` }]
            }
        }, { quoted: m });
        reply(`👑 *Bot Owner*\n\n📞 +${num}\n👁️ LIAM EYES Alpha\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .block / .unblock — block/unblock a user
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'block', category: 'owner', owner: true,
    execute: async (sock, m, { reply, isCreator, quoted }) => {
        if (!isCreator) return reply(ownerErr);
        const jid = fixJid(quoted?.sender || m.quoted?.sender || '');
        if (!jid) return reply('❗ Reply to a message from the user to block.\n\n' + sig());
        await react(sock, m, '🚫');
        await sock.updateBlockStatus(jid, 'block').catch(() => {});
        reply(`🚫 *Blocked* @${jid.split('@')[0]}\n\n${sig()}`);
    }
},
{
    command: 'unblock', category: 'owner', owner: true,
    execute: async (sock, m, { args, reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        const num = args[0]?.replace(/\D/g,'');
        if (!num) return reply('❗ Usage: *.unblock <number>*\n\n' + sig());
        const jid = num + '@s.whatsapp.net';
        await sock.updateBlockStatus(jid, 'unblock').catch(() => {});
        await react(sock, m, '✅');
        reply(`✅ *Unblocked* @${num}\n\n${sig()}`);
    }
},
{
    command: 'unblockall', category: 'owner', owner: true,
    execute: async (sock, m, { reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        await react(sock, m, '⏳');
        try {
            const blocked = await sock.fetchBlocklist();
            for (const jid of blocked) {
                await sock.updateBlockStatus(jid, 'unblock').catch(()=>{});
                await sleep(800);
            }
            reply(`✅ *Unblocked ${blocked.length} users*\n\n${sig()}`);
        } catch(e) { reply('❌ ' + e.message); }
    }
},
{
    command: 'listblocked', category: 'owner', owner: true,
    execute: async (sock, m, { reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        try {
            const list = await sock.fetchBlocklist();
            if (!list.length) return reply('📋 *No blocked users*\n\n' + sig());
            reply(`🚫 *Blocked Users (${list.length})*\n\n${list.map((j,i)=>`${i+1}. +${j.split('@')[0]}`).join('\n')}\n\n${sig()}`);
        } catch(e) { reply('❌ ' + e.message); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .join / .leave — join/leave groups
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'join', category: 'owner', owner: true,
    execute: async (sock, m, { args, reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        const link = args[0];
        if (!link) return reply('❗ Usage: *.join <invite_link>*\n\n' + sig());
        const code = link.split('/').pop();
        try {
            await react(sock, m, '🔗');
            await sock.groupAcceptInvite(code);
            reply(`✅ *Joined group!*\n\n${sig()}`);
        } catch(e) { reply(`❌ Join failed: ${e.message}\n\n${sig()}`); }
    }
},
{
    command: 'leave', category: 'owner', owner: true,
    execute: async (sock, m, { args, reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        const gid = args[0] || (m.isGroup ? m.chat : '');
        if (!gid) return reply('❗ Use in group or: *.leave <groupId>*\n\n' + sig());
        try {
            await react(sock, m, '👋');
            await sock.groupLeave(gid);
            reply(`✅ Left group!\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .delete — delete a replied-to message
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'delete', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, quoted, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const q = m.quoted;
        if (!q) return reply('❗ Reply to a message to delete it.\n\n' + sig());
        await sock.sendMessage(m.chat, { delete: q.key }).catch(() => {});
        await react(sock, m, '🗑️');
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .setbio — change bot's WhatsApp bio/about
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'setbio', category: 'owner', owner: true,
    execute: async (sock, m, { text, reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        if (!text) return reply('❗ Usage: *.setbio <text>*\n\n' + sig());
        try {
            await sock.updateProfileStatus(text);
            await react(sock, m, '✅');
            reply(`✅ *Bio updated!*\n\n_"${text}"_\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .setprofilepic — change bot's WhatsApp profile picture
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'setprofilepic', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const q = m.quoted || m;
        const mime = (q.msg || q).mimetype || '';
        if (!mime.includes('image')) return reply('❗ Reply to an image.\n\n' + sig());
        try {
            await react(sock, m, '🖼️');
            const buf = await sock.downloadMediaMessage(q.msg || q);
            await sock.updateProfilePicture(sock.user.id, buf);
            await react(sock, m, '✅');
            reply(`✅ *Profile picture updated!*\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .getpp — get profile picture of a user
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'getpp', category: 'tools',
    execute: async (sock, m, { args, reply, quoted, sender }) => {
        const jid = args[0]?.includes('@')
            ? args[0]
            : args[0]?.replace(/\D/g,'') ? args[0].replace(/\D/g,'') + '@s.whatsapp.net'
            : fixJid(m.quoted?.sender || sender);
        try {
            await react(sock, m, '🖼️');
            const url = await sock.profilePictureUrl(jid, 'image');
            await sock.sendMessage(m.chat, {
                image: { url }, caption: `🖼️ *Profile Picture*\n👤 @${jid.split('@')[0]}\n\n${sig()}`,
            }, { quoted: m });
            await react(sock, m, '✅');
        } catch(e) { reply(`❌ No profile pic found\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .ppprivacy / .lastseen / .readreceipts / .online — WA privacy settings
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'ppprivacy', category: 'owner', owner: true,
    execute: async (sock, m, { args, reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        const val = args[0] || 'contacts';
        const valid = ['all','contacts','contact_blacklist','none'];
        if (!valid.includes(val)) return reply(`❗ Options: ${valid.join(', ')}\n\nUsage: *.ppprivacy contacts*\n\n${sig()}`);
        try {
            await sock.updateProfilePicturePrivacy(val);
            await react(sock, m, '✅');
            reply(`✅ *Profile pic visibility → ${val}*\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},
{
    command: 'lastseen', category: 'owner', owner: true,
    execute: async (sock, m, { args, reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        const val = args[0] || 'contacts';
        try {
            await sock.updateLastSeenPrivacy(val);
            await react(sock, m, '✅');
            reply(`✅ *Last Seen → ${val}*\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},
{
    command: 'readreceipts', category: 'owner', owner: true,
    execute: async (sock, m, { args, reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        const val = args[0] || 'all';
        try {
            await sock.updateReadReceiptsPrivacy(val);
            await react(sock, m, '✅');
            reply(`✅ *Read Receipts → ${val}*\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},
{
    command: 'online', category: 'owner', owner: true,
    execute: async (sock, m, { args, isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const on = (args[0] || 'toggle') !== 'off';
        await sock.sendPresenceUpdate(on ? 'available' : 'unavailable').catch(()=>{});
        config.features.alwaysonline = on;
        await react(sock, m, on ? '🟢' : '🔴');
        reply(`${on ? '🟢' : '🔴'} *Always Online → ${on ? 'ON' : 'OFF'}*\n\n${sig()}`);
    }
},
{
    command: 'gcaddprivacy', category: 'owner', owner: true,
    execute: async (sock, m, { args, reply, isCreator }) => {
        if (!isCreator) return reply(ownerErr);
        const val = args[0] || 'contacts';
        try {
            await sock.updateGroupsAddPrivacy(val);
            await react(sock, m, '✅');
            reply(`✅ *Group Add Privacy → ${val}*\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .disk — disk usage info
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'disk', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        exec('df -h /', (err, stdout) => {
            const lines = stdout?.trim().split('\n');
            const info  = lines?.[1]?.split(/\s+/) || [];
            reply(
                `💾 *Disk Usage*\n\n` +
                `Total:  ${info[1]||'N/A'}\n` +
                `Used:   ${info[2]||'N/A'} (${info[4]||'?'})\n` +
                `Free:   ${info[3]||'N/A'}\n\n${sig()}`
            );
        });
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .hostip — get server public IP
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'hostip', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        try {
            const { data } = await axios.get('https://api.ipify.org?format=json', { timeout: 6000 });
            const loc = await axios.get(`https://ipapi.co/${data.ip}/json/`, { timeout: 6000 });
            reply(
                `🌐 *Server Info*\n\n` +
                `🔹 IP: \`${data.ip}\`\n` +
                `🔹 Country: ${loc.data?.country_name || 'N/A'}\n` +
                `🔹 City: ${loc.data?.city || 'N/A'}\n` +
                `🔹 ISP: ${loc.data?.org || 'N/A'}\n` +
                `🔹 Platform: ${os.platform()} ${os.arch()}\n` +
                `🔹 Node: ${process.version}\n\n${sig()}`
            );
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .groupid — get current group JID
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'groupid', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        if (!m.isGroup) return reply('❗ Use in a group.\n\n' + sig());
        reply(`📋 *Group ID*\n\n\`${m.chat}\`\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .listgroups — list all groups bot is in
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'listgroups', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        try {
            const allChats = Object.keys(sock.store?.chats?.all?.() || {});
            const groups   = allChats.filter(j => j.endsWith('@g.us'));
            if (!groups.length) return reply('📋 Not in any groups yet.\n\n' + sig());
            const lines = [];
            for (const g of groups.slice(0, 30)) {
                const meta = await sock.groupMetadata(g).catch(() => null);
                if (meta) lines.push(`▸ ${meta.subject} (${meta.participants.length} members)`);
            }
            reply(`👥 *Groups (${groups.length})*\n\n${lines.join('\n')}\n\n${sig()}`);
        } catch(e) { reply('❌ ' + e.message); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .react — react to a message
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'react', category: 'owner', owner: true,
    execute: async (sock, m, { args, isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const emoji = args[0];
        if (!emoji) return reply('❗ Usage: *.react <emoji>* (reply to a message)\n\n' + sig());
        const target = m.quoted || m;
        await sock.sendMessage(m.chat, { react: { text: emoji, key: target.key } }).catch(() => {});
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .warn / .listwarn / .resetwarn — warn system
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'warn', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, text, reply, quoted, groupAdmins, isBotAdmins }) => {
        if (!isCreator) return reply(ownerErr);
        const jid = fixJid(m.quoted?.sender || '');
        if (!jid) return reply('❗ Reply to a user\'s message.\n\n' + sig());
        const num = addWarn(jid);
        const limit = config.warnLimit || 3;
        await react(sock, m, '⚠️');
        const reason = text || 'No reason given';
        let msg = `⚠️ *Warning ${num}/${limit}*\n\n👤 @${jid.split('@')[0]}\n📝 Reason: ${reason}\n\n`;
        if (num >= limit) {
            msg += '🔴 *LIMIT REACHED — Taking action!*';
            if (m.isGroup && isBotAdmins) {
                await sock.groupParticipantsUpdate(m.chat, [jid], 'remove').catch(()=>{});
            }
            resetWarn(jid);
        } else {
            msg += `_${limit - num} warning(s) left before action_`;
        }
        msg += `\n\n${sig()}`;
        await sock.sendMessage(m.chat, { text: msg, mentions: [jid] }, { quoted: m });
    }
},
{
    command: 'warnlist', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        if (!warnStore.size) return reply('📋 *No active warnings*\n\n' + sig());
        const lines = [...warnStore.entries()].map(([j,c]) => `👤 @${j.split('@')[0]} — ⚠️ ${c} warn(s)`);
        reply(`⚠️ *Active Warnings*\n\n${lines.join('\n')}\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .restart — restart the bot
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'restart', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        await react(sock, m, '🔄');
        await reply(`🔄 *Restarting LIAM EYES...*\n\nBe back in a moment!\n\n${sig()}`);
        await sleep(2000);
        process.exit(0);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .update — check for + apply GitHub updates
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'update', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        await sock.sendMessage(m.chat, { react: { text: '🔄', key: m.key } });
        const { doUpdate } = __bundleRequire('library/updater');
        await doUpdate(sock, m, reply);
    }
},


// ─────────────────────────────────────────────────────────────────────────────
//  .repo — show bot repository info
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
//  .deljunk / .cleartemp — clear temp files
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'deljunk', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const tmpDir = os.tmpdir();
        let count = 0;
        try {
            const files = fs.readdirSync(tmpDir).filter(f => f.startsWith('liam_'));
            files.forEach(f => {
                try { fs.unlinkSync(path.join(tmpDir, f)); count++; } catch(_) {}
            });
            await react(sock, m, '🗑️');
            reply(`🗑️ *Cleaned ${count} temp files*\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .modestatus — toggle public/private mode
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'modestatus', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply, args }) => {
        if (!isCreator) return reply(ownerErr);
        const mode = (args[0] || (sock.public ? 'private' : 'public')).toLowerCase();
        if (!['public','private'].includes(mode)) return reply('❗ Usage: *.modestatus public/private*\n\n' + sig());
        sock.public = mode === 'public';
        await react(sock, m, mode === 'public' ? '🌍' : '🔒');
        reply(`${mode === 'public' ? '🌍' : '🔒'} *Mode → ${mode.toUpperCase()}*\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .toviewonce — convert media to view-once
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'toviewonce', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const q = m.quoted;
        if (!q) return reply('❗ Reply to a media message.\n\n' + sig());
        const mime = (q.msg || q).mimetype || '';
        try {
            await react(sock, m, '👁️');
            const buf = await sock.downloadMediaMessage(q.msg || q);
            if (mime.includes('image')) {
                await sock.sendMessage(m.chat, { image: buf, viewOnce: true, caption: '' }, { quoted: m });
            } else if (mime.includes('video')) {
                await sock.sendMessage(m.chat, { video: buf, viewOnce: true, caption: '' }, { quoted: m });
            } else if (mime.includes('audio')) {
                await sock.sendMessage(m.chat, { audio: buf, viewOnce: true, mimetype: 'audio/mp4' }, { quoted: m });
            } else {
                return reply('❌ Unsupported media type.\n\n' + sig());
            }
            await react(sock, m, '✅');
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .vv2 — reveal view-once media (alias)
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
//  .dlvo — download view-once from link
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'dlvo', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const q = m.quoted;
        if (!q) return reply('❗ Reply to a view-once message.\n\n' + sig());
        try {
            await react(sock, m, '⬇️');
            const buf = await sock.downloadMediaMessage(q.msg || q);
            const mime = (q.msg || q).mimetype || '';
            if (mime.includes('video'))
                await sock.sendMessage(m.chat, { video: buf, caption: '📥 Downloaded\n\n' + sig() }, { quoted: m });
            else if (mime.includes('audio'))
                await sock.sendMessage(m.chat, { audio: buf, mimetype: 'audio/mp4' }, { quoted: m });
            else
                await sock.sendMessage(m.chat, { image: buf, caption: '📥 Downloaded\n\n' + sig() }, { quoted: m });
            await react(sock, m, '✅');
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .broadcast — send message to all private chats
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'broadcast', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, text, reply }) => {
        if (!isCreator) return reply(ownerErr);
        if (!text) return reply('❗ Usage: *.broadcast <message>*\n\n' + sig());
        await react(sock, m, '📣');
        try {
            const chats = Object.keys(sock.store?.chats?.all?.() || {}).filter(j => j.endsWith('@s.whatsapp.net'));
            let sent = 0;
            for (const jid of chats.slice(0, 50)) {
                try {
                    await sock.sendMessage(jid, { text: `📣 *LIAM EYES Broadcast*\n\n${text}\n\n${sig()}` });
                    sent++;
                    await sleep(1500);
                } catch(_) {}
            }
            reply(`✅ *Broadcast sent to ${sent} chats*\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .aza / .setaza / .resetaza — auto-response keywords
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'setaza', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, args, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const sep = args.indexOf('|');
        if (sep < 0 || sep === 0 || sep === args.length-1)
            return reply('❗ Usage: *.setaza keyword | response*\nExample: _.setaza hi | Hello there!_\n\n' + sig());
        const keyword = args.slice(0, sep).join(' ').toLowerCase();
        const response = args.slice(sep+1).join(' ');
        azaStore.set(keyword, response);
        if (!config._azaStore) config._azaStore = azaStore;
        await react(sock, m, '✅');
        reply(`✅ *Auto-reply set*\nKeyword: *${keyword}*\nReply: _${response}_\n\n${sig()}`);
    }
},
{
    command: 'aza', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        if (!azaStore.size) return reply('📋 *No auto-replies set*\n\nUse *.setaza keyword | response*\n\n' + sig());
        const list = [...azaStore.entries()].map(([k,v],i)=>`${i+1}. *${k}* → ${v}`).join('\n');
        reply(`🤖 *Auto-Replies*\n\n${list}\n\n${sig()}`);
    }
},
{
    command: 'resetaza', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, args, reply }) => {
        if (!isCreator) return reply(ownerErr);
        if (args[0]) {
            azaStore.delete(args[0].toLowerCase());
            reply(`✅ *Removed:* ${args[0]}\n\n${sig()}`);
        } else {
            azaStore.clear();
            reply(`✅ *All auto-replies cleared*\n\n${sig()}`);
        }
        await react(sock, m, '🗑️');
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .listbadword — show bad words list
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'listbadword', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const list = config.badwords || [];
        if (!list.length) return reply('📋 *No bad words configured*\n\n' + sig());
        reply(`🚫 *Bad Words List (${list.length})*\n\n${list.map((w,i)=>`${i+1}. ||${w}||`).join('\n')}\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .listignorelist — ignored JIDs
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'listignorelist', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const list = config.ignoreList || [];
        if (!list.length) return reply('📋 *Ignore list is empty*\n\n' + sig());
        reply(`📵 *Ignore List (${list.length})*\n\n${list.map((j,i)=>`${i+1}. @${j.split('@')[0]}`).join('\n')}\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .listsudo — sudo users
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'listsudo', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const list = config.sudo || [];
        if (!list.length) return reply('📋 *No sudo users set*\n\n' + sig());
        reply(`🛡️ *Sudo Users (${list.length})*\n\n${list.map((n,i)=>`${i+1}. +${n}`).join('\n')}\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .delstickercmd / .setstickercmd — custom sticker command name
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'setstickercmd', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, args, reply }) => {
        if (!isCreator) return reply(ownerErr);
        const cmd = args[0]?.toLowerCase();
        if (!cmd) return reply('❗ Usage: *.setstickercmd <name>*\n\n' + sig());
        config.stickerCmd = cmd;
        await react(sock, m, '✅');
        reply(`✅ *Sticker command → .${cmd}*\n\n${sig()}`);
    }
},
{
    command: 'delstickercmd', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        delete config.stickerCmd;
        await react(sock, m, '✅');
        reply(`✅ *Sticker command reset to default (.sticker)*\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .autosavestatus — toggle auto-save statuses to folder
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
//  .sessionid — show session ID for a number
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'sessionid', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, args, reply }) => {
        if (!isCreator) return reply(ownerErr);

        // ── Locate creds — check all known paths ────────────────────────
        // Bot sessions live in sessions/main/creds.json regardless of how
        // the bot was linked (panel, pairing site, env var, or .pair cmd)
        const baseDir   = __dirname;
        const mainCreds = path.join(baseDir, 'sessions', 'main', 'creds.json');
        const oldCreds  = path.join(baseDir, 'sessions', 'creds.json');
        const backupDir = path.join(baseDir, 'sessions', 'backup');

        // No args → show current bot session
        if (!args[0]) {
            // Priority: sessions/main/creds.json → sessions/creds.json → SESSION_ID env var
            const envSid    = process.env.SESSION_ID || process.env.LIAM_SESSION_ID || '';
            const credsPath = fs.existsSync(mainCreds) ? mainCreds
                            : fs.existsSync(oldCreds)  ? oldCreds
                            : null;

            // If no creds file but we have env SESSION_ID, return that
            if (!credsPath && envSid && envSid.startsWith('LIAM~')) {
                await sock.sendMessage(m.chat,{react:{text:'🔑',key:m.key}}).catch(()=>{});
                const sidMsg = await sock.sendMessage(m.chat,{text:envSid},{quoted:m});
                await sleep(600);
                return sock.sendMessage(m.chat,{
                    text: `🔑 *Your Bot Session ID*\n\n` +
                          `👆 Long-press *LIAM~* above → *Copy*\n\n` +
                          `📌 Source: _SESSION_ID environment variable_\n\n` +
                          `⚠️ _Never share this with anyone!_\n\n` +
                          `${sig()}`
                },{quoted:sidMsg});
            }

            if (!credsPath)
                return reply(
                    `❌ *Session file not found*\n\n` +
                    `Looked in:\n` +
                    `• sessions/main/creds.json\n` +
                    `• sessions/creds.json\n` +
                    `• SESSION_ID env var\n\n` +
                    `The bot is connected, so the session must exist.\n` +
                    `Try restarting and using .sessionid again.\n\n${sig()}`
                );

            await sock.sendMessage(m.chat, { react: { text: '🔑', key: m.key } }).catch(()=>{});
            const raw = fs.readFileSync(credsPath);
            const sid = 'LIAM~' + Buffer.from(raw).toString('base64url');

            // Send bare SID (easy to long-press copy)
            const sidMsg = await sock.sendMessage(m.chat, { text: sid }, { quoted: m });
            await sleep(600);
            return sock.sendMessage(m.chat, {
                text:
                    `🔑 *Your Bot Session ID*\n\n` +
                    `👆 Long-press the *LIAM~* message above → *Copy*\n\n` +
                    `⚠️ _Never share this with anyone!_\n\n` +
                    `📌 Use it in:\n` +
                    `• settings.js → sessionId: "..."\n` +
                    `• Or as SESSION_ID env var on your panel\n\n` +
                    `${sig()}`
            }, { quoted: sidMsg });
        }

        // Args provided → look up backup for a specific number
        const num = args[0].replace(/\D/g,'');
        if (!fs.existsSync(backupDir))
            return reply(`❌ No backup directory.\n_Pair a number first with .pair_\n\n${sig()}`);

        const files = fs.readdirSync(backupDir).filter(f => f.includes(num) && f.endsWith('.json'));
        if (!files.length)
            return reply(`❌ No saved session for +${num}\n\n_Sessions save automatically during .pair_\n\n${sig()}`);

        const latest = files.sort().pop();
        const data   = JSON.parse(fs.readFileSync(path.join(backupDir, latest), 'utf8'));
        const age    = Math.round((Date.now() - data.ts) / 60000);

        await sock.sendMessage(m.chat, { react: { text: '📋', key: m.key } }).catch(()=>{});
        const sidMsg = await sock.sendMessage(m.chat, { text: data.sid }, { quoted: m });
        await sleep(600);
        sock.sendMessage(m.chat, {
            text: `📋 *Saved Session for +${num}*\n⏱️ Saved ${age} min ago\n\n👆 Long-press → Copy LIAM~ above\n\n${sig()}`
        }, { quoted: sidMsg });
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .getabout — get a user's about/status text
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'getabout', category: 'tools',
    execute: async (sock, m, { args, sender, reply }) => {
        const jid = args[0]?.replace(/\D/g,'') ? args[0].replace(/\D/g,'') + '@s.whatsapp.net' : fixJid(m.quoted?.sender || sender);
        try {
            const { status } = await sock.fetchStatus(jid);
            reply(`💬 *About @${jid.split('@')[0]}*\n\n${status || '_(empty)_'}\n\n${sig()}`);
        } catch(e) { reply(`❌ Could not fetch about: ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .noprivacy — reset all privacy to default (all visible)
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'noprivacy', category: 'owner', owner: true,
    execute: async (sock, m, { isCreator, reply }) => {
        if (!isCreator) return reply(ownerErr);
        try {
            await Promise.all([
                sock.updateLastSeenPrivacy('all'),
                sock.updateOnlinePrivacy('all'),
                sock.updateProfilePicturePrivacy('all'),
                sock.updateStatusPrivacy('all'),
                sock.updateReadReceiptsPrivacy('all'),
                sock.updateGroupsAddPrivacy('all'),
            ]).catch(()=>{});
            await react(sock, m, '✅');
            reply(`✅ *All privacy → Everyone (all)*\n\n${sig()}`);
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .alladmin — promote all group members to admin
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'alladmin', category: 'owner', owner: true, group: true,
    execute: async (sock, m, { isCreator, reply, participants, isBotAdmins }) => {
        if (!isCreator) return reply(ownerErr);
        if (!isBotAdmins) return reply('❌ Bot needs admin rights.\n\n' + sig());
        const nonAdmins = participants.filter(p => !p.admin).map(p => p.id);
        if (!nonAdmins.length) return reply('✅ Everyone is already admin!\n\n' + sig());
        await react(sock, m, '👑');
        for (const jid of nonAdmins) {
            await sock.groupParticipantsUpdate(m.chat, [jid], 'promote').catch(()=>{});
            await sleep(500);
        }
        reply(`✅ *Promoted ${nonAdmins.length} members to admin*\n\n${sig()}`);
    }
},

    // ─────────────────────────────────────────────────────────────────────────
    //  .sessions — list all session backups  |  .sessions <number> → show SID
    // ─────────────────────────────────────────────────────────────────────────
    {
        command: 'sessions', category: 'owner', owner: true,
        execute: async (sock, m, ctx) => {
            if (!ctx.isCreator) return ctx.reply(config.message.owner);
            const { args } = ctx;
            const backupDir = path.join(__dirname, 'sessions', 'backup');

            if (!fs.existsSync(backupDir))
                return ctx.reply(`❌ No sessions backup directory found.\nPair a number first with *.pair*\n\n${sig()}`);

            const files = fs.readdirSync(backupDir).filter(f => f.endsWith('.json'));
            if (!files.length)
                return ctx.reply(`❌ No session backups saved yet.\n_Sessions are auto-saved after pairing._\n\n${sig()}`);

            // .sessions <number> → show the session ID for that number
            if (args[0]) {
                const num = args[0].replace(/\D/g, '');
                const match = files.filter(f => f.includes(num));
                if (!match.length)
                    return ctx.reply(`❌ No session found for +${num}\n\n${sig()}`);
                const data = JSON.parse(fs.readFileSync(path.join(backupDir, match[match.length - 1])));
                const age  = Math.round((Date.now() - data.ts) / 60000);
                const sidMsg = await sock.sendMessage(m.chat, { text: data.sid }, { quoted: m });
                await sleep(400);
                return ctx.reply(`📋 *Session for +${num}*\n⏱️ Saved ${age} min ago\n👆 Long-press above to copy\n\n${sig()}`);
            }

            // No args → list all session backups
            const list = files.slice(-20).map(f => {
                try {
                    const d = JSON.parse(fs.readFileSync(path.join(backupDir, f)));
                    const num = d.num || f.replace('.json', '');
                    const age = Math.round((Date.now() - d.ts) / 60000);
                    return `📱 +${num}  (${age < 60 ? age + 'min' : Math.round(age/60) + 'hr'} ago)`;
                } catch { return `📁 ${f}`; }
            }).join('\n');

            ctx.reply(
                `📋 *Session Backups — LIAM EYES*\n` +
                `━━━━━━━━━━━━━━━━━━━━━━\n${list}\n\n` +
                `_Use *.sessions <number>* to get a specific SID_\n\n${sig()}`
            );
        }
    },

    // ── .cc — send the control panel link ──────────────────────────────
    {
        command: 'cc', category: 'owner', owner: true, description: 'Get the web control panel link',
        execute: async (sock, m, ctx) => {
            if (!ctx.isCreator) return ctx.reply(config.message.owner);
            const url =
                process.env.RENDER_EXTERNAL_URL ||
                config.dashboardUrl ||
                (process.env.PORT ? `http://localhost:${process.env.PORT}` : null);
            await sock.sendMessage(m.chat, { react: { text: '🖥️', key: m.key } }).catch(()=>{});
            if (!url) {
                return ctx.reply(
                    `⚠️ *Couldn't detect your panel URL automatically*\n\n` +
                    `If you're on Render this should be automatic — check your \`RENDER_EXTERNAL_URL\` env var.\n` +
                    `On other hosts, set \`dashboardUrl\` in settings.js manually.\n\n${sig()}`
                );
            }
            return ctx.reply(
                `🖥️ *LIAM EYES Control Center*\n\n` +
                `🔗 ${url}\n\n` +
                `🔑 Password: set via *.setpass* or your \`DASHBOARD_PASSWORD\` env var\n\n` +
                `_Keep this link private — anyone with the password can read and send your WhatsApp messages._\n\n${sig()}`
            );
        }
    },

    // ── .setpass — change the dashboard password ─────────────────────────
    {
        command: 'setpass', category: 'owner', owner: true, description: 'Set the web control panel password',
        execute: async (sock, m, ctx) => {
            if (!ctx.isCreator) return ctx.reply(config.message.owner);
            const newPass = (ctx.args || []).join(' ').trim();
            if (!newPass) {
                return ctx.reply(`⚠️ *Usage:* .setpass <new password>\n\n${sig()}`);
            }
            if (newPass.length < 4) {
                return ctx.reply(`⚠️ Password too short — use at least 4 characters.\n\n${sig()}`);
            }
            if (process.env.DASHBOARD_PASSWORD) {
                return ctx.reply(
                    `⚠️ *Can't change it from here* — your \`DASHBOARD_PASSWORD\` env var overrides ` +
                    `whatever is in settings.js. Update it in your hosting panel's environment settings instead.\n\n${sig()}`
                );
            }
            config.dashboardPassword = newPass;
            try {
                const settingsPath = path.join(__dirname, 'settings.js');
                let src = fs.readFileSync(settingsPath, 'utf8');
                const re = /dashboardPassword:\s*process\.env\.DASHBOARD_PASSWORD\s*\|\|\s*"[^"]*"/;
                if (re.test(src)) {
                    src = src.replace(re, `dashboardPassword: process.env.DASHBOARD_PASSWORD || "${newPass.replace(/"/g, '\\"')}"`);
                    fs.writeFileSync(settingsPath, src);
                }
            } catch (e) { /* live change still applied even if persisting to disk fails */ }
            await sock.sendMessage(m.chat, { react: { text: '🔑', key: m.key } }).catch(()=>{});
            return ctx.reply(`🔑 *Panel password updated* ✅\n\nLog in with your new password next time.\n\n${sig()}`);
        }
    },

];

};

// ── module: plugins/ping.js ────────────────────────────────────────────────
__bundleModules["plugins/ping"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
module.exports = {
    command: 'ping', description: 'Check bot response speed', category: 'general',
    execute: async (sock, m, { reply }) => {
        const start = Date.now();
        await sock.sendMessage(m.chat, { react: { text: '🏓', key: m.key } });
        reply(`🏓 *Pong!*\n⚡ *Speed:* ${Date.now() - start}ms`);
    }
};

};

// ── module: plugins/play.js ────────────────────────────────────────────────
__bundleModules["plugins/play"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ── LIAM EYES — play.js  (music downloader, fast delivery)
'use strict';
const yts  = require('yt-search');
const { dlAudio, fmtDur } = __bundleRequire('library/dl');
const config = require('./settings');
const sig  = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';

module.exports = [

// ── .play — fast search + download
{
    command: 'play', category: 'audio', description: 'Download music from YouTube',
    execute: async (sock, m, { text, prefix, reply, sender }) => {
        if (!text) return reply(
            `🎧 *LIAM EYES MUSIC*\n\n┌─❖\n│ ✦ Send a song name\n│ ✦ Example: ${prefix}play faded alan walker\n└───────────────◉\n\n${sig()}`
        );

        // Instant feedback — react immediately
        await sock.sendMessage(m.chat, { react: { text: '🎶', key: m.key } });

        // Send processing message fast
        let proc = null;
        try {
            proc = await sock.sendMessage(m.chat,
                { text: `🔍 *Searching:* _"${text}"_\n⏳ Please wait...` },
                { quoted: m }
            );
        } catch(_) {}

        // Search
        let vid;
        try {
            if (/^https?:\/\//i.test(text)) {
                vid = { url: text, title: text, timestamp: '', views: '', thumbnail: '' };
            } else {
                const { videos } = await yts(text);
                if (!videos?.length) throw new Error('No results');
                vid = videos[0];
            }
        } catch(e) {
            await sock.sendMessage(m.chat, { react: { text: '😔', key: m.key } });
            const txt = `❌ *Not found*\n\n💡 Try: _${prefix}play artist - song name_\n\n${sig()}`;
            proc ? sock.sendMessage(m.chat, { text: txt, edit: proc.key }).catch(()=>{}) : reply(txt);
            return;
        }

        // Update: found song
        await sock.sendMessage(m.chat, { react: { text: '⬇️', key: m.key } });
        if (proc) sock.sendMessage(m.chat, {
            text: `✅ *Song Found!*\n\n🎵 *${vid.title}*\n⏱️ ${fmtDur(vid)}${vid.views ? ' | 👁️ ' + vid.views : ''}\n\n⬇️ _Starting download..._`,
            edit: proc.key,
        }).catch(() => {});

        // Download — sequential API chain
        try {
            const result = await dlAudio(vid.url, vid.title);

            // Update message before sending audio
            if (proc) sock.sendMessage(m.chat, {
                text: `🎉 *Ready!*\n\n🎵 ${result.title || vid.title}\n✅ _Sending now..._`,
                edit: proc.key,
            }).catch(() => {});

            await sock.sendMessage(m.chat, { react: { text: '⚡', key: m.key } });

            // Send audio — WhatsApp fetches from URL directly (fast delivery)
            await sock.sendMessage(m.chat, {
                audio: { url: result.url },
                mimetype: 'audio/mpeg',
                fileName: `${(result.title || vid.title).slice(0, 50)}.mp3`,
                contextInfo: {
                    mentionedJid: [sender],
                    externalAdReply: {
                        title: '🎧 LIAM EYES Music',
                        body: result.title || vid.title,
                        thumbnailUrl: vid.thumbnail || config.thumbUrl,
                        sourceUrl: config.channel || 'https://whatsapp.com/channel/0029VbBeZTc1t90aZjks9v2S',
                        mediaType: 1,
                    },
                },
            }, { quoted: m });

            await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } });

        } catch(e) {
            await sock.sendMessage(m.chat, { react: { text: '💀', key: m.key } });
            const errTxt = `💥 *Download Failed*\n\n❌ ${e.message.split('\n')[0]}\n\n💡 Try *${prefix}play2* to force file delivery\n\n${sig()}`;
            proc
                ? sock.sendMessage(m.chat, { text: errTxt, edit: proc.key }).catch(() => {})
                : reply(errTxt);
        }
    },
},

// ── .play2 — always sends as document file
{
    command: 'play2', category: 'audio', description: 'Send music as downloadable file',
    execute: async (sock, m, { text, prefix, reply }) => {
        if (!text) return reply(`🎵 *Usage:* ${prefix}play2 <song name>\n_Sends as file — guaranteed delivery_\n\n${sig()}`);
        await sock.sendMessage(m.chat, { react: { text: '🔍', key: m.key } });
        try {
            let vid;
            if (/^https?:\/\//i.test(text)) { vid = { url: text, title: 'audio' }; }
            else {
                const { videos } = await yts(text);
                vid = videos?.[0];
                if (!vid) throw new Error('No results');
            }
            await reply(`⬇️ _Getting:_ *${vid.title || vid.url}* ${fmtDur(vid)}`);
            await sock.sendMessage(m.chat, { react: { text: '⬇️', key: m.key } });
            const result = await dlAudio(vid.url, vid.title);
            await sock.sendMessage(m.chat, {
                document: { url: result.url },
                mimetype: 'audio/mpeg',
                fileName: `${(result.title || vid.title || 'audio').slice(0, 60)}.mp3`,
            }, { quoted: m });
            await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } });
        } catch(e) {
            await sock.sendMessage(m.chat, { react: { text: '💥', key: m.key } });
            reply(`💥 *play2 failed:* _${e.message.split('\n')[0]}_\n\n${sig()}`);
        }
    },
},

// ── .plays — send multiple songs
{
    command: 'plays', category: 'audio', description: 'Send multiple songs',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`🎶 *Usage:* .plays <query>  or  .plays 3 <query>\n\n${sig()}`);
        const nm = text.match(/^(\d)\s+/);
        const count = nm ? Math.min(5, +nm[1]) : 4;
        const q = nm ? text.slice(nm[0].length) : text;
        await sock.sendMessage(m.chat, { react: { text: '🎵', key: m.key } });
        try {
            const vids = (await yts(q)).videos?.slice(0, count);
            if (!vids?.length) throw new Error('No results');
            await reply(`🎶 *${vids.length} songs found* — downloading...\n\n${vids.map((v,i)=>`${i+1}. ${v.title}`).join('\n')}\n\n${sig()}`);
            let sent = 0, fail = 0;
            for (const [i, vid] of vids.entries()) {
                try {
                    const res = await dlAudio(vid.url, vid.title);
                    await sock.sendMessage(m.chat, {
                        audio: { url: res.url }, mimetype: 'audio/mpeg',
                        fileName: `${(res.title || vid.title).slice(0,60)}.mp3`,
                    }, { quoted: m });
                    sent++;
                    if (i < vids.length - 1) await new Promise(r => setTimeout(r, 1200));
                } catch(e) { fail++; }
            }
            await sock.sendMessage(m.chat, { react: { text: sent ? '✅' : '❌', key: m.key } });
            reply(`${sent ? '✅' : '❌'} *Done:* ${sent}/${vids.length} sent${fail ? `, ${fail} failed` : ''}\n\n${sig()}`);
        } catch(e) {
            await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } });
            reply(`❌ ${e.message}\n\n${sig()}`);
        }
    },
},
];

};

// ── module: plugins/presence_tools.js ──────────────────────────────────────
__bundleModules["plugins/presence_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  LIAM EYES — presence_tools.js  (online mode, bio, typing, read)       ║
// ╚══════════════════════════════════════════════════════════════════════════╝
'use strict';
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

module.exports = [

// ── .online — force presence to always-online ─────────────────────────────

// ── .setbio — change bot's WhatsApp status bio ───────────────────────────────

// ── .setname — change bot's display name ─────────────────────────────────────
{
    command:'setname', category:'owner', description:'Change bot profile name', owner:true,
    execute: async (sock,m,{text,isCreator,reply,prefix}) => {
        if (!isCreator) return reply(config.message?.owner);
        if (!text) return reply(`👤 *Usage:* ${prefix}setname <new name>\n\n${sig()}`);
        await react(sock,m,'👤');
        try {
            await sock.updateProfileName(text);
            reply(`✅ *Name updated!* → ${text}\n\n${sig()}`);
        } catch(e) {
            reply(`❌ Name update failed: ${e.message}\n\n${sig()}`);
        }
    }
},

// ── .autoread — toggle auto-read all messages ─────────────────────────────────

// ── .autotyping — toggle auto composing indicator ────────────────────────────
{
    command:'autotyping', category:'owner', description:'Toggle auto typing indicator', owner:true,
    execute: async (sock,m,{isCreator,reply}) => {
        if (!isCreator) return reply(config.message?.owner);
        config.features = config.features || {};
        config.features.autotyping = !config.features.autotyping;
        const on = config.features.autotyping;
        await react(sock,m,on?'⌨️':'⚫');
        reply(`${on?'⌨️':'⚫'} *Auto Typing:* ${on?'ON':'OFF'}\n\n${sig()}`);
    }
},

// ── .status — show all feature toggles ───────────────────────────────────────
{
    command:'status2', category:'owner', description:'Show all bot feature toggles', owner:true,
    execute: async (sock,m,{isCreator,reply,prefix}) => {
        if (!isCreator) return reply(config.message?.owner);
        const f = config.features || {};
        const T = k => f[k] ? '✅' : '❌';
        reply(
            `⚙️ *LIAM EYES — Feature Status*\n\n` +
            `${T('antidelete')} Anti-Delete\n` +
            `${T('alwaysonline')} Always Online\n` +
            `${T('autoread')} Auto Read\n` +
            `${T('autotyping')} Auto Typing\n` +
            `${T('chatbot')} Chatbot\n` +
            `${T('antilink')} Anti-Link\n` +
            `${T('welcome')} Welcome/Goodbye\n` +
            `${T('autoviewstatus')} Auto View Status\n` +
            `${T('autoreactstatus')} Auto React Status\n` +
            `${T('keepalive')} Keepalive Heartbeat\n` +
            `${T('autosavestatus')} Auto Save Status\n\n` +
            `_Toggle any with: ${prefix}<feature name>_\n\n` +
            sig()
        );
    }
},

];

};

// ── module: plugins/reaction_tools.js ──────────────────────────────────────
__bundleModules["plugins/reaction_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const config = require('./settings');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

// ── GIF/Image reaction via tenor API (free, no key needed) ───────────────
const tenorGif = async (search) => {
    try {
        const url = `https://api.tenor.com/v1/search?q=${encodeURIComponent(search)}&limit=15&media_filter=basic&client_key=liam_eyes`;
        const { data } = await axios.get(url, { timeout: 8000 });
        const results  = data?.results || [];
        if (!results.length) throw new Error('No results');
        const pick = results[Math.floor(Math.random() * results.length)];
        return pick?.media?.[0]?.gif?.url || pick?.media?.[0]?.mp4?.url;
    } catch {
        // Fallback: waifu.pics anime reaction GIFs
        const endpoints = {
            hug:   'https://api.waifu.pics/sfw/hug',
            kiss:  'https://api.waifu.pics/sfw/kiss',
            slap:  'https://api.waifu.pics/sfw/slap',
            pat:   'https://api.waifu.pics/sfw/pat',
            wave:  'https://api.waifu.pics/sfw/wave',
            smile: 'https://api.waifu.pics/sfw/smile',
            happy: 'https://api.waifu.pics/sfw/happy',
            default: 'https://api.waifu.pics/sfw/hug',
        };
        const ep = endpoints[search.toLowerCase()] || endpoints.default;
        try {
            const { data } = await axios.get(ep, { timeout: 8000 });
            return data?.url;
        } catch { return null; }
    }
};

const sendGif = async (sock, m, ctx, term, caption) => {
    await react(sock, m, '⏳');
    try {
        const url = await tenorGif(term);
        if (url) {
            const isGif = url.includes('.gif');
            await sock.sendMessage(m.chat, {
                [isGif ? 'video' : 'video']: { url },
                caption,
                gifPlayback: true
            }, { quoted: m });
        } else {
            ctx.reply(`${caption}\n\n${sig()}`);
        }
        await react(sock, m, '✅');
    } catch(e) {
        await react(sock, m, '❌');
        ctx.reply(`❌ Reaction failed: ${e.message}\n\n${sig()}`);
    }
};

const makeReaction = (command, term, emoji, action) => ({
    command, category: 'reaction',
    execute: async (sock, m, ctx) => {
        const target = ctx.quoted?.sender
            ? '@' + ctx.quoted.sender.split('@')[0]
            : ctx.text ? ctx.text.replace('@','') : 'everyone';
        const caption = `${emoji} *${ctx.pushname}* ${action} *${target}*\n\n${sig()}`;
        await sendGif(sock, m, ctx, term, caption);
    }
});

module.exports = [
    makeReaction('hug',        'anime hug',        '🤗', 'hugs'),
    makeReaction('kiss',       'anime kiss',        '😘', 'kisses'),
    makeReaction('slap',       'anime slap',        '👋', 'slaps'),
    makeReaction('pat',        'anime pat head',    '🥰', 'pats'),
    makeReaction('cuddle',     'anime cuddle',      '💕', 'cuddles with'),
    makeReaction('poke',       'anime poke',        '👉', 'pokes'),
    makeReaction('wave',       'anime wave',        '👋', 'waves at'),
    makeReaction('highfive',   'anime high five',   '🙌', 'high fives'),
    makeReaction('punch',      'anime punch',       '👊', 'punches'),
    makeReaction('bite',       'anime bite',        '😈', 'bites'),
    makeReaction('lick',       'anime lick',        '👅', 'licks'),
    makeReaction('blush',      'anime blush',       '😳', 'makes blush'),
    makeReaction('cry',        'anime cry sad',     '😢', 'makes cry'),
    makeReaction('laugh',      'anime laugh',       '😂', 'laughs with'),
    makeReaction('smile',      'anime smile',       '😊', 'smiles at'),
    makeReaction('happy',      'anime happy',       '😄', 'is happy with'),
    makeReaction('dance',      'anime dance',       '💃', 'dances with'),
    makeReaction('stare',      'anime stare',       '👀', 'stares at'),
    makeReaction('pout',       'anime pout',        '😤', 'pouts at'),
    makeReaction('wink',       'anime wink',        '😉', 'winks at'),

    // ── Text-only reactions (no GIF needed) ──────────────────────────────

{
        command: 'dare2', category: 'reaction',
        execute: async (sock, m, ctx) => {
            const dares = [
                'Send a voice note singing your favourite song 🎵',
                'Change your WhatsApp bio for 1 hour 😂',
                'Send the last 5 photos in your gallery 📸',
                'Call someone randomly and say "I love you" ❤️',
                'Post an embarrassing story on your status for 1hr 😬',
                'Do 20 push-ups RIGHT NOW 💪',
                'Change your profile picture for 1 hour 😜',
                'Text your crush something nice 💌',
                'Send a 30-second video of you dancing 💃',
                'Confess something to the group 😳',
            ];
            ctx.reply(`🔥 *DARE!*\n\n${dares[~~(Math.random() * dares.length)]}\n\n${sig()}`);
        }
    },
    {
        command: 'truth2', category: 'reaction',
        execute: async (sock, m, ctx) => {
            const truths = [
                'What is your biggest secret? 🤫',
                'Who was your first crush? 😍',
                'What is your most embarrassing moment? 😂',
                'Have you ever lied to get out of trouble? 🤥',
                'What do you really think of the person who sent this? 🤔',
                'What is the worst thing you have ever done? 😬',
                'Who in this group do you find most attractive? 👀',
                'Have you ever read someone\'s messages without permission? 🙊',
                'What is a bad habit you have never told anyone? 😅',
                'What is your most searched thing on Google? 🔍',
            ];
            ctx.reply(`💬 *TRUTH!*\n\n${truths[~~(Math.random() * truths.length)]}\n\n${sig()}`);
        }
    },
];

};

// ── module: plugins/religion_tools.js ──────────────────────────────────────
__bundleModules["plugins/religion_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// LIAM EYES — RELIGION TOOLS (2 commands): bible, quran
'use strict';
const axios = require('axios');
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

module.exports = [
  { command:'bible', category:'religion',
    execute: async (sock,m,{text,reply}) => {
      await react(sock,m,'✝️');
      try {
        let verse;
        if(text && /\d/.test(text)){
          const [ref] = text.split(' ');
          const {data} = await axios.get(`https://bible-api.com/${encodeURIComponent(ref)}?translation=kjv`,{timeout:10000});
          verse = `📖 *${data.reference}*\n━━━━━━━━━━━━━━━━\n${data.text.trim()}\n\n_KJV Translation_`;
        } else {
          const {data} = await axios.get('https://bible-api.com/data/kjv/verses.json',{timeout:10000}).catch(()=>({data:null}));
          const {data:r} = await axios.get('https://beta.ourmanna.com/api/v1/get?format=json&order=random',{timeout:10000});
          const v = r?.verse?.details;
          verse = v ? `📖 *${v.reference}*\n━━━━━━━━━━━━━━━━\n${v.text.trim()}\n\n_Daily Bible Verse_` : `📖 *John 3:16*\n━━━━━━━━━━━━━━━━\nFor God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.\n\n_KJV_`;
        }
        reply(`✝️ ${verse}\n\n${sig()}`);
        await react(sock,m,'✅');
      } catch{
        reply(`✝️ *Bible Verse*\n━━━━━━━━━━━━━━━━\n"Trust in the LORD with all your heart and lean not on your own understanding."\n\n📖 Proverbs 3:5\n\n${sig()}`);
      }
    }
  },

  { command:'quran', category:'religion',
    execute: async (sock,m,{text,reply}) => {
      await react(sock,m,'☪️');
      try {
        const [surah,ayah] = (text||'2:255').split(':').map(Number);
        const s = surah||2, a = ayah||255;
        const {data} = await axios.get(`https://api.alquran.cloud/v1/ayah/${s}:${a}/editions/quran-simple,en.sahih`,{timeout:10000});
        if(data.status!=='OK') throw new Error('Invalid reference');
        const arabic = data.data[0];
        const english = data.data[1];
        reply(`☪️ *Surah ${arabic.surah.englishName} (${arabic.surah.name})*\n*Verse ${arabic.numberInSurah}*\n━━━━━━━━━━━━━━━━\n🕌 *Arabic:*\n${arabic.text}\n\n📖 *English (Sahih):*\n${english.text}\n\n${sig()}`);
        await react(sock,m,'✅');
      } catch{
        reply(`☪️ *Quran — Ayat al-Kursi*\n(2:255)\n━━━━━━━━━━━━━━━━\nAllah — there is no deity except Him, the Ever-Living, the Self-Sustaining. Neither drowsiness overtakes Him nor sleep...\n\n${sig()}`);
      }
    }
  },
];

};

// ── module: plugins/search_tools.js ────────────────────────────────────────
__bundleModules["plugins/search_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// LIAM EYES — SEARCH TOOLS (7 commands)
// define, define2, imdb, lyrics, shazam, weather, yts
'use strict';
const axios  = require('axios');
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

module.exports = [

  { command:'define', category:'search',
    execute: async (sock,m,{text,reply}) => {
      if(!text) return reply(`❓ Usage: *.define <word>*\n\n${sig()}`);
      await react(sock,m,'📖');
      try {
        const {data} = await axios.get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(text)}`,{timeout:10000});
        const entry = data[0]; const meaning = entry.meanings[0];
        const def = meaning.definitions[0];
        reply(`📖 *${entry.word}*\n━━━━━━━━━━━━━━━\n🏷️ *Part of speech:* ${meaning.partOfSpeech}\n\n📝 *Definition:*\n${def.definition}${def.example?'\n\n💬 *Example:*\n"'+def.example+'"':''}\n${entry.phonetics?.[0]?.text?'\n🔊 *Phonetic:* '+entry.phonetics[0].text:''}\n\n${sig()}`);
        await react(sock,m,'✅');
      } catch(e){await react(sock,m,'❌');reply(`❌ Definition not found for *${text}*\n\n${sig()}`);}
    }
  },

  { command:'define2', category:'search',
    execute: async (sock,m,{text,reply}) => {
      if(!text) return reply(`❓ Usage: *.define2 <word>*\n_Alternative dictionary_\n\n${sig()}`);
      await react(sock,m,'📚');
      try {
        const {data} = await axios.get(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(text)}`,{timeout:10000});
        const entry = data[0];
        const allMeanings = entry.meanings.slice(0,3).map(m2=>
          `*${m2.partOfSpeech}:*\n${m2.definitions.slice(0,2).map((d,i)=>`  ${i+1}. ${d.definition}`).join('\n')}`
        ).join('\n\n');
        const synonyms = entry.meanings[0]?.definitions[0]?.synonyms?.slice(0,5).join(', ') || '';
        reply(`📚 *${entry.word}* — Extended Definition\n━━━━━━━━━━━━━━━\n${allMeanings}${synonyms?'\n\n🔗 *Synonyms:* '+synonyms:''}\n\n${sig()}`);
        await react(sock,m,'✅');
      } catch{await react(sock,m,'❌');reply(`❌ Word *${text}* not found\n\n${sig()}`);}
    }
  },

  { command:'weather', category:'search',
    execute: async (sock,m,{text,reply}) => {
      if(!text) return reply(`❓ Usage: *.weather <city>*\nExample: *.weather Nairobi*\n\n${sig()}`);
      await react(sock,m,'🌤️');
      try {
        const {data} = await axios.get(`https://wttr.in/${encodeURIComponent(text)}?format=j1`,{timeout:12000});
        const c = data.current_condition[0];
        const a = data.nearest_area[0];
        const city = a.areaName[0]?.value || text;
        const country = a.country[0]?.value || '';
        const desc = c.weatherDesc[0]?.value || '';
        const temp = c.temp_C; const feels = c.FeelsLikeC;
        const humid = c.humidity; const wind = c.windspeedKmph;
        const emoji = temp>30?'🌡️':temp>20?'🌤️':temp>10?'🌥️':'❄️';
        reply(`${emoji} *Weather — ${city}, ${country}*\n━━━━━━━━━━━━━━━━━━\n🌡️ Temp: *${temp}°C* (feels ${feels}°C)\n☁️ Condition: *${desc}*\n💧 Humidity: *${humid}%*\n💨 Wind: *${wind} km/h*\n\n${sig()}`);
        await react(sock,m,'✅');
      } catch{await react(sock,m,'❌');reply(`❌ Weather not found for *${text}*\n\n${sig()}`);}
    }
  },

  { command:'lyrics', category:'search',
    execute: async (sock,m,{text,reply}) => {
      if(!text) return reply(`❓ Usage: *.lyrics <song name>*\n\n${sig()}`);
      await react(sock,m,'🎶');
      try {
        const {data} = await axios.get(`https://api.lyrics.ovh/suggest/${encodeURIComponent(text)}`,{timeout:10000});
        const song = data.data?.[0];
        if(!song) throw new Error('No results');
        const {data:ld} = await axios.get(`https://api.lyrics.ovh/v1/${encodeURIComponent(song.artist.name)}/${encodeURIComponent(song.title)}`,{timeout:15000});
        const excerpt = (ld.lyrics||'').slice(0,1500);
        reply(`🎶 *${song.title}*\n👤 ${song.artist.name}\n━━━━━━━━━━━━━━━━\n${excerpt}${ld.lyrics?.length>1500?'\n\n_...lyrics truncated_':''}\n\n${sig()}`);
        await react(sock,m,'✅');
      } catch{await react(sock,m,'❌');reply(`❌ Lyrics not found for *${text}*\n\n${sig()}`);}
    }
  },

  { command:'imdb', category:'search',
    execute: async (sock,m,{text,reply}) => {
      if(!text) return reply(`❓ Usage: *.imdb <movie/show name>*\n\n${sig()}`);
      await react(sock,m,'🎬');
      try {
        const {data} = await axios.get(`https://www.omdbapi.com/?t=${encodeURIComponent(text)}&apikey=trilogy&plot=short`,{timeout:10000});
        if(data.Response==='False') throw new Error(data.Error||'Not found');
        reply(`🎬 *${data.Title}* (${data.Year})\n━━━━━━━━━━━━━━━━\n🎭 *Genre:* ${data.Genre}\n⭐ *Rating:* ${data.imdbRating}/10 (${data.imdbVotes} votes)\n⏱️ *Runtime:* ${data.Runtime}\n👥 *Director:* ${data.Director}\n🌟 *Cast:* ${data.Actors}\n🌍 *Country:* ${data.Country}\n\n📝 *Plot:*\n${data.Plot}\n\n${sig()}`);
        await react(sock,m,'✅');
      } catch(e){await react(sock,m,'❌');reply(`❌ Movie not found: ${e.message}\n\n${sig()}`);}
    }
  },

  { command:'shazam', category:'search',
    execute: async (sock,m,{reply}) => {
      const q = m.quoted;
      if(!q) return reply(`❗ *Reply to an audio message to identify the song!*\n\n${sig()}`);
      await react(sock,m,'🎵');
      reply(`🎵 *Shazam — Song Detection*\n\n_Audio fingerprinting requires a paid Shazam API key._\n_Try using the Shazam app directly on your device._\n\n📱 Download: shazam.com\n\n${sig()}`);
    }
  },

  { command:'yts', category:'search',
    execute: async (sock,m,{text,reply}) => {
      if(!text) return reply(`❓ Usage: *.yts <search term>*\n\n${sig()}`);
      await react(sock,m,'🔍');
      try {
        const ytsr = require('yt-search');
        const res  = await ytsr(text);
        const top5 = res.videos.slice(0,5);
        if(!top5.length) throw new Error('No results');
        const list = top5.map((v,i)=>`*${i+1}.* ${v.title}\n   ⏱️ ${v.timestamp} • 👁️ ${v.views?.toLocaleString()||'?'}\n   🔗 ${v.url}`).join('\n\n');
        reply(`🔍 *YouTube Search: ${text}*\n━━━━━━━━━━━━━━━━\n${list}\n\n${sig()}`);
        await react(sock,m,'✅');
      } catch(e){await react(sock,m,'❌');reply(`❌ YT search failed: ${e.message}\n\n${sig()}`);}
    }
  },

];

};

// ── module: plugins/settings_tools.js ──────────────────────────────────────
__bundleModules["plugins/settings_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — SETTINGS TOOLS  (~70 commands)
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const fs     = require('fs');
const path   = require('path');
const config = require('./settings');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});
const OW    = ctx => ctx.isCreator;
const owErr = '👑 Owner only!\n\n' + sig();
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ── Toggle engine ───────────────────────────────────────────────────────────
const toggle = async (feat, label, emoji, on_icon, off_icon, sock, m, ctx) => {
    if (!OW(ctx)) return ctx.reply(owErr);
    if (!config.features) config.features = {};
    const arg = (ctx.args[0] || '').toLowerCase();
    const on = arg === 'on' ? true : arg === 'off' ? false : !config.features[feat];
    config.features[feat] = on;
    await react(sock, m, on ? (on_icon || emoji) : '❌');
    return ctx.reply(
        `${on ? (on_icon || emoji) : '❌'} *${label}*\n\n` +
        (on
            ? `╔═══════════════════╗\n║  ✅  E N A B L E D  ║\n╚═══════════════════╝`
            : `╔════════════════════╗\n║  ❌  D I S A B L E D  ║\n╚════════════════════╝`) +
        `\n\n${sig()}`
    );
};

// ── Custom messages store ───────────────────────────────────────────────────
if (!config.customMsgs) config.customMsgs = {};
if (!config.countryList) config.countryList = [];
if (!config.ignoreList) config.ignoreList = [];

module.exports = [

// ──────────────────────────────────────────────────────────────────────────
//  FEATURE TOGGLES
// ──────────────────────────────────────────────────────────────────────────
// ──────────────────────────────────────────────────────────────────────────
//  BOT CUSTOMIZATION
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'setbotname', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.setbotname <name>*\n\n${sig()}`);
        config.settings.title = ctx.text;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Bot name → ${ctx.text}*\n\n${sig()}`);
    }
},
{
    command: 'setownername', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.setownername <name>*\n\n${sig()}`);
        config.settings.author = ctx.text;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Owner name → ${ctx.text}*\n\n${sig()}`);
    }
},
{
    command: 'setownernumber', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const num = ctx.args[0]?.replace(/\D/g,'');
        if (!num) return ctx.reply(`❗ Usage: *.setownernumber <number>*\n\n${sig()}`);
        config.owner = num;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Owner number updated*\n\n${sig()}`);
    }
},
{
    command: 'setprefix', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const p = ctx.args[0];
        if (!p || !'.!#$%^&*'.includes(p)) return ctx.reply(`❗ Valid prefixes: . ! # $ % ^ & *\n\n${sig()}`);
        config.prefix = p;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Prefix → ${p}*\n\n_Use ${p}menu to test_\n\n${sig()}`);
    }
},
{
    command: 'setcontextlink', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.setcontextlink <url>*\n\n${sig()}`);
        config.pairingSite = ctx.text;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Context link updated*\n${ctx.text}\n\n${sig()}`);
    }
},
{
    command: 'setwatermark', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.setwatermark <text>*\n\n${sig()}`);
        config.settings.footer = ctx.text;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Watermark → ${ctx.text}*\n\n${sig()}`);
    }
},
{
    command: 'setstickerpackname', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.setstickerpackname <name>*\n\n${sig()}`);
        config.sticker.packname = ctx.text;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Sticker pack name → ${ctx.text}*\n\n${sig()}`);
    }
},
{
    command: 'setstickerauthor', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.setstickerauthor <name>*\n\n${sig()}`);
        config.sticker.author = ctx.text;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Sticker author → ${ctx.text}*\n\n${sig()}`);
    }
},
{
    command: 'setmenu', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const n = parseInt(ctx.args[0]);
        if (![1,2,3,4].includes(n))
            return ctx.reply(`❗ Usage: *.setmenu 1/2/3/4*\n1=Numbered, 2=Classic, 3=Cursive, 4=Grid\n\n${sig()}`);
        config.menuStyle = n;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Menu style → ${n}*\n\n${sig()}`);
    }
},
{
    command: 'setmenuimage', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const q = m.quoted || m;
        const mime = (q.msg || q).mimetype || '';
        if (!mime.includes('image')) return ctx.reply('❗ Reply to an image to set as menu image.\n\n' + sig());
        try {
            const buf = await sock.downloadMediaMessage(q.msg || q);
            const logoPath = path.join(__dirname, 'Resources', 'logo.jpg');
            fs.writeFileSync(logoPath, buf);
            await react(sock, m, '✅');
            ctx.reply(`✅ *Menu image updated!*\n\n${sig()}`);
        } catch(e) { ctx.reply(`❌ ${e.message}`); }
    }
},
{
    command: 'setfont', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const fonts = {
            '1': 'Normal',
            '2': '𝐁𝐨𝐥𝐝',
            '3': '𝘐𝘵𝘢𝘭𝘪𝘤',
            '4': '𝓒𝓾𝓻𝓼𝓲𝓿𝓮',
            '5': '𝔽𝕒𝕟𝕔𝕪',
        };
        const n = ctx.args[0];
        if (!n || !fonts[n])
            return ctx.reply(`🔤 *Font Styles*\n\n${Object.entries(fonts).map(([k,v])=>`${k}. ${v}`).join('\n')}\n\nUsage: *.setfont 2*\n\n${sig()}`);
        config.fontStyle = parseInt(n);
        await react(sock, m, '✅');
        ctx.reply(`✅ *Font → ${fonts[n]}*\n\n${sig()}`);
    }
},
{
    command: 'settimezone', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.settimezone Africa/Nairobi*\n\n${sig()}`);
        config.timezone = ctx.text;
        process.env.TZ = ctx.text;
        await react(sock, m, '✅');
        const now = new Date().toLocaleString('en-US', { timeZone: ctx.text });
        ctx.reply(`✅ *Timezone → ${ctx.text}*\nCurrent time: ${now}\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  SUDO MANAGEMENT
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'addsudo', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const num = ctx.args[0]?.replace(/\D/g,'') || (m.quoted?.sender || '').split('@')[0];
        if (!num) return ctx.reply('❗ Usage: *.addsudo <number>* or reply to user\n\n' + sig());
        if (!config.sudo) config.sudo = [];
        if (config.sudo.includes(num)) return ctx.reply(`⚠️ ${num} is already sudo.\n\n${sig()}`);
        config.sudo.push(num);
        await react(sock, m, '✅');
        ctx.reply(`✅ *Added +${num} to sudo*\n\n${sig()}`);
    }
},
{
    command: 'delsudo', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const num = ctx.args[0]?.replace(/\D/g,'') || (m.quoted?.sender || '').split('@')[0];
        if (!num) return ctx.reply('❗ Usage: *.delsudo <number>*\n\n' + sig());
        config.sudo = (config.sudo || []).filter(n => n !== num);
        await react(sock, m, '✅');
        ctx.reply(`✅ *Removed +${num} from sudo*\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  BAD WORDS
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'addbadword', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.addbadword <word>*\n\n${sig()}`);
        if (!config.badwords) config.badwords = [];
        const words = ctx.text.split(',').map(w=>w.trim().toLowerCase()).filter(Boolean);
        words.forEach(w => { if (!config.badwords.includes(w)) config.badwords.push(w); });
        await react(sock, m, '✅');
        ctx.reply(`✅ *Added ${words.length} bad word(s)*\n\n${sig()}`);
    }
},
{
    command: 'deletebadword', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.deletebadword <word>*\n\n${sig()}`);
        config.badwords = (config.badwords||[]).filter(w => w !== ctx.text.toLowerCase());
        await react(sock, m, '✅');
        ctx.reply(`✅ *Removed from bad words*\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  IGNORE LIST
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'addignorelist', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const num = ctx.args[0]?.replace(/\D/g,'') || (m.quoted?.sender||'').split('@')[0];
        if (!num) return ctx.reply('❗ Reply to user or *.addignorelist <number>*\n\n' + sig());
        const jid = num + '@s.whatsapp.net';
        if (!config.ignoreList) config.ignoreList = [];
        if (!config.ignoreList.includes(jid)) config.ignoreList.push(jid);
        await react(sock, m, '✅');
        ctx.reply(`✅ *@${num} will be ignored*\n\n${sig()}`);
    }
},
{
    command: 'delignorelist', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const num = ctx.args[0]?.replace(/\D/g,'') || (m.quoted?.sender||'').split('@')[0];
        const jid = num + '@s.whatsapp.net';
        config.ignoreList = (config.ignoreList||[]).filter(j => j !== jid);
        await react(sock, m, '✅');
        ctx.reply(`✅ *@${num} removed from ignore list*\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  COUNTRY CODE WHITELIST
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'addcountrycode', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const code = ctx.args[0]?.replace(/\D/g,'');
        if (!code) return ctx.reply(`❗ Usage: *.addcountrycode 254* (Kenya)\n\n${sig()}`);
        if (!config.countryList) config.countryList = [];
        if (!config.countryList.includes(code)) config.countryList.push(code);
        await react(sock, m, '✅');
        ctx.reply(`✅ *Country code +${code} allowed*\n\n${sig()}`);
    }
},
{
    command: 'delcountrycode', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const code = ctx.args[0]?.replace(/\D/g,'');
        config.countryList = (config.countryList||[]).filter(c => c !== code);
        await react(sock, m, '✅');
        ctx.reply(`✅ *Country code +${code} removed*\n\n${sig()}`);
    }
},
{
    command: 'listcountrycode', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const list = config.countryList || [];
        ctx.reply(list.length
            ? `🌍 *Allowed Country Codes*\n\n${list.map(c=>`+${c}`).join(', ')}\n\n${sig()}`
            : `📋 *All countries allowed* (no filter set)\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  ANTI-CALL
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'setanticallmsg', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.setanticallmsg <message>*\n\n${sig()}`);
        config.customMsgs.anticallmsg = ctx.text;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Anti-call message set*\n\n_"${ctx.text}"_\n\n${sig()}`);
    }
},
{
    command: 'delanticallmsg', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        delete config.customMsgs.anticallmsg;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Anti-call message reset to default*\n\n${sig()}`);
    }
},
{
    command: 'showanticallmsg', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const msg = config.customMsgs?.anticallmsg || '📵 Calls are disabled. Please send a message instead.';
        ctx.reply(`📵 *Anti-Call Message*\n\n_"${msg}"_\n\n${sig()}`);
    }
},
{
    command: 'testanticallmsg', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const msg = config.customMsgs?.anticallmsg || '📵 Calls are disabled. Please send a message instead.';
        ctx.reply(`📵 *[TEST Anti-Call Message]*\n\n${msg}\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  WELCOME / GOODBYE
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'setwelcome', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.setwelcome <message>*\nVariables: {user} {group} {count}\n\n${sig()}`);
        config.customMsgs.welcome = ctx.text;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Welcome message set*\n\n${sig()}`);
    }
},
{
    command: 'setgoodbye', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.text) return ctx.reply(`❗ Usage: *.setgoodbye <message>*\n\n${sig()}`);
        config.customMsgs.goodbye = ctx.text;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Goodbye message set*\n\n${sig()}`);
    }
},
{
    command: 'delwelcome', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        delete config.customMsgs.welcome;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Welcome message reset to default*\n\n${sig()}`);
    }
},
{
    command: 'delgoodbye', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        delete config.customMsgs.goodbye;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Goodbye message reset to default*\n\n${sig()}`);
    }
},
{
    command: 'showwelcome', category: 'settings',
    execute: async (sock, m, ctx) => {
        const msg = config.customMsgs?.welcome || '👋 Welcome {user} to *{group}*!\n\n👥 Members: {count}';
        ctx.reply(`👋 *Welcome Message*\n\n${msg}\n\n${sig()}`);
    }
},
{
    command: 'showgoodbye', category: 'settings',
    execute: async (sock, m, ctx) => {
        const msg = config.customMsgs?.goodbye || '👋 Goodbye {user}! See you again.';
        ctx.reply(`👋 *Goodbye Message*\n\n${msg}\n\n${sig()}`);
    }
},
{
    command: 'testwelcome', category: 'settings',
    execute: async (sock, m, ctx) => {
        const template = config.customMsgs?.welcome || '👋 Welcome {user} to *{group}*!\n\n👥 Members: {count}';
        const msg = template
            .replace('{user}', ctx.pushname)
            .replace('{group}', m.isGroup ? (ctx.groupName || 'this group') : 'Private Chat')
            .replace('{count}', ctx.participants?.length || 1);
        ctx.reply(`🧪 *[TEST Welcome]*\n\n${msg}\n\n${sig()}`);
    }
},
{
    command: 'testgoodbye', category: 'settings',
    execute: async (sock, m, ctx) => {
        const template = config.customMsgs?.goodbye || '👋 Goodbye {user}!';
        const msg = template.replace('{user}', ctx.pushname);
        ctx.reply(`🧪 *[TEST Goodbye]*\n\n${msg}\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  MODE
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'mode', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const val = (ctx.args[0] || '').toLowerCase();
        if (!['public','private'].includes(val))
            return ctx.reply(`❗ Usage: *.mode public/private*\nCurrent: *${sock.public ? 'Public' : 'Private'}*\n\n${sig()}`);
        sock.public = val === 'public';
        await react(sock, m, val === 'public' ? '🌍' : '🔒');
        ctx.reply(`${val === 'public' ? '🌍' : '🔒'} *Mode → ${val.toUpperCase()}*\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  WARN SETTINGS
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'setwarn', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const n = parseInt(ctx.args[0]);
        if (!n || n < 1 || n > 20) return ctx.reply(`❗ Usage: *.setwarn <number>* (1-20)\n\n${sig()}`);
        config.warnLimit = n;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Warn limit → ${n}*\n\n${sig()}`);
    }
},
{
    command: 'resetwarn', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        config.warnLimit = 3;
        await react(sock, m, '✅');
        ctx.reply(`✅ *Warn limit reset to 3*\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  GETSETTINGS / RESETSETTING
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'getsettings', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        const f = config.features || {};
        const on = Object.entries(f).filter(([,v])=>v).map(([k])=>`✅ ${k}`);
        const off = Object.entries(f).filter(([,v])=>!v).map(([k])=>`❌ ${k}`);
        ctx.reply(
            `⚙️ *Bot Settings*\n\n` +
            `🤖 Name: ${config.settings?.title || 'LIAM EYES'}\n` +
            `🌍 Mode: ${sock.public ? 'Public' : 'Private'}\n` +
            `🔰 Prefix: ${ctx.prefix}\n` +
            `🎨 Menu: Style ${config.menuStyle || 1}\n` +
            `⚠️ Warn limit: ${config.warnLimit || 3}\n\n` +
            `*Active Features:*\n${on.join('\n') || '_(none)_'}\n\n` +
            `*Inactive Features:*\n${off.join('\n') || '_(none)_'}\n\n${sig()}`
        );
    }
},
{
    command: 'resetsetting', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!config.features) return ctx.reply('❗ No settings to reset.\n\n' + sig());
        Object.keys(config.features).forEach(k => config.features[k] = false);
        config.menuStyle = 1;
        delete config.customMsgs;
        config.customMsgs = {};
        await react(sock, m, '✅');
        ctx.reply(`✅ *All settings reset to default*\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  STATUS EMOJI
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'setstatusemoji', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!ctx.args.length) {
            const current = (config.statusReactEmojis||[]).join('  ');
            return ctx.reply(`😍 *Status React Emojis*\n\nCurrent: ${current}\n\nSet new: *.setstatusemoji ❤️ 🔥 😍*\n\n${sig()}`);
        }
        config.statusReactEmojis = ctx.args;
        await react(sock, m, ctx.args[0]);
        ctx.reply(`✅ *Status emojis updated*\n\n${ctx.args.join('  ')}\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  CLEARCHAT
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'clearchat', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (global._chatHistory) global._chatHistory.delete(m.chat);
        await react(sock, m, '🗑️');
        ctx.reply(`🗑️ *Chat history cleared!*\n\nAI starts fresh here.\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  LISTWARN
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'listwarn', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        if (!global._warnStore?.size)
            return ctx.reply(`📋 *No active warnings*\n\n${sig()}`);
        const lines = [...global._warnStore.entries()].map(([j,c])=>`👤 @${j.split('@')[0]} — ⚠️ ${c} warn(s)`);
        ctx.reply(`⚠️ *Warn List*\n\n${lines.join('\n')}\n\n${sig()}`);
    }
},

// ──────────────────────────────────────────────────────────────────────────
//  SESSION ID
// ──────────────────────────────────────────────────────────────────────────
{
    command: 'session', category: 'settings', owner: true,
    execute: async (sock, m, ctx) => {
        if (!OW(ctx)) return ctx.reply(owErr);
        // .session or .session <number> → delegate to sessionid
        const num = ctx.args[0]?.replace(/\D/g,'');
        const sessionDir = path.join(__dirname, 'sessions');
        const backupDir  = path.join(sessionDir, 'backup');
        const creds      = path.join(sessionDir, 'creds.json');

        if (!num) {
            if (!fs.existsSync(creds)) return ctx.reply(`❌ No active session found.\n\n${sig()}`);
            const raw = fs.readFileSync(creds);
            const sid = 'LIAM~' + Buffer.from(raw).toString('base64url');
            const sidMsg = await sock.sendMessage(m.chat, { text: sid }, { quoted: m });
            await sleep(500);
            return sock.sendMessage(m.chat, {
                text: `👆 *Your Bot Session ID*\n\nLong-press → Copy the LIAM~ message above\n⚠️ _Never share this!_\n\n${sig()}`
            }, { quoted: sidMsg });
        }

        if (!fs.existsSync(backupDir))
            return ctx.reply(`❌ No backup directory found.\n\n${sig()}`);

        const files = fs.readdirSync(backupDir).filter(f => f.includes(num) && f.endsWith('.json'));
        if (!files.length)
            return ctx.reply(`❌ No session backup for +${num}\n\n_Tip: pair first with .pair to auto-backup_\n\n${sig()}`);

        const latest = files.sort().pop();
        const data   = JSON.parse(fs.readFileSync(path.join(backupDir, latest)));
        const age    = Math.round((Date.now() - data.ts) / 60000);

        const sidMsg = await sock.sendMessage(m.chat, { text: data.sid }, { quoted: m });
        await sleep(500);
        sock.sendMessage(m.chat, {
            text: `📋 *Session for +${num}*\n\n⏱️ Saved ${age} min ago\n👆 Long-press to copy LIAM~ message above\n\n${sig()}`
        }, { quoted: sidMsg });
    }
},

];

};

// ── module: plugins/song.js ────────────────────────────────────────────────
__bundleModules["plugins/song"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
'use strict';
const { dlAudio } = __bundleRequire('library/dl');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';

module.exports = [
{
    command:'song', category:'audio', description:'Download song (alias for play)',
    execute: async (sock, m, ctx) => {
        const pl = [].concat(__bundleRequire('plugins/play')).find(p => p.command === 'play');
        return pl?.execute(sock, m, ctx);
    }
},
{
    command:'ytmp3', category:'audio', description:'Download audio from YouTube URL',
    execute: async (sock, m, { text, prefix, reply }) => {
        if (!text) return reply(`🎵 *Usage:* ${prefix}ytmp3 <YouTube URL>\n\n${sig()}`);
        await sock.sendMessage(m.chat, { react:{ text:'⬇️', key:m.key } });
        try {
            const result = await dlAudio(text);
            await sock.sendMessage(m.chat, {
                audio:{ url:result.url }, mimetype:'audio/mpeg',
                fileName:`${(result.title||'audio').slice(0,60)}.mp3`,
            }, { quoted:m });
            await sock.sendMessage(m.chat, { react:{ text:'✅', key:m.key } });
        } catch(e) {
            await sock.sendMessage(m.chat, { react:{ text:'❌', key:m.key } });
            reply(`💥 ytmp3 failed: _${e.message.split('\n')[0]}_\n\n${sig()}`);
        }
    }
},
];

};

// ── module: plugins/sports_tools.js ────────────────────────────────────────
__bundleModules["plugins/sports_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — SPORTS TOOLS  (39 commands)
//  Football leagues: EPL, La Liga, Bundesliga, Serie A, Ligue 1, EFL, EL, CL, WC
//  Wrestling: WWE events, news, schedule
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const config = require('./settings');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

// ── League configs ─────────────────────────────────────────────────────────
const LEAGUES = {
    epl:        { id: 39,  name: '🏴󠁧󠁢󠁥󠁮󠁧󠁿 English Premier League', season: 2024 },
    laliga:     { id: 140, name: '🇪🇸 La Liga',                    season: 2024 },
    bundesliga: { id: 78,  name: '🇩🇪 Bundesliga',                  season: 2024 },
    seriea:     { id: 135, name: '🇮🇹 Serie A',                     season: 2024 },
    ligue1:     { id: 61,  name: '🇫🇷 Ligue 1',                    season: 2024 },
    efl:        { id: 40,  name: '🏴󠁧󠁢󠁥󠁮󠁧󠁿 EFL Championship',           season: 2024 },
    el:         { id: 3,   name: '🇪🇺 UEFA Europa League',           season: 2024 },
    cl:         { id: 2,   name: '🇪🇺 UEFA Champions League',        season: 2024 },
    wc:         { id: 1,   name: '🌍 FIFA World Cup',               season: 2026 },
};

// ── API-Football free tier via RapidAPI (anonymous fallback = pollinations) ──
const fetchFootball = async (endpoint, params) => {
    try {
        const { data } = await axios.get(`https://v3.football.api-sports.io/${endpoint}`, {
            params, timeout: 10000,
            headers: {
                'x-rapidapi-key': process.env.FOOTBALL_API_KEY || 'anonymous',
                'x-rapidapi-host': 'v3.football.api-sports.io',
            }
        });
        if (data?.errors && Object.keys(data.errors).length) throw new Error(JSON.stringify(data.errors));
        return data?.response || [];
    } catch (e) {
        // Fallback: ask AI for info
        return null;
    }
};

// ── AI fallback for football data ─────────────────────────────────────────
const aiFallback = async (query) => {
    try {
        const { data } = await axios.get(
            `https://text.pollinations.ai/${encodeURIComponent(query + '. Give concise, current data with emojis.')}`,
            { timeout: 15000, headers: { 'User-Agent': 'LIAM-EYES/2.0' } }
        );
        return (data || '').toString().trim();
    } catch(e) { return `❌ Could not fetch data. Try again later.\n\n${sig()}`; }
};

// ── Format match row ───────────────────────────────────────────────────────
const fmtMatch = m => {
    const h = m.teams?.home?.name || '?';
    const a = m.teams?.away?.name || '?';
    const gs = m.goals?.home, ga = m.goals?.away;
    const status = m.fixture?.status?.short;
    const score  = (gs !== null && ga !== null) ? `${gs}-${ga}` : 'vs';
    const dt = m.fixture?.date ? new Date(m.fixture.date).toLocaleDateString('en-GB',{day:'2-digit',month:'short'}) : '';
    const live = ['1H','HT','2H','ET','BT','P','SUSP','INT','LIVE'].includes(status) ? ' 🔴' : '';
    return `${dt} ${h} *${score}* ${a}${live}`;
};

// ── Format standing row ───────────────────────────────────────────────────
const fmtStanding = (s, i) =>
    `${(i+1).toString().padStart(2)}. ${s.team?.name||'?'} │ GP:${s.all?.played||0} W:${s.all?.win||0} D:${s.all?.draw||0} L:${s.all?.lose||0} │ ${s.points||0}pts`;

// ── Build league command set ───────────────────────────────────────────────
const buildLeagueCommands = (key, league) => {
    const { id, name, season } = league;

    return [
        // MATCHES — recent + upcoming
        {
            command: `${key}matches`, category: 'sports',
            execute: async (sock, m, { reply }) => {
                await react(sock, m, '⚽');
                const data = await fetchFootball('fixtures', { league: id, season, last: 5 });
                if (!data || !data.length) {
                    const text = await aiFallback(`Latest ${name} match results ${season}`);
                    return reply(`⚽ *${name} — Recent Results*\n\n${text}\n\n${sig()}`);
                }
                const lines = data.map(fmtMatch).join('\n');
                reply(`⚽ *${name}*\n*Recent Matches*\n\n${lines}\n\n${sig()}`);
                await react(sock, m, '✅');
            }
        },
        // STANDINGS
        {
            command: `${key}standings`, category: 'sports',
            execute: async (sock, m, { reply }) => {
                await react(sock, m, '📊');
                const data = await fetchFootball('standings', { league: id, season });
                if (!data || !data.length) {
                    const text = await aiFallback(`Current ${name} standings table ${season}`);
                    return reply(`📊 *${name} — Standings*\n\n${text}\n\n${sig()}`);
                }
                const rows = (data[0]?.league?.standings?.[0] || []).slice(0,10);
                const lines = rows.map(fmtStanding).join('\n');
                reply(`📊 *${name}*\n*Top 10 Standings*\n\n\`\`\`\n${lines}\n\`\`\`\n\n${sig()}`);
                await react(sock, m, '✅');
            }
        },
        // TOP SCORERS
        {
            command: `${key}scorers`, category: 'sports',
            execute: async (sock, m, { reply }) => {
                await react(sock, m, '🥅');
                const data = await fetchFootball('players/topscorers', { league: id, season });
                if (!data || !data.length) {
                    const text = await aiFallback(`Top scorers ${name} ${season}`);
                    return reply(`🥅 *${name} — Top Scorers*\n\n${text}\n\n${sig()}`);
                }
                const lines = data.slice(0,10).map((p,i) => {
                    const pl = p.player, st = p.statistics?.[0];
                    return `${i+1}. ${pl?.name||'?'} (${st?.team?.name||'?'}) — ⚽ ${st?.goals?.total||0}`;
                }).join('\n');
                reply(`🥅 *${name} — Top Scorers*\n\n${lines}\n\n${sig()}`);
                await react(sock, m, '✅');
            }
        },
        // UPCOMING FIXTURES
        {
            command: `${key}upcoming`, category: 'sports',
            execute: async (sock, m, { reply }) => {
                await react(sock, m, '📅');
                const data = await fetchFootball('fixtures', { league: id, season, next: 5 });
                if (!data || !data.length) {
                    const text = await aiFallback(`Upcoming ${name} fixtures next week ${season}`);
                    return reply(`📅 *${name} — Upcoming*\n\n${text}\n\n${sig()}`);
                }
                const lines = data.map(fmtMatch).join('\n');
                reply(`📅 *${name}*\n*Upcoming Fixtures*\n\n${lines}\n\n${sig()}`);
                await react(sock, m, '✅');
            }
        },
    ];
};

// ── Generate all league commands ───────────────────────────────────────────
const leagueCommands = Object.entries(LEAGUES).flatMap(([key, league]) => buildLeagueCommands(key, league));

// ── Wrestling / WWE commands ───────────────────────────────────────────────
const wrestlingCommands = [
    {
        command: 'wrestlingevents', category: 'sports',
        execute: async (sock, m, { reply }) => {
            await react(sock, m, '🤼');
            const text = await aiFallback('Upcoming WWE and AEW wrestling events 2025 with dates and venues');
            reply(`🤼 *Upcoming Wrestling Events*\n\n${text}\n\n${sig()}`);
        }
    },
    {
        command: 'wwenews', category: 'sports',
        execute: async (sock, m, { reply }) => {
            await react(sock, m, '📰');
            const text = await aiFallback('Latest WWE wrestling news headlines today');
            reply(`📰 *WWE Latest News*\n\n${text}\n\n${sig()}`);
        }
    },
    {
        command: 'wweschedule', category: 'sports',
        execute: async (sock, m, { reply }) => {
            await react(sock, m, '📅');
            const text = await aiFallback('WWE RAW SmackDown NXT schedule this week with match card details');
            reply(`📅 *WWE Weekly Schedule*\n\n${text}\n\n${sig()}`);
        }
    },
    // Bonus sports commands to hit 325+
    {
        command: 'livescores', category: 'sports',
        execute: async (sock, m, { reply }) => {
            await react(sock, m, '🔴');
            const text = await aiFallback('Football live scores happening right now across all major leagues');
            reply(`🔴 *Live Football Scores*\n\n${text}\n\n${sig()}`);
        }
    },
    {
        command: 'transfernews', category: 'sports',
        execute: async (sock, m, { reply }) => {
            await react(sock, m, '📋');
            const text = await aiFallback('Latest football transfer news and rumours today');
            reply(`📋 *Transfer News*\n\n${text}\n\n${sig()}`);
        }
    },
    {
        command: 'nba', category: 'sports',
        execute: async (sock, m, { args, reply }) => {
            await react(sock, m, '🏀');
            const q = args.join(' ') || 'NBA latest results standings today';
            const text = await aiFallback(q);
            reply(`🏀 *NBA*\n\n${text}\n\n${sig()}`);
        }
    },
    {
        command: 'ufc', category: 'sports',
        execute: async (sock, m, { reply }) => {
            await react(sock, m, '🥊');
            const text = await aiFallback('Latest UFC fight results and upcoming UFC events schedule');
            reply(`🥊 *UFC News & Schedule*\n\n${text}\n\n${sig()}`);
        }
    },
    {
        command: 'formula1', category: 'sports',
        execute: async (sock, m, { reply }) => {
            await react(sock, m, '🏎️');
            const text = await aiFallback('Formula 1 2024 season latest results standings and upcoming races');
            reply(`🏎️ *Formula 1 2024*\n\n${text}\n\n${sig()}`);
        }
    },
    {
        command: 'cricket', category: 'sports',
        execute: async (sock, m, { args, reply }) => {
            await react(sock, m, '🏏');
            const q = args.join(' ') || 'latest international cricket match scores and results today';
            const text = await aiFallback(q);
            reply(`🏏 *Cricket*\n\n${text}\n\n${sig()}`);
        }
    },
];

module.exports = [...leagueCommands, ...wrestlingCommands];

};

// ── module: plugins/status_tools.js ────────────────────────────────────────
__bundleModules["plugins/status_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// Status Tools — savestatus, autoviewstatus, autoreactstatus, autosavestatus, antidelete, antiviewonce, vv, vv2
const config = require('./settings');
const path = require('path');
const fs   = require('fs');

const toggle = async (feat, label, emoji, sock, m, reply) => {
    config.features[feat] = !config.features[feat];
    const on = config.features[feat];
    try { config.saveFeatures && config.saveFeatures(); } catch (_) {}
    await sock.sendMessage(m.chat, { react: { text: on ? '✅' : '❌', key: m.key } }).catch(() => {});
    reply(on ? `${emoji} *${label}*\n\n🟢 *ACTIVE* — now running ✅` : `${emoji} *${label}*\n\n🔴 *Turned OFF*`);
};

const extractMedia = async (sock, m, reply) => {
    // Sends the quoted (view-once) media to the BOT OWNER'S number — not into the chat.
    const raw = m.msg?.contextInfo?.quotedMessage;
    if (!raw && !m.quoted) return reply('❌ Reply to a view-once or media message!');
    try {
        await sock.sendMessage(m.chat, { react: { text: '👁️', key: m.key } }).catch(() => {});
        const ctx = m.msg?.contextInfo || {};
        if (raw && global._sendMediaToOwner) {
            await global._sendMediaToOwner(raw, null, 'VIEW-ONCE SAVED', ctx.participant || m.chat, ctx.participantAlt, m.chat);
        } else {
            const buf = await sock.downloadMediaMessage(m.quoted);
            const owner = (String(config.owner || '').replace(/[^0-9]/g, '') ? String(config.owner).replace(/[^0-9]/g, '') + '@s.whatsapp.net' : (global._linkedJid || m.chat));
            const mime = (m.quoted.msg || m.quoted).mimetype || '';
            if (mime.includes('video')) await sock.sendMessage(owner, { video: buf, caption: '👁️ *View-Once Media*\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒' });
            else if (mime.includes('audio')) await sock.sendMessage(owner, { audio: buf, mimetype: 'audio/mp4' });
            else await sock.sendMessage(owner, { image: buf, caption: '👁️ *View-Once Media*\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒' });
        }
        await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
    } catch (e) { await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {}); reply('❌ Failed: ' + e.message); }
};

module.exports = [
    ...['save', 'savestatus', 'statussave'].map(command => ({
        command, description: 'Save a WhatsApp status — reply to it with .save', category: 'tools',
        execute: async (sock, m, { reply }) => {
            const q = m.quoted;
            if (!q) return reply('❌ Reply to a status with *.save* to save it!\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒');
            try {
                await sock.sendMessage(m.chat, { react: { text: '💾', key: m.key } }).catch(() => {});
                const mime = (q.msg || q).mimetype || '';
                const txt  = q.text || q.body || '';
                // text-only status
                if (!mime && txt) {
                    await sock.sendMessage(m.chat, { text: `✅ *Status saved!*\n\n${txt}\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒` }, { quoted: m });
                    return sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
                }
                // prefer the bot's saved copy of the status (fresh media keys); fall back to the quoted copy
                const id = q.id || q.key?.id;
                let src = null;
                if (id && global._msgs) for (const [k, v] of global._msgs) if (k.includes(id)) { src = v; break; }
                let buf;
                try { buf = await sock.downloadMediaMessage(src || q); }
                catch (e) { if (!src) throw e; buf = await sock.downloadMediaMessage(q); }
                if (mime.includes('video'))
                    await sock.sendMessage(m.chat, { video: buf, mimetype: 'video/mp4', caption: '✅ *Status saved!*\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒' }, { quoted: m });
                else if (mime.includes('audio'))
                    await sock.sendMessage(m.chat, { audio: buf, mimetype: 'audio/mp4' }, { quoted: m });
                else
                    await sock.sendMessage(m.chat, { image: buf, caption: '✅ *Status saved!*\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒' }, { quoted: m });
                await sock.sendMessage(m.chat, { react: { text: '✅', key: m.key } }).catch(() => {});
            } catch (e) {
                await sock.sendMessage(m.chat, { react: { text: '❌', key: m.key } }).catch(() => {});
                reply('❌ Could not save that status: ' + String(e.message || e).slice(0, 120) + '\n\n_Reply to the status itself (not a forwarded copy)._');
            }
        }
    })),
{ command: 'autosavestatus',  description: 'Auto save status updates',  category: 'tools',  execute: async (s,m,{reply,isCreator}) => { if(!isCreator) return reply(config.message.owner); toggle('autosavestatus','💾 Auto Save Status','💾',s,m,reply); } },
{ command: 'vv',  description: 'Extract view-once media', category: 'tools', execute: async (s,m,{reply}) => extractMedia(s,m,reply) },
    { command: 'vv2', description: 'Extract view-once (alt)', category: 'tools', execute: async (s,m,{reply}) => extractMedia(s,m,reply) }
];

};

// ── module: plugins/support_tools.js ───────────────────────────────────────
__bundleModules["plugins/support_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// LIAM EYES — SUPPORT TOOLS (2 commands): feedback, helpers
'use strict';
const axios  = require('axios');
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';

module.exports = [
  { command:'feedback', category:'support',
    execute: async (sock,m,{text,reply,pushname,sender}) => {
      if(!text) return reply(`❓ Usage: *.feedback <your message>*\n\n${sig()}`);
      await sock.sendMessage(m.chat,{react:{text:'📩',key:m.key}}).catch(()=>{});
      // Forward feedback to owner
      try {
        const ownerJid = config.owner+'@s.whatsapp.net';
        await sock.sendMessage(ownerJid,{
          text:`📩 *New Feedback from ${pushname}* (+${sender.split('@')[0]})\n\n${text}\n\n${sig()}`
        });
      } catch{}
      reply(`📩 *Feedback Sent!*\n\nThank you ${pushname}! Your message has been forwarded to the bot owner.\n\n_We read every message!_ 💙\n\n${sig()}`);
    }
  },

  { command:'helpers', category:'support',
    execute: async (sock,m,{reply}) => {
      reply(`🆘 *LIAM EYES — Help Center*\n━━━━━━━━━━━━━━━━━━━━\n\n📚 *Getting Started:*\n• Type *.menu* to see all commands\n• Reply with a number to open that category\n• Use prefix \`${config.settings?.title||'.'}\` before commands\n\n🛠️ *Common Commands:*\n• *.ping* — Check if bot is online\n• *.botstatus* — Bot system info\n• *.chatbot on* — Enable AI assistant\n• *.pair* — Get session ID\n\n🐛 *Issues?*\n• *.feedback <message>* — Report bugs\n• GitHub: ${config.github}\n• Channel: ${config.autoJoinChannel}\n\n👑 *Owner Only:*\n• *.restart* — Restart bot\n• *.reload* — Reload plugins\n• *.mode public/private* — Change mode\n\n${sig()}`);
    }
  },
];

};

// ── module: plugins/tools_extended.js ──────────────────────────────────────
__bundleModules["plugins/tools_extended"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — EXTENDED TOOLS  (~35 commands)
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const fs     = require('fs');
const path   = require('path');
const os     = require('os');
const crypto = require('crypto');
const { exec } = require('child_process');
const config = require('./settings');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});
const getTmp= ext => path.join(os.tmpdir(), `liam_${Date.now()}${ext}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fixJid= j => (j||'').replace(/:\d+@/g,'@');

// ── Unicode font sets ──────────────────────────────────────────────────────
const FONTS = {
    bold:     { A:'𝐀',B:'𝐁',C:'𝐂',D:'𝐃',E:'𝐄',F:'𝐅',G:'𝐆',H:'𝐇',I:'𝐈',J:'𝐉',K:'𝐊',L:'𝐋',M:'𝐌',N:'𝐍',O:'𝐎',P:'𝐏',Q:'𝐐',R:'𝐑',S:'𝐒',T:'𝐓',U:'𝐔',V:'𝐕',W:'𝐖',X:'𝐗',Y:'𝐘',Z:'𝐙',a:'𝐚',b:'𝐛',c:'𝐜',d:'𝐝',e:'𝐞',f:'𝐟',g:'𝐠',h:'𝐡',i:'𝐢',j:'𝐣',k:'𝐤',l:'𝐥',m:'𝐦',n:'𝐧',o:'𝐨',p:'𝐩',q:'𝐪',r:'𝐫',s:'𝐬',t:'𝐭',u:'𝐮',v:'𝐯',w:'𝐰',x:'𝐱',y:'𝐲',z:'𝐳' },
    italic:   { A:'𝘈',B:'𝘉',C:'𝘊',D:'𝘋',E:'𝘌',F:'𝘍',G:'𝘎',H:'𝘏',I:'𝘐',J:'𝘑',K:'𝘒',L:'𝘓',M:'𝘔',N:'𝘕',O:'𝘖',P:'𝘗',Q:'𝘘',R:'𝘙',S:'𝘚',T:'𝘛',U:'𝘜',V:'𝘝',W:'𝘞',X:'𝘟',Y:'𝘠',Z:'𝘡',a:'𝘢',b:'𝘣',c:'𝘤',d:'𝘥',e:'𝘦',f:'𝘧',g:'𝘨',h:'𝘩',i:'𝘪',j:'𝘫',k:'𝘬',l:'𝘭',m:'𝘮',n:'𝘯',o:'𝘰',p:'𝘱',q:'𝘲',r:'𝘳',s:'𝘴',t:'𝘵',u:'𝘶',v:'𝘷',w:'𝘸',x:'𝘹',y:'𝘺',z:'𝘻' },
    script:   { A:'𝓐',B:'𝓑',C:'𝓒',D:'𝓓',E:'𝓔',F:'𝓕',G:'𝓖',H:'𝓗',I:'𝓘',J:'𝓙',K:'𝓚',L:'𝓛',M:'𝓜',N:'𝓝',O:'𝓞',P:'𝓟',Q:'𝓠',R:'𝓡',S:'𝓢',T:'𝓣',U:'𝓤',V:'𝓥',W:'𝓦',X:'𝓧',Y:'𝓨',Z:'𝓩',a:'𝓪',b:'𝓫',c:'𝓬',d:'𝓭',e:'𝓮',f:'𝓯',g:'𝓰',h:'𝓱',i:'𝓲',j:'𝓳',k:'𝓴',l:'𝓵',m:'𝓶',n:'𝓷',o:'𝓸',p:'𝓹',q:'𝓺',r:'𝓻',s:'𝓼',t:'𝓽',u:'𝓾',v:'𝓿',w:'𝔀',x:'𝔁',y:'𝔂',z:'𝔃' },
    double:   { A:'𝔸',B:'𝔹',C:'ℂ',D:'𝔻',E:'𝔼',F:'𝔽',G:'𝔾',H:'ℍ',I:'𝕀',J:'𝕁',K:'𝕂',L:'𝕃',M:'𝕄',N:'ℕ',O:'𝕆',P:'ℙ',Q:'ℚ',R:'ℝ',S:'𝕊',T:'𝕋',U:'𝕌',V:'𝕍',W:'𝕎',X:'𝕏',Y:'𝕐',Z:'ℤ',a:'𝕒',b:'𝕓',c:'𝕔',d:'𝕕',e:'𝕖',f:'𝕗',g:'𝕘',h:'𝕙',i:'𝕚',j:'𝕛',k:'𝕜',l:'𝕝',m:'𝕞',n:'𝕟',o:'𝕠',p:'𝕡',q:'𝕢',r:'𝕣',s:'𝕤',t:'𝕥',u:'𝕦',v:'𝕧',w:'𝕨',x:'𝕩',y:'𝕪',z:'𝕫' },
    gothic:   { A:'𝔄',B:'𝔅',C:'ℭ',D:'𝔇',E:'𝔈',F:'𝔉',G:'𝔊',H:'ℌ',I:'ℑ',J:'𝔍',K:'𝔎',L:'𝔏',M:'𝔐',N:'𝔑',O:'𝔒',P:'𝔓',Q:'𝔔',R:'ℜ',S:'𝔖',T:'𝔗',U:'𝔘',V:'𝔙',W:'𝔚',X:'𝔛',Y:'𝔜',Z:'ℨ',a:'𝔞',b:'𝔟',c:'𝔠',d:'𝔡',e:'𝔢',f:'𝔣',g:'𝔤',h:'𝔥',i:'𝔦',j:'𝔧',k:'𝔨',l:'𝔩',m:'𝔪',n:'𝔫',o:'𝔬',p:'𝔭',q:'𝔮',r:'𝔯',s:'𝔰',t:'𝔱',u:'𝔲',v:'𝔳',w:'𝔴',x:'𝔵',y:'𝔶',z:'𝔷' },
    flip:     { a:'ɐ',b:'q',c:'ɔ',d:'p',e:'ǝ',f:'ɟ',g:'ƃ',h:'ɥ',i:'ᴉ',j:'ɾ',k:'ʞ',l:'l',m:'ɯ',n:'u',o:'o',p:'d',q:'b',r:'ɹ',s:'s',t:'ʇ',u:'n',v:'ʌ',w:'ʍ',x:'x',y:'ʎ',z:'z',A:'∀',B:'q',C:'Ɔ',D:'p',E:'Ǝ',F:'Ⅎ',G:'פ',H:'H',I:'I',J:'ɾ',K:'ʞ',L:'˥',M:'W',N:'N',O:'O',P:'Ԁ',Q:'Q',R:'ɹ',S:'S',T:'┴',U:'∩',V:'Λ',W:'M',X:'X',Y:'⅄',Z:'Z','1':'Ɩ','2':'ᄅ','3':'Ɛ','4':'ㄣ','5':'ϛ','6':'9','7':'ㄥ','8':'8','9':'6','0':'0','!':'¡','?':'¿','.':'˙',',': "'", "'": ',', '(': ')', ')': '(' },
};

const convert = (text, map) => text.split('').map(c => map[c] || c).join('');

// 🎴 Sticker park storage (de-duplicates by content)
global._parkSave = (buf) => {
    const fs = require('fs'), path = require('path'), crypto = require('crypto');
    if (!buf || !buf.length) return false;
    const dir = path.join(__dirname, 'Resources', 'stickerpark');
    fs.mkdirSync(dir, { recursive: true });
    const h = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12);
    if (fs.readdirSync(dir).some(f => f.includes(`_${h}.`))) return false;
    fs.writeFileSync(path.join(dir, `${Date.now()}_${h}.webp`), buf);
    return true;
};

module.exports = [

// ─────────────────────────────────────────────────────────────────────────────
//  .sticker — image/video to sticker
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'sticker', category: 'tools',
    execute: async (sock, m, { reply }) => {
        const q = m.quoted || m;
        const mime = (q.msg || q).mimetype || '';
        if (!mime) return reply(`❗ Reply to an image or video to make a sticker.\n\n${sig()}`);
        await react(sock, m, '🎨');
        try {
            const buf = await sock.downloadMediaMessage(q.msg || q);
            if (mime.includes('video')) {
                await sock.sendVideoAsSticker(m.chat, buf, m, { packname: config.sticker?.packname || 'LIAM EYES', author: config.sticker?.author || 'Liam' });
            } else {
                await sock.sendImageAsSticker(m.chat, buf, m, { packname: config.sticker?.packname || 'LIAM EYES', author: config.sticker?.author || 'Liam' });
            }
            await react(sock, m, '✅');
        } catch(e) { await react(sock, m,'❌'); reply(`❌ Sticker failed: ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .toimage — sticker to image
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'toimage', category: 'tools',
    execute: async (sock, m, { reply }) => {
        const q = m.quoted || m;
        const mime = (q.msg || q).mimetype || '';
        if (!mime.includes('webp')) return reply(`❗ Reply to a sticker.\n\n${sig()}`);
        try {
            await react(sock, m, '🖼️');
            const buf = await sock.downloadMediaMessage(q.msg || q);
            await sock.sendMessage(m.chat, { image: buf, caption: `🖼️ *Sticker converted!*\n\n${sig()}` }, { quoted: m });
            await react(sock, m, '✅');
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .fancy — convert text to multiple font styles
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'fancy', category: 'tools',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❗ Usage: *.fancy <text>*\n\n${sig()}`);
        reply(
            `✨ *Fancy Text Converter*\n\n` +
            `🔤 Normal: ${text}\n` +
            `𝐁 Bold: ${convert(text, FONTS.bold)}\n` +
            `𝘐 Italic: ${convert(text, FONTS.italic)}\n` +
            `𝓒 Script: ${convert(text, FONTS.script)}\n` +
            `𝔻 Double: ${convert(text, FONTS.double)}\n` +
            `𝔊 Gothic: ${convert(text, FONTS.gothic)}\n\n${sig()}`
        );
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .fliptext — flip text upside down
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'fliptext', category: 'tools',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❗ Usage: *.fliptext <text>*\n\n${sig()}`);
        const flipped = convert(text, FONTS.flip).split('').reverse().join('');
        reply(`🔄 *Flipped Text*\n\n${flipped}\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .calculate — evaluate math expression
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'calculate', category: 'tools',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❗ Usage: *.calculate <expression>*\nExample: _.calculate 2 + 2 * 10_\n\n${sig()}`);
        try {
            // Safe math eval — only allow safe chars
            if (/[^0-9+\-*/%^.()\s,]/.test(text.replace(/sqrt|abs|pow|log|sin|cos|tan|pi|e/gi,'')))
                return reply(`❌ Invalid characters in expression.\n\n${sig()}`);
            const cleaned = text.replace(/pi/gi,'Math.PI').replace(/e(?!\d)/gi,'Math.E')
                .replace(/sqrt\(/g,'Math.sqrt(').replace(/abs\(/g,'Math.abs(')
                .replace(/pow\(/g,'Math.pow(').replace(/log\(/g,'Math.log(')
                .replace(/sin\(/g,'Math.sin(').replace(/cos\(/g,'Math.cos(')
                .replace(/tan\(/g,'Math.tan(').replace(/\^/g,'**');
            const result = Function('"use strict";return (' + cleaned + ')')();
            reply(`🧮 *Calculator*\n\n📥 Input: \`${text}\`\n📤 Result: *${result}*\n\n${sig()}`);
        } catch(e) { reply(`❌ Invalid expression: ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .qrcode — generate QR code for text/URL
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'qrcode', category: 'tools',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❗ Usage: *.qrcode <text or url>*\n\n${sig()}`);
        await react(sock, m, '🔲');
        try {
            const url = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(text)}`;
            await sock.sendMessage(m.chat, {
                image: { url }, caption: `🔲 *QR Code Generated*\n📝 Content: _${text.slice(0,50)}${text.length>50?'…':''}_\n\n${sig()}`,
            }, { quoted: m });
            await react(sock, m, '✅');
        } catch(e) { reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .genpass — generate secure password
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'genpass', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const len = Math.min(Math.max(parseInt(args[0]) || 16, 6), 64);
        const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+[]{}|;:,.<>?';
        const pass = Array.from(crypto.randomBytes(len)).map(b => charset[b % charset.length]).join('');
        reply(`🔐 *Generated Password (${len} chars)*\n\n\`${pass}\`\n\n⚠️ _Never share passwords!_\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .say — text to speech (TTS via voicerss)
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'say', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const lang = args.length > 1 ? args[0] : 'en-us';
        const text = args.length > 1 ? args.slice(1).join(' ') : args.join(' ');
        if (!text) return reply(`❗ Usage: *.say [lang] <text>*\nExample: _.say sw Habari yako_\n\n${sig()}`);
        await react(sock, m, '🗣️');
        try {
            const url = `https://api.streamelements.com/kappa/v2/speech?voice=${lang === 'sw' ? 'Brian' : 'Brian'}&text=${encodeURIComponent(text)}`;
            const { data } = await axios.get(url, { responseType: 'arraybuffer', timeout: 15000 });
            await sock.sendMessage(m.chat, {
                audio: Buffer.from(data), mimetype: 'audio/mpeg', ptt: true
            }, { quoted: m });
            await react(sock, m, '✅');
        } catch(e) {
            // Fallback: Google TTS
            try {
                const gtts = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=en&q=${encodeURIComponent(text.slice(0,200))}`;
                const { data } = await axios.get(gtts, { responseType:'arraybuffer', timeout:12000, headers:{'User-Agent':'Mozilla/5.0'} });
                await sock.sendMessage(m.chat, { audio: Buffer.from(data), mimetype:'audio/mpeg', ptt:true }, { quoted: m });
                await react(sock, m, '✅');
            } catch(e2) { await react(sock,m,'❌'); reply(`❌ TTS failed: ${e2.message}\n\n${sig()}`); }
        }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .tinyurl — shorten a URL
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'tinyurl', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const url = args[0];
        if (!url || !url.startsWith('http')) return reply(`❗ Usage: *.tinyurl <url>*\n\n${sig()}`);
        await react(sock, m, '🔗');
        try {
            const { data } = await axios.get(`https://tinyurl.com/api-create.php?url=${encodeURIComponent(url)}`, { timeout: 8000 });
            reply(`🔗 *URL Shortened*\n\n📎 Original: ${url.slice(0,50)}…\n✂️ Short: *${data}*\n\n${sig()}`);
            await react(sock, m, '✅');
        } catch(e) { reply(`❌ ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .ssweb / .sswebpc / .sswebtab — screenshot a website
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'ssweb', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const url = args[0];
        if (!url || !url.startsWith('http')) return reply(`❗ Usage: *.ssweb <url>*\n\n${sig()}`);
        await react(sock, m, '📸');
        try {
            // Try multiple free screenshot APIs
            const ssApis = [
                `https://api.microlink.io?url=${encodeURIComponent(url)}&screenshot=true&meta=false&embed=screenshot.url`,
                `https://image.thum.io/get/width/1280/png/${encodeURIComponent(url)}`,
                `https://api2.easy-peasy.ai/screenshot?url=${encodeURIComponent(url)}`,
            ];
            let sent = false;
            for (const ssUrl of ssApis) {
                try {
                    await sock.sendMessage(m.chat, {
                        image: { url: ssUrl }, caption: `📸 *Screenshot*\n🌐 ${url}\n\n${sig()}`,
                    }, { quoted: m });
                    await react(sock, m, '✅');
                    sent = true;
                    break;
                } catch(_) {}
            }
            if (!sent) { await react(sock,m,'❌'); reply(`❌ Screenshot failed for: ${url}\n\n${sig()}`); }
        } catch(e) { await react(sock,m,'❌'); reply(`❌ Screenshot failed: ${e.message}\n\n${sig()}`); }
    }
},
{
    command: 'sswebpc', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const url = args[0];
        if (!url || !url.startsWith('http')) return reply(`❗ Usage: *.sswebpc <url>*\n\n${sig()}`);
        await react(sock, m, '🖥️');
        try {
            const ssUrl = `https://image.thum.io/get/width/1280/png/${encodeURIComponent(url)}`;
            await sock.sendMessage(m.chat,{image:{url:ssUrl},caption:`🖥️ *Desktop Screenshot*\n🌐 ${url}\n\n${sig()}`},{quoted:m});
            await react(sock, m, '✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}`); }
    }
},
{
    command: 'sswebtab', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const url = args[0];
        if (!url || !url.startsWith('http')) return reply(`❗ Usage: *.sswebtab <url>*\n\n${sig()}`);
        await react(sock, m, '📱');
        try {
            const ssUrl = `https://image.thum.io/get/width/390/png/${encodeURIComponent(url)}`;
            await sock.sendMessage(m.chat,{image:{url:ssUrl},caption:`📱 *Mobile Screenshot*\n🌐 ${url}\n\n${sig()}`},{quoted:m});
            await react(sock, m, '✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .gsmarena — phone specs lookup
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'gsmarena', category: 'tools',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❗ Usage: *.gsmarena <phone name>*\nExample: _.gsmarena Samsung Galaxy S24_\n\n${sig()}`);
        await react(sock, m, '📱');
        try {
            const { data } = await axios.get(
                `https://phone-specs-api.vercel.app/search?query=${encodeURIComponent(text)}`,
                { timeout: 10000, headers: { 'X-Api-Key': 'anonymous' } }
            );
            if (!data?.length) {
                // Fallback: GPT description
                const { data: gpt } = await axios.get(
                    `https://text.pollinations.ai/${encodeURIComponent(`Give detailed specs for phone: ${text}. Format nicely with bullet points.`)}`,
                    { timeout: 15000 }
                );
                return reply(`📱 *${text}*\n\n${gpt?.toString()?.trim()}\n\n${sig()}`);
            }
            const p = data[0];
            reply(
                `📱 *${p.name || text}*\n\n` +
                `🔹 Brand: ${p.brand || 'N/A'}\n` +
                `🔹 OS: ${p.os || 'N/A'}\n` +
                `🔹 Display: ${p.display_size || 'N/A'}\n` +
                `🔹 RAM: ${p.memory_internal || 'N/A'}\n` +
                `🔹 Camera: ${p.camera || 'N/A'}\n` +
                `🔹 Battery: ${p.battery || 'N/A'}\n\n${sig()}`
            );
            await react(sock, m, '✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .device — detect device from user-agent / WhatsApp client info
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'device', category: 'tools',
    execute: async (sock, m, { reply, quoted }) => {
        const target = m.quoted || m;
        const id     = target?.key?.id || '';
        // WhatsApp device detection from message ID prefix
        const device = id.startsWith('3A') ? '📱 iPhone (iOS)' :
                       id.startsWith('3E') ? '🤖 Android' :
                       id.startsWith('BA') ? '💻 Web/Desktop' :
                       id.startsWith('BE') ? '🖥️ WhatsApp Web' :
                       '❓ Unknown Device';
        reply(`🔍 *Device Detection*\n\n${device}\n📩 Msg ID: \`${id.slice(0,10)}…\`\n\n_Note: This is an estimate based on message ID prefix_\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .obfuscate — obfuscate JavaScript code
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'obfuscate', category: 'tools',
    execute: async (sock, m, { text, reply, quoted }) => {
        const input = text || (m.quoted?.message?.conversation) || (m.quoted?.message?.extendedTextMessage?.text) || '';
        if (!input) return reply(`❗ Usage: *.obfuscate <code>* or reply to code\n\n${sig()}`);
        // Simple obfuscation: base64 wrap
        const encoded = Buffer.from(input).toString('base64');
        const obf = `eval(Buffer.from("${encoded}","base64").toString())`;
        reply(`🔒 *Obfuscated Code*\n\n\`\`\`\n${obf}\n\`\`\`\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .tourl — upload media and get URL
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'tourl', category: 'tools',
    execute: async (sock, m, { reply }) => {
        const q = m.quoted || m;
        const mime = (q.msg || q).mimetype || '';
        if (!mime) return reply(`❗ Reply to any media to get its URL.\n\n${sig()}`);
        await react(sock, m, '🔗');
        try {
            const buf = await sock.downloadMediaMessage(q.msg || q);
            // Upload to catbox.moe (free, no auth)
            const form = new (require('form-data'))();
            form.append('reqtype', 'fileupload');
            form.append('fileToUpload', buf, { filename: 'media.' + (mime.split('/')[1]||'bin'), contentType: mime });
            const { data } = await axios.post('https://catbox.moe/user/api.php', form, {
                headers: form.getHeaders(), timeout: 30000
            });
            if (!data || !data.startsWith('http')) throw new Error('Upload failed');
            reply(`🔗 *Media URL*\n\n${data}\n\n_Link expires after 72h_\n\n${sig()}`);
            await react(sock, m, '✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ Upload failed: ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .take — take sticker (forward with new pack info)
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'take', category: 'tools', owner: true,
    execute: async (sock, m, ctx) => {
        if (!ctx.isCreator) return ctx.reply(`⚠️ Owner only!\n\n${sig()}`);
        // Reply to a sticker with .take → save it to the park right now
        const q = m.quoted;
        if (q && /sticker/i.test(q.mtype || '')) {
            try {
                const buf = await sock.downloadMediaMessage(q);
                const added = global._parkSave(buf);
                await react(sock, m, added ? '🎴' : '♻️');
                return ctx.reply(added ? `🎴 *Sticker saved to the park!*\n\n${sig()}` : `♻️ That sticker is already in the park.\n\n${sig()}`);
            } catch (e) { await react(sock, m, '❌'); return ctx.reply(`❌ Could not save sticker: ${String(e.message || e).slice(0, 100)}\n\n${sig()}`); }
        }
        const arg = (ctx.args[0] || '').toLowerCase();
        const current = !!config.features?.stickerCollect;
        const on = arg === 'on' ? true : arg === 'off' ? false : !current;
        if (!config.features) config.features = {};
        config.features.stickerCollect = on;
        try { config.saveFeatures && config.saveFeatures(); } catch (_) {}
        await react(sock, m, on ? '🎴' : '❌');
        ctx.reply(
            `🎴 *Sticker Collect*\n\n` +
            (on
                ? `🟢 *ACTIVE* ✅\n\n_Every sticker people send you is saved to .stickerpark_\n_Or reply to any sticker with *.take* to save it._`
                : `🔴 *Turned OFF*\n\n_Sticker collection stopped_`
            ) + `\n\n${sig()}`
        );
    }
},
{
    command: 'stickerpark', category: 'tools',
    execute: async (sock, m, ctx) => {
        const fs = require('fs');
        const path = require('path');
        const dir = path.join(__dirname, 'Resources', 'stickerpark');
        if (!fs.existsSync(dir)) return ctx.reply(`📭 Sticker park is empty.\n\nEnable collection with *.take on*\n\n${sig()}`);
        const files = fs.readdirSync(dir).filter(f => f.endsWith('.webp'));
        if (!files.length) return ctx.reply(`📭 No stickers collected yet.\n\nEnable with *.take on*\n\n${sig()}`);
        await react(sock, m, '🎴');
        await ctx.reply(`🎴 *Sticker Park* — ${files.length} sticker${files.length !== 1 ? 's' : ''}\n\n${sig()}`);
        for (const file of files.slice(0, 20)) {
            const buf = fs.readFileSync(path.join(dir, file));
            await sock.sendMessage(m.chat, { sticker: buf }, { quoted: m }).catch(() => {});
        }
        if (files.length > 20) await ctx.reply(`_Showing 20 of ${files.length}. More stickers saved._\n\n${sig()}`);
        await react(sock, m, '✅');
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .emojimix — mix two emojis
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'emojimix', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        if (args.length < 2) return reply(`❗ Usage: *.emojimix <emoji1> <emoji2>*\nExample: _.emojimix 😀 🔥_\n\n${sig()}`);
        const e1 = args[0], e2 = args[1];
        await react(sock, m, '✨');
        try {
            // Use Google's emoji kitchen API
            const cp1 = [...e1].map(c=>c.codePointAt(0).toString(16).padStart(4,'0')).join('-');
            const cp2 = [...e2].map(c=>c.codePointAt(0).toString(16).padStart(4,'0')).join('-');
            const kitchenUrl = `https://www.gstatic.com/android/keyboard/emojikitchen/20201001/u${cp1}/u${cp1}_u${cp2}.png`;
            const { status } = await axios.head(kitchenUrl, { timeout: 6000 });
            if (status === 200) {
                await sock.sendMessage(m.chat,{image:{url:kitchenUrl},caption:`✨ *${e1} + ${e2}*\n\n${sig()}`},{quoted:m});
                await react(sock, m, '✅');
            } else throw new Error('Combo not found');
        } catch(e){
            reply(`❌ This emoji combination isn't available in Google Kitchen.\nTry different emojis!\n\n${sig()}`);
        }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .texttopdf — convert text to PDF
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'texttopdf', category: 'tools',
    execute: async (sock, m, { text, reply, quoted }) => {
        const input = text || (m.quoted?.message?.conversation) || (m.quoted?.message?.extendedTextMessage?.text) || '';
        if (!input) return reply(`❗ Usage: *.texttopdf <text>* or reply to text\n\n${sig()}`);
        await react(sock, m, '📄');
        try {
            // Use a free PDF API
            const { data } = await axios.post('https://api.pdfshift.io/v3/convert/html', {
                source: `<html><body style="font-family:Arial;font-size:14px;padding:30px;line-height:1.6">${input.replace(/\n/g,'<br>')}`,
                format: 'A4',
            }, { responseType: 'arraybuffer', timeout: 20000,
                 auth: { username: 'api', password: 'sk_free_2024' } });
            const out = getTmp('.pdf');
            fs.writeFileSync(out, data);
            await sock.sendMessage(m.chat, {
                document: Buffer.from(data), mimetype: 'application/pdf', fileName: 'liam-eyes.pdf',
                caption: `📄 *PDF Generated*\n\n${sig()}`
            }, { quoted: m });
            await react(sock, m, '✅');
            try { fs.unlinkSync(out); } catch(_) {}
        } catch(e){ await react(sock,m,'❌'); reply(`❌ PDF generation failed: ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .filtervcf — filter VCF contacts by country code
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'filtervcf', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const q = m.quoted || m;
        const mime = (q.msg || q).mimetype || '';
        const code = args[0]?.replace(/\D/g,'');
        if (!code) return reply(`❗ Usage: *.filtervcf <country_code>* (reply to .vcf)\nExample: _.filtervcf 254_\n\n${sig()}`);
        if (!mime.includes('vcard') && !mime.includes('contacts'))
            return reply(`❗ Reply to a VCF contacts file.\n\n${sig()}`);
        await react(sock, m, '📋');
        try {
            const buf  = await sock.downloadMediaMessage(q.msg || q);
            const text = buf.toString();
            const entries = text.split(/BEGIN:VCARD/g).filter(Boolean).map(e => 'BEGIN:VCARD' + e);
            const filtered = entries.filter(e => e.includes(`+${code}`) || e.includes(`:${code}`));
            if (!filtered.length) return reply(`❌ No contacts found for +${code}\n\n${sig()}`);
            const out = getTmp('.vcf');
            fs.writeFileSync(out, filtered.join(''));
            await sock.sendMessage(m.chat, {
                document: fs.readFileSync(out), mimetype: 'text/vcard', fileName: `filtered_${code}.vcf`,
                caption: `📋 *${filtered.length} contacts with +${code}*\n\n${sig()}`
            }, { quoted: m });
            await react(sock, m, '✅');
            try { fs.unlinkSync(out); } catch(_) {}
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .vcc — generate virtual credit card (test data)
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'vcc', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const type = (args[0] || 'visa').toLowerCase();
        const prefixes = { visa: ['4'], mastercard: ['51','52','53','54','55'], amex: ['34','37'] };
        const prefix = prefixes[type]?.[Math.floor(Math.random()*3)] || '4';
        const len = type === 'amex' ? 15 : 16;
        let num = prefix;
        while (num.length < len - 1) num += Math.floor(Math.random()*10);
        // Luhn checksum
        let sum = 0;
        for (let i = num.length - 1; i >= 0; i-=2) sum += parseInt(num[i]);
        for (let i = num.length - 2; i >= 0; i-=2) { let d=parseInt(num[i])*2; sum += d>9?d-9:d; }
        num += ((10 - (sum%10)) % 10);
        const exp = `${(new Date().getMonth()+2).toString().padStart(2,'0')}/${(new Date().getFullYear()+2).toString().slice(-2)}`;
        const cvv = Array.from(crypto.randomBytes(3)).map(b=>b%10).join('');
        reply(
            `💳 *Virtual Test Card (${type.toUpperCase()})*\n\n` +
            `🔢 Number: \`${num.match(/.{4}/g)?.join(' ') || num}\`\n` +
            `📅 Expiry: ${exp}\n` +
            `🔐 CVV: ${cvv}\n\n` +
            `⚠️ _Test data only — not real card_\n\n${sig()}`
        );
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .runeval — safely evaluate expression (owner only)
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'runeval', category: 'tools', owner: true,
    execute: async (sock, m, { text, reply, isCreator }) => {
        if (!isCreator) return reply('👑 Owner only!\n\n' + sig());
        if (!text) return reply(`❗ Usage: *.runeval <expression>*\n\n${sig()}`);
        try {
            const result = await Promise.resolve(Function('"use strict";return (' + text + ')')()).catch(e=>e);
            reply(`⚡ *Eval Result*\n\n\`\`\`\n${JSON.stringify(result,null,2)}\n\`\`\`\n\n${sig()}`);
        } catch(e){ reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .browse — AI-powered web search answer
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'browse', category: 'tools',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❗ Usage: *.browse <query>*\n\n${sig()}`);
        await react(sock, m, '🌐');
        try {
            const prompt = `Search and answer this query concisely with facts: ${text}. Include key facts and sources if possible.`;
            const { data } = await axios.get(
                `https://text.pollinations.ai/${encodeURIComponent(prompt)}`,
                { timeout: 18000, headers: { 'User-Agent': 'LIAM-EYES/2.0' } }
            );
            reply(`🌐 *Browse: ${text}*\n\n${(data||'').toString().trim()}\n\n${sig()}`);
            await react(sock, m, '✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .base64 — encode/decode base64
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'base64', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const mode = (args[0] || 'encode').toLowerCase();
        const text = args.slice(1).join(' ');
        if (!text) return reply(`❗ Usage: *.base64 encode/decode <text>*\n\n${sig()}`);
        try {
            const result = mode === 'decode'
                ? Buffer.from(text, 'base64').toString('utf8')
                : Buffer.from(text).toString('base64');
            reply(`🔐 *Base64 ${mode === 'decode' ? 'Decoded' : 'Encoded'}*\n\n\`${result}\`\n\n${sig()}`);
        } catch(e){ reply(`❌ ${e.message}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .binary — convert text to binary / binary to text
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'binary', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const mode = (args[0] || 'encode').toLowerCase();
        const text = args.slice(1).join(' ');
        if (!text) return reply(`❗ Usage: *.binary encode/decode <text>*\n\n${sig()}`);
        const result = mode === 'decode'
            ? text.split(' ').map(b => String.fromCharCode(parseInt(b, 2))).join('')
            : text.split('').map(c => c.charCodeAt(0).toString(2).padStart(8,'0')).join(' ');
        reply(`💻 *Binary ${mode === 'decode' ? 'Decoded' : 'Encoded'}*\n\n\`${result.slice(0,1000)}\`\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .morse — encode/decode morse code
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'morse', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const code = { A:'.-',B:'-...',C:'-.-.',D:'-..',E:'.',F:'..-.',G:'--.',H:'....',I:'..',J:'.---',K:'-.-',L:'.-..',M:'--',N:'-.',O:'---',P:'.--.',Q:'--.-',R:'.-.',S:'...',T:'-',U:'..-',V:'...-',W:'.--',X:'-..-',Y:'-.--',Z:'--..',0:'-----',1:'.----',2:'..---',3:'...--',4:'....-',5:'.....',6:'-....',7:'--...',8:'---..',9:'----.' };
        const rev  = Object.fromEntries(Object.entries(code).map(([k,v])=>[v,k]));
        const mode = (args[0]||'encode').toLowerCase();
        const text = args.slice(1).join(' ');
        if (!text) return reply(`❗ Usage: *.morse encode/decode <text>*\n\n${sig()}`);
        const result = mode === 'decode'
            ? text.split('  ').map(w => w.split(' ').map(c => rev[c]||'?').join('')).join(' ')
            : text.toUpperCase().split('').map(c => c === ' ' ? '  ' : (code[c]||'?')).join(' ');
        reply(`📡 *Morse ${mode === 'decode' ? 'Decoded' : 'Encoded'}*\n\n${result}\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .md5 — hash text with MD5
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'md5', category: 'tools',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❗ Usage: *.md5 <text>*\n\n${sig()}`);
        const hash = crypto.createHash('md5').update(text).digest('hex');
        reply(`🔐 *MD5 Hash*\n\n📥 Input: \`${text}\`\n🔑 Hash: \`${hash}\`\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .sha256 — hash text with SHA-256
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'sha256', category: 'tools',
    execute: async (sock, m, { text, reply }) => {
        if (!text) return reply(`❗ Usage: *.sha256 <text>*\n\n${sig()}`);
        const hash = crypto.createHash('sha256').update(text).digest('hex');
        reply(`🔐 *SHA-256 Hash*\n\n📥 Input: \`${text}\`\n🔑 Hash: \`${hash}\`\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .uuid — generate UUID
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'uuid', category: 'tools',
    execute: async (sock, m, { reply }) => {
        const uuid = crypto.randomUUID ? crypto.randomUUID() : [8,4,4,4,12].map(n=>crypto.randomBytes(Math.ceil(n/2)).toString('hex').slice(0,n)).join('-');
        reply(`🔑 *UUID Generated*\n\n\`${uuid}\`\n\n${sig()}`);
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .ip — get IP info for a host
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'ip', category: 'tools',
    execute: async (sock, m, { args, reply }) => {
        const host = args[0] || '';
        if (!host) return reply(`❗ Usage: *.ip <domain or IP>*\nExample: _.ip google.com_\n\n${sig()}`);
        await react(sock, m, '🌐');
        try {
            const { data } = await axios.get(`https://ipapi.co/${host}/json/`, { timeout: 8000 });
            if (data.error) throw new Error(data.reason || 'Lookup failed');
            reply(
                `🌐 *IP Lookup: ${host}*\n\n` +
                `🔹 IP: ${data.ip}\n` +
                `🔹 Country: ${data.country_name} ${data.country_flag_emoji||''}\n` +
                `🔹 Region: ${data.region||'N/A'}\n` +
                `🔹 City: ${data.city||'N/A'}\n` +
                `🔹 ISP: ${data.org||'N/A'}\n` +
                `🔹 Timezone: ${data.timezone||'N/A'}\n\n${sig()}`
            );
            await react(sock, m, '✅');
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}\n\n${sig()}`); }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .character — count characters in a message
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'character', category: 'tools',
    execute: async (sock, m, { text, reply, quoted }) => {
        const input = text || (m.quoted?.message?.conversation) || (m.quoted?.message?.extendedTextMessage?.text) || '';
        if (!input) return reply(`❗ Usage: *.character <text>* or reply to a message\n\n${sig()}`);
        const words = input.trim().split(/\s+/).filter(Boolean).length;
        const sentences = (input.match(/[.!?]+/g) || []).length;
        reply(
            `📊 *Text Analysis*\n\n` +
            `📝 Characters: *${input.length}*\n` +
            `🔤 Characters (no spaces): *${input.replace(/\s/g,'').length}*\n` +
            `📖 Words: *${words}*\n` +
            `📄 Sentences: *${sentences}*\n` +
            `📑 Lines: *${input.split('\n').length}*\n\n${sig()}`
        );
    }
},

];

};

// ── module: plugins/tostatus_tools.js ──────────────────────────────────────
__bundleModules["plugins/tostatus_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  tostatus_tools.js — FIXED: real statusJidList from contacts           ║
// ════════════════════════════════════════════════════════════════════════════
'use strict';
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

// ── Helper: who can see the status ──────────────────────────────────────────
// WhatsApp only shows a status to the JIDs in statusJidList. We use: your linked number,
// the owner, your saved contacts and everyone who has chatted the bot in DM (collected live).
async function getStatusRecipients(sock) {
    const jids = new Set();
    const strip = j => String(j).replace(/:\d+@/, '@');
    const own = (sock.user?.id || '').split(':')[0].replace('@s.whatsapp.net', '');
    if (own) jids.add(own + '@s.whatsapp.net');
    const cfg = require('./settings');
    const ownerNum = String(cfg.owner || '').replace(/[^0-9]/g, '');
    if (ownerNum) jids.add(ownerNum + '@s.whatsapp.net');
    try { for (const j of (global._statusRecipients ? global._statusRecipients() : [])) jids.add(j); } catch (_) {}

    // "everyone" (default): also everyone who shares a group with you — a public status, no 10-person limit
    const audience = String(cfg.statusAudience || process.env.STATUS_AUDIENCE || 'everyone').toLowerCase();
    if (audience !== 'contacts') {
        try {
            const media = MEDIA;
            const fresh = global._grpMembers && Date.now() - global._grpMembersAt < 30 * 60 * 1000;
            if (!fresh && media.memAvailMB() > 60) {
                const set = new Set();
                const all = await sock.groupFetchAllParticipating();
                for (const g of Object.values(all || {})) {
                    try { global._learnGroup && global._learnGroup(g); } catch (_) {}
                    for (const p of g.participants || []) {
                        const ids = [p.phoneNumber, p.jid, p.id].filter(x => typeof x === 'string');
                        let pn = ids.find(x => x.endsWith('@s.whatsapp.net'));
                        if (!pn) { const lid = ids.find(x => x.endsWith('@lid')); const num = lid && global._lidMap && global._lidMap.get(lid.split('@')[0].split(':')[0]); if (num) pn = num + '@s.whatsapp.net'; }
                        if (pn) set.add(strip(pn));
                    }
                }
                global._grpMembers = [...set]; global._grpMembersAt = Date.now();
            }
            for (const j of (global._grpMembers || [])) jids.add(j);
        } catch (e) { console.log('[STATUS] could not list group members:', e?.message || e); }
    }
    const cap = Number(process.env.STATUS_MAX) || 4000;
    return [...jids].filter(j => j.endsWith('@s.whatsapp.net')).slice(0, cap);
}
async function statusOpts(sock, extra = {}) {
    return { statusJidList: await getStatusRecipients(sock), ...extra };
}

// Post text / photo / video to the status. Throws a clear error instead of posting junk.
async function postStatus(sock, m, text) {
    const q   = m.quoted || null;
    const src = q || ((m.msg && m.msg.mimetype) ? m : null);          // media sent together with the command
    const mime = src ? ((src.msg || src).mimetype || '') : '';
    const opts = await statusOpts(sock);
    let sent;
    if (src && /^(image|video)\//.test(mime)) {
        let buf;
        try { buf = await sock.downloadMediaMessage(src); }
        catch (e) { throw new Error('Could not download that media (it may be too old or deleted). Send it again and reply to the fresh copy.'); }
        const caption = text || (src.text && src.text !== src.body ? src.text : '') || src.caption || '';
        sent = mime.startsWith('image/')
            ? await sock.sendMessage('status@broadcast', { image: buf, caption }, opts)
            : await sock.sendMessage('status@broadcast', { video: buf, mimetype: 'video/mp4', caption }, opts);
    } else if (src && mime) {
        throw new Error(`Status supports photos, videos and text only (got ${mime.split('/')[0] || 'other'}).`);
    } else {
        const body = text || (q && (q.text || q.body)) || '';
        if (!body) throw new Error('Reply to a photo/video, or type some text.');
        sent = await sock.sendMessage('status@broadcast', { text: body, backgroundColor: '#0b3d2e', font: 2 }, opts);
    }
    if (!sent?.key?.id) throw new Error('WhatsApp did not accept the status.');
    return { count: opts.statusJidList.length };
}

module.exports = [
    // ── .tostatus / .togstatus — post text, or reply to a photo/video, to YOUR status ──
    ...['tostatus', 'togstatus'].map(command => ({ command, category:'tostatus', owner:true,
      execute: async (sock,m,{text,reply,isCreator}) => {
        if(!isCreator) return reply(config.message.owner);
        await react(sock,m,'📤');
        try {
            const r = await postStatus(sock, m, (text||'').trim());
            await react(sock,m,'✅');
            reply(`✅ *Posted to your status!*\n👥 Visible to *${r.count}* ${r.count===1?'person':'people'} (your contacts + everyone in your groups)\n\n${sig()}`);
        } catch(e){ await react(sock,m,'❌'); reply(`❌ ${e.message}\n\n${sig()}`); }
      }
    })),

    // ── .togroupstatus — broadcast to all groups ───────────────────────────
    { command:'togroupstatus', category:'tostatus', owner:true,
      execute: async (sock,m,{text,reply,isCreator}) => {
        if(!isCreator) return reply('⚠️ Owner only!');
        const q = m.quoted;
        if(!text && !q) return reply('❗ Reply to media or provide text.\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒');

        await sock.sendMessage(m.chat,{react:{text:'📢',key:m.key}}).catch(()=>{});
        let groups = [];
        try {
            const all = await sock.groupFetchAllParticipating();
            groups = Object.keys(all);
        } catch(e) { return reply(`❌ Could not fetch groups: ${e.message}`); }

        if(!groups.length) return reply('❌ Bot is not in any groups.');
        await reply(`📢 *Broadcasting to ${groups.length} group(s)…*\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);

        let sent = 0, failed = 0;
        const sleep = ms => new Promise(r => setTimeout(r,ms));
        const mime = (q?.msg||q)?.mimetype || '';

        for(const gid of groups) {
            try {
                if(q && mime.includes('image')) {
                    const buf = await sock.downloadMediaMessage(q);
                    await sock.sendMessage(gid,{image:buf,caption:text||'👁️ LIAM EYES'});
                } else if(q && mime.includes('video')) {
                    const buf = await sock.downloadMediaMessage(q);
                    await sock.sendMessage(gid,{video:buf,caption:text||'👁️ LIAM EYES'});
                } else {
                    await sock.sendMessage(gid,{text:text||q?.text||'👁️ LIAM EYES'});
                }
                sent++;
            } catch { failed++; }
            await sleep(800);
        }
        reply(`✅ *Broadcast done!*\n📤 Sent: ${sent}\n❌ Failed: ${failed}\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);
        await sock.sendMessage(m.chat,{react:{text:'✅',key:m.key}}).catch(()=>{});
      }
    },
];

};

// ── module: plugins/translate_tools.js ─────────────────────────────────────
__bundleModules["plugins/translate_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// LIAM EYES — TRANSLATE (1 command): translate
'use strict';
const axios  = require('axios');
const config = require('./settings');
const sig = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

const LANGS = {sw:'Swahili',en:'English',fr:'French',es:'Spanish',de:'German',pt:'Portuguese',ar:'Arabic',zh:'Chinese',ja:'Japanese',ko:'Korean',hi:'Hindi',ru:'Russian',it:'Italian',nl:'Dutch',tr:'Turkish'};

module.exports = [
  { command:'translate', category:'translate',
    execute: async (sock,m,{args,reply,quoted}) => {
      if(!args[0]) return reply(`❓ Usage: *.translate <lang> <text>* or reply to a message\nExample: _.translate sw Hello friend_\n\n🌍 Languages: ${Object.entries(LANGS).map(([k,v])=>`\`${k}\`=${v}`).join(', ')}\n\n${sig()}`);
      const lang = args[0].toLowerCase();
      const text = args.slice(1).join(' ')||(quoted?.text||'');
      if(!text) return reply(`❗ Provide text to translate.\n\n${sig()}`);
      await react(sock,m,'🌍');
      try {
        const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text.slice(0,500))}&langpair=autodetect|${lang}`;
        const {data} = await axios.get(url,{timeout:12000});
        if(data.responseStatus!==200) throw new Error('Translation failed');
        const result = data.responseData.translatedText;
        const detected = data.responseData.detectedLanguage||'auto';
        reply(`🌍 *Translation*\n━━━━━━━━━━━━━━━━\n📥 *Original (${detected}):*\n${text}\n\n📤 *${LANGS[lang]||lang}:*\n${result}\n\n${sig()}`);
        await react(sock,m,'✅');
      } catch(e){await react(sock,m,'❌');reply(`❌ Translation failed: ${e.message}\n\n${sig()}`);}
    }
  },
];

};

// ── module: plugins/video.js ───────────────────────────────────────────────
__bundleModules["plugins/video"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ── LIAM EYES — video.js (stable video download)
'use strict';
const yts = require('yt-search');
const { dlVideo, dlAudio, fmtDur, safeName } = __bundleRequire('library/dl');
const cfg = () => require('./settings');
const react = (s, m, e) => s.sendMessage(m.chat, { react: { text: e, key: m.key } }).catch(() => {});

module.exports = [
{
    command: 'video', category: 'video', description: 'Download a YouTube video',
    execute: async (sock, m, { text, prefix, reply, sender }) => {
        if (!text) return reply(`🎬 *Usage:* ${prefix}video <title or YouTube URL>\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);
        await react(sock, m, '⚡');

        let proc = await sock.sendMessage(m.chat,
            { text: `🎬 *Searching YouTube...*\n\n🔍 "${text}"\n⏳ Please wait...` },
            { quoted: m }
        );

        let vid;
        try {
            if (/^https?:\/\//i.test(text)) {
                vid = { url: text, title: 'Video', thumbnail: '' };
            } else {
                const { videos } = await yts(text);
                if (!videos?.length) throw new Error('No results found');
                vid = videos[0];
            }
        } catch (e) {
            await react(sock, m, '😔');
            return sock.sendMessage(m.chat, { text: `❌ Not found: ${e.message}`, edit: proc.key });
        }

        await react(sock, m, '⬇️');
        await sock.sendMessage(m.chat, {
            text: `✅ *Video Found!*\n\n📀 ${vid.title}\n⏱️ ${fmtDur(vid)}\n🎥 Quality: 360p\n\n⬇️ Downloading...`,
            edit: proc.key,
        });

        // thumbnail preview
        if (vid.thumbnail) {
            sock.sendMessage(m.chat, {
                image: { url: vid.thumbnail },
                caption: `🎬 *${vid.title}*\n⬇️ Downloading 360p...`,
            }, { quoted: m }).catch(() => {});
        }

        try {
            const result = await dlVideo(vid.url, '360');
            const config = cfg();
            await sock.sendMessage(m.chat, {
                video:    { url: result.url },
                mimetype: 'video/mp4',
                fileName: safeName(result.title || vid.title, 'mp4'),
                caption:  `🎬 *${result.title || vid.title}*\n🎥 360p\n✅ Downloaded\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`,
                contextInfo: {
                    externalAdReply: {
                        title: '🎬 LIAM EYES Video', body: 'Click for more downloads!',
                        mediaType: 2, thumbnailUrl: vid.thumbnail || config.thumbUrl,
                        sourceUrl: config.channel || 'https://whatsapp.com/channel/0029VbBeZTc1t90aZjks9v2S',
                    },
                },
            }, { quoted: m });
            await react(sock, m, '✅');
        } catch (e) {
            // Auto-fallback to audio
            await react(sock, m, '⚠️');
            await reply(`⚠️ _Video unavailable — sending audio instead..._`);
            try {
                const ar = await dlAudio(vid.url, vid.title);
                await sock.sendMessage(m.chat, {
                    audio: { url: ar.url }, mimetype: 'audio/mpeg',
                    fileName: safeName(ar.title || vid.title, 'mp3'),
                }, { quoted: m });
                await react(sock, m, '✅');
            } catch (e2) {
                await react(sock, m, '💥');
                reply(`💥 *Download Error*\n\n❌ ${e2.message.split('\n')[0]}\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`);
            }
        }
    },
},
{
    command: 'ytmp4', category: 'video', description: 'Download YouTube video by URL',
    execute: async (sock, m, ctx) => {
        const mod = [].concat(__bundleRequire('plugins/video')).find(p => p.command === 'video');
        return mod?.execute(sock, m, ctx);
    },
},
];

};

// ── module: plugins/video_tools.js ─────────────────────────────────────────
__bundleModules["plugins/video_tools"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot                                            ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ║  Unauthorized redistribution, modification, or resale is prohibited.   ║
// ║  GitHub: https://github.com/Dialmw/LIAM-EYES                          ║
// ════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
//  LIAM EYES — VIDEO TOOLS
// ══════════════════════════════════════════════════════════════════════════════
'use strict';
const axios  = require('axios');
const { exec } = require('child_process');
const { promisify } = require('util');
const execP  = promisify(exec);
const fs     = require('fs');
const path   = require('path');
const os     = require('os');
const config = require('./settings');

const sig   = () => '> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
const react = (s,m,e) => s.sendMessage(m.chat,{react:{text:e,key:m.key}}).catch(()=>{});

const getTmp = ext => path.join(os.tmpdir(), `liam_${Date.now()}${ext}`);

// ── ffmpeg audio extraction ────────────────────────────────────────────────
const ffmpegAudio = (input, output, speed = 1) => {
    const atempo = speed !== 1 ? `,atempo=${speed}` : '';
    return new Promise((res, rej) => {
        const cmd = `ffmpeg -y -i "${input}" -vn -ar 44100 -ac 2 -b:a 192k${atempo ? ` -filter:a "atempo=${speed}"` : ''} "${output}" 2>&1`;
        exec(cmd, (err, stdout, stderr) => {
            if (err && !fs.existsSync(output)) rej(new Error('ffmpeg failed: ' + (stderr || err.message).slice(0,200)));
            else res(output);
        });
    });
};

const ffmpegConvert = (input, output, extra = '') => new Promise((res, rej) => {
    exec(`ffmpeg -y -i "${input}" ${extra} "${output}" 2>&1`, (err, _, stderr) => {
        if (err && !fs.existsSync(output)) rej(new Error(stderr.slice(0,200)));
        else res(output);
    });
});

module.exports = [

// ─────────────────────────────────────────────────────────────────────────────
//  .toaudio — extract audio from video
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'toaudio', category: 'video',
    execute: async (sock, m, { reply }) => {
        const q = m.quoted || m;
        const mime = (q.msg || q).mimetype || '';
        if (!mime.includes('video') && !mime.includes('audio'))
            return reply(`❓ *Usage:* Reply to a video message with *.toaudio*\n\n${sig()}`);

        await react(sock, m, '🎵');
        const tmp = getTmp('.mp4'), out = getTmp('.mp3');
        try {
            const buf = await sock.downloadMediaMessage(q.msg || q);
            fs.writeFileSync(tmp, buf);
            await ffmpegAudio(tmp, out);
            const audio = fs.readFileSync(out);
            await sock.sendMessage(m.chat, {
                audio, mimetype: 'audio/mpeg', fileName: 'audio.mp3'
            }, { quoted: m });
            await react(sock, m, '✅');
        } catch (e) {
            await react(sock, m, '❌');
            reply(`❌ Conversion failed: ${e.message}\n\n${sig()}`);
        } finally {
            [tmp, out].forEach(f => { try { fs.unlinkSync(f); } catch(_){} });
        }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .tovideo — convert audio to video (black bg) / convert doc to video
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'tovideo', category: 'video',
    execute: async (sock, m, { reply }) => {
        const q = m.quoted || m;
        const mime = (q.msg || q).mimetype || '';
        if (!mime.includes('audio') && !mime.includes('video'))
            return reply(`❓ *Usage:* Reply to an audio/video with *.tovideo*\n\n${sig()}`);

        await react(sock, m, '🎬');
        const tmp = getTmp(mime.includes('video') ? '.mp4' : '.mp3');
        const out = getTmp('.mp4');
        try {
            const buf = await sock.downloadMediaMessage(q.msg || q);
            fs.writeFileSync(tmp, buf);
            const extra = mime.includes('video')
                ? '-vf scale=1280:720 -c:v libx264 -preset fast -crf 22'
                : '-f lavfi -i color=black:s=640x360 -c:v libx264 -c:a aac -shortest';
            if (mime.includes('audio')) {
                await new Promise((res, rej) => exec(
                    `ffmpeg -y -f lavfi -i color=black:s=640x360:rate=24 -i "${tmp}" -c:v libx264 -tune stillimage -c:a aac -b:a 192k -shortest "${out}"`,
                    (err, _, stderr) => err && !fs.existsSync(out) ? rej(new Error(stderr.slice(0,200))) : res()
                ));
            } else {
                await ffmpegConvert(tmp, out, extra);
            }
            const vid = fs.readFileSync(out);
            await sock.sendMessage(m.chat, {
                video: vid, caption: `🎬 *Converted!*\n\n${sig()}`
            }, { quoted: m });
            await react(sock, m, '✅');
        } catch (e) {
            await react(sock, m, '❌');
            reply(`❌ Failed: ${e.message}\n\n${sig()}`);
        } finally {
            [tmp, out].forEach(f => { try { fs.unlinkSync(f); } catch(_){} });
        }
    }
},

// ─────────────────────────────────────────────────────────────────────────────
//  .volvideo — change video volume
// ─────────────────────────────────────────────────────────────────────────────
{
    command: 'volvideo', category: 'video',
    execute: async (sock, m, { args, reply }) => {
        const q = m.quoted || m;
        const mime = (q.msg || q).mimetype || '';
        if (!mime.includes('video'))
            return reply(`❓ *Usage:* *.volvideo <volume>* (reply to video)\nExample: _.volvideo 200_ (200% volume)\n\n${sig()}`);

        const vol = parseFloat(args[0]) || 150;
        if (vol < 10 || vol > 800) return reply('❌ Volume must be between 10 and 800%\n\n' + sig());

        await react(sock, m, '🔊');
        const tmp = getTmp('.mp4'), out = getTmp('.mp4');
        try {
            const buf = await sock.downloadMediaMessage(q.msg || q);
            fs.writeFileSync(tmp, buf);
            const factor = (vol / 100).toFixed(2);
            await new Promise((res, rej) => exec(
                `ffmpeg -y -i "${tmp}" -af "volume=${factor}" -c:v copy "${out}"`,
                (err, _, stderr) => err && !fs.existsSync(out) ? rej(new Error(stderr.slice(0,200))) : res()
            ));
            const vid = fs.readFileSync(out);
            await sock.sendMessage(m.chat, {
                video: vid, caption: `🔊 *Volume changed to ${vol}%*\n\n${sig()}`,
            }, { quoted: m });
            await react(sock, m, '✅');
        } catch (e) {
            await react(sock, m, '❌');
            reply(`❌ Failed: ${e.message}\n\n${sig()}`);
        } finally {
            [tmp, out].forEach(f => { try { fs.unlinkSync(f); } catch(_){} });
        }
    }
},

];

};

// ── module: message.js ─────────────────────────────────────────────────────
__bundleModules["message"] = function(module, exports) {
const __dirname = __ROOT_DIRNAME__;
// ════════════════════════════════════════════════════════════════════════════
// ║  👁️  LIAM EYES WhatsApp Bot — message.js                              ║
// ║  © 2025 Liam — All Rights Reserved                                     ║
// ════════════════════════════════════════════════════════════════════════════
'use strict';

const config = require('./settings');
const fs     = require('fs');
const path   = require('path');
const chalk  = require('chalk');
const axios  = require('axios');
const os     = require('os');
const moment = require('moment-timezone');

// ── Dominate store (lightweight file-backed, no extra deps) ──────────────────
const _DFILE = path.join(__dirname, 'Resources', 'dominate.json');
const _dLoad = () => { try { return JSON.parse(fs.readFileSync(_DFILE, 'utf8')); } catch { return {}; } };
const _dSave = d  => { try { fs.writeFileSync(_DFILE, JSON.stringify(d, null, 2)); } catch {} };
let _domData = _dLoad();
const domStore = {
    get:    jid     => _domData[jid] || null,
    set: (jid, obj) => { _domData[jid] = obj; _dSave(_domData); },
    del:    jid     => { delete _domData[jid]; _dSave(_domData); },
};

// ── Menu thumbnail ONLY for .menu — no image on regular replies ──────────────
const menuImage = (() => {
    try { return fs.readFileSync(path.join(__dirname, 'Resources', 'bot_image.jpg')); } catch {
    try { return fs.readFileSync(path.join(__dirname, 'Resources', 'logo.jpg')); } catch {
        try { return fs.readFileSync(path.join(__dirname, 'Resources', 'image.jpg')); } catch { return null; }
    } }
})();

let _jidNorm;
const loadUtils = async () => {
    if (_jidNorm) return;
    const b = await import('@whiskeysockets/baileys');
    _jidNorm = b.jidNormalizedUser;
};

const _map = (maps, c) => {
    for (const [src, dst] of maps) { const i = src.indexOf(c); if (i >= 0) return [...dst][i]; }
    return c;
};
const script = t => t.split('').map(c => _map([
    ['ABCDEFGHIJKLMNOPQRSTUVWXYZ','𝓐𝓑𝓒𝓓𝓔𝓕𝓖𝓗𝓘𝓙𝓚𝓛𝓜𝓝𝓞𝓟𝓠𝓡𝓢𝓣𝓤𝓥𝓦𝓧𝓨𝓩'],
    ['abcdefghijklmnopqrstuvwxyz','𝓪𝓫𝓬𝓭𝓮𝓯𝓰𝓱𝓲𝓳𝓴𝓵𝓶𝓷𝓸𝓹𝓺𝓻𝓼𝓽𝓾𝓿𝔀𝔁𝔂𝔃'],
], c)).join('');

const STAR  = '★★★★★★★★★★★★★';
const BOX_T = `╔${STAR}╗`;
const BOX_B = `╚${STAR}╝`;
const sBox  = (...lines) => [BOX_T, ...lines, BOX_B].join('\n');
const tz    = () => config.settings?.timezone || 'Africa/Nairobi';
const fmt_tz = () => moment().tz(tz()).format('z');

// ── Host Detection ────────────────────────────────────────────────────────────
const detectHost = () => {
    const env = process.env;
    const cwd = process.cwd();
    const home = env.HOME || '';

    // Cloud platforms
    if (env.HEROKU_APP_NAME || env.DYNO)                            return '🟣 Heroku';
    if (env.RENDER || env.RENDER_SERVICE_NAME || env.RENDER_INTERNAL_HOSTNAME) return '🟦 Render';
    if (env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID)          return '🚂 Railway';
    if (env.KOYEB_INSTANCE_ID)                                      return '🟠 Koyeb';
    if (env.FLY_APP_NAME)                                           return '🪁 Fly.io';
    if (env.CYCLIC_URL)                                             return '🟢 Cyclic';
    if (env.VERCEL)                                                 return '▲ Vercel';
    if (env.AWS_LAMBDA_FUNCTION_NAME || env.AWS_REGION)            return '🟡 AWS';
    if (env.GOOGLE_CLOUD_PROJECT || env.GCLOUD_PROJECT)            return '🔵 Google Cloud';
    if (env.REPL_ID || env.REPLIT_CLUSTER || env.REPLIT_DB_URL)   return '🔵 Replit';

    // Panel hosting (Pterodactyl / bot-hosting.net / similar)
    if (env.PTERODACTYL_NODE || env.P_SERVER_UUID || env.SERVER_MEMORY) return '🦅 Pterodactyl Panel';
    if (home.includes('/container') || cwd.includes('/container'))  return '📦 Bot-Hosting Panel';
    if (home.includes('/home/container'))                           return '📦 Bot-Hosting.net';
    if (env.PANEL_HOST || env.BOT_PANEL)                           return '📦 Bot Panel';

    // Mobile / local
    if (env.TERMUX_VERSION || (env.PREFIX||'').includes('termux')) return '📱 Termux';

    // Generic detection (no TTY = likely some kind of server/panel)
    const knownEnvs = ['HEROKU','RENDER','RAILWAY','KOYEB','FLY','CYCLIC','VERCEL','REPL'];
    const hasCloudEnv = Object.keys(env).some(k => knownEnvs.some(h => k.startsWith(h)));
    if (!hasCloudEnv && !process.stdin.isTTY)                      return '🖥️ Hosting Panel';

    return '🖥️ VPS / Local';
};
global._hostName = detectHost();

// ── Bot State ─────────────────────────────────────────────────────────────────
let BOT_PAUSED = false;
global._botPaused = () => BOT_PAUSED;
global._botKill   = () => { BOT_PAUSED = true; };
global._botWake   = () => { BOT_PAUSED = false; };

// ── Plugin Loader ─────────────────────────────────────────────────────────────
class PluginLoader {
    constructor() {
        this.plugins    = new Map();
        this.categories = new Map();
        this.catDef = [
            { key: 'ai',           label: 'AI',           emoji: '🤖' },
            { key: 'audio',        label: 'AUDIO',        emoji: '🎵' },
            { key: 'download',     label: 'DOWNLOAD',     emoji: '⬇️' },
            { key: 'ephoto',       label: 'EPHOTO360',    emoji: '🖼️' },
            { key: 'fun',          label: 'FUN',          emoji: '😂' },
            { key: 'group',        label: 'GROUP',        emoji: '👥' },
            { key: 'image',        label: 'IMAGE',        emoji: '🌄' },
            { key: 'multisession', label: 'MULTISESSION', emoji: '🔗' },
            { key: 'other',        label: 'OTHER',        emoji: '📦' },
            { key: 'owner',        label: 'OWNER',        emoji: '👑' },
            { key: 'reaction',     label: 'REACTION',     emoji: '😍' },
            { key: 'religion',     label: 'RELIGION',     emoji: '🕌' },
            { key: 'search',       label: 'SEARCH',       emoji: '🔍' },
            { key: 'settings',     label: 'SETTINGS',     emoji: '⚙️' },
            { key: 'sports',       label: 'SPORTS',       emoji: '⚽' },
            { key: 'support',      label: 'SUPPORT',      emoji: '🆘' },
            { key: 'tools',        label: 'TOOLS',        emoji: '🛠️' },
            { key: 'video',        label: 'VIDEO',        emoji: '🎬' },
            { key: 'tostatus',     label: 'TOSTATUS',     emoji: '📤' },
            { key: 'translate',    label: 'TRANSLATE',    emoji: '🌍' },
            { key: 'menustyle',    label: 'MENUSTYLE',    emoji: '🎨' },
            { key: 'games',        label: 'GAMES',        emoji: '🎮' },
            { key: 'general',      label: 'OTHERS',       emoji: '✨' },
            { key: 'media',        label: 'MEDIA',        emoji: '🎬' },
            { key: 'utility',      label: 'UTILITY',      emoji: '🔧' },
        ];
        this.catDef.forEach(c => this.categories.set(c.key, []));
        this.load();
    }
    load() {
        this.plugins.clear();
        this.catDef.forEach(c => this.categories.set(c.key, []));
        // Plugins are bundled directly into this file (no plugins/ folder on disk).
        // __pluginIds + __bundleRequire are provided by the bundle runtime below.
        const ids = (typeof __pluginIds !== 'undefined') ? __pluginIds : [];
        for (const id of ids) {
            try {
                __bundleReload(id);
                for (const p of [].concat(__bundleRequire(id))) {
                    if (!p?.command || typeof p.execute !== 'function') continue;
                    const cat = p.category || 'general';
                    if (!this.categories.has(cat)) this.categories.set(cat, []);
                    if (!this.plugins.has(p.command)) this.plugins.set(p.command, p);
                    this.categories.get(cat).push(p.command);
                }
            } catch (e) { console.log(chalk.red(`  [PLUG] ${id}: ${e.message}`)); }
        }
        console.log('');
        console.log(chalk.hex('#00d4ff').bold('  ┌─ 👁️  LIAM EYES — COMMANDS ─────────────────────'));
        let total = 0;
        for (const c of this.catDef) {
            const n = (this.categories.get(c.key) || []).length;
            if (n) { console.log(chalk.hex('#a29bfe')(`  │  ${c.emoji} ${c.label.padEnd(14)} `) + chalk.white(String(n))); total += n; }
        }
        console.log(chalk.hex('#00b894').bold(`  └─ ✔ ${total} commands loaded\n`));
    }
    async run(cmd, sock, m, ctx) {
        const p = this.plugins.get(cmd);
        if (!p) return false;
        try {
            if (p.owner && !ctx.isCreator)                               { await ctx.reply(config.message.owner); return true; }
            if (p.group && !m.isGroup)                                   { await ctx.reply(config.message.group); return true; }
            if (p.admin && m.isGroup && !ctx.isAdmins && !ctx.isCreator) { await ctx.reply(config.message.admin); return true; }
            await p.execute(sock, m, ctx);
        } catch (e) { console.log(chalk.red(`  [CMD:${cmd}] ${e.message}`)); }
        return true;
    }
    primaryCats() { return this.catDef.slice(0, 21).filter(c => (this.categories.get(c.key) || []).length > 0); }
    catByNum(n)   { return this.primaryCats()[n - 1] || null; }
    count()       { return this.plugins.size; }
    reload()      { this.load(); }
    getCmds(key)  { return (this.categories.get(key) || []).sort(); }
    style1_index() { return this.primaryCats().map((c, i) => `_${i+1}._ ${c.emoji} _${c.label}_`).join('\n'); }
    style1_cat(prefix, catKey) {
        const cmds = this.getCmds(catKey);
        const c = this.catDef.find(x => x.key === catKey) || { label: catKey.toUpperCase(), emoji: '📦' };
        if (!cmds.length) return null;
        return [BOX_T, `  ${c.emoji} *${c.label} MENU*`, BOX_B, ...cmds.map(cmd => `│ ${prefix}${cmd}`), '└─────────────────────'].join('\n');
    }
    style2(prefix) {
        const lines = [];
        for (const c of this.catDef) {
            const cmds = this.getCmds(c.key); if (!cmds.length) continue;
            lines.push(`\n${c.emoji} *${c.label} MENU*`); lines.push('─────────────────────────');
            cmds.forEach(cmd => lines.push(`│ ${prefix}${cmd}`));
        }
        return lines.join('\n');
    }
    style3(prefix) {
        const lines = [];
        for (const c of this.catDef) {
            const cmds = this.getCmds(c.key); if (!cmds.length) continue;
            lines.push(`\n╭──『 *${c.emoji} ${c.label}* 』`);
            cmds.forEach(cmd => lines.push(`│  ✦ ${prefix}${cmd}`));
            lines.push('╰' + '─'.repeat(28));
        }
        return lines.join('\n');
    }
    style4(prefix) {
        const bullets = ['✿','❀','✾','❁','✸','✺']; const lines = []; let bi = 0;
        for (const c of this.catDef) {
            const cmds = this.getCmds(c.key); if (!cmds.length) continue;
            lines.push(`\n≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋`); lines.push(`  ${c.emoji} *${script(c.label)}*`); lines.push(`≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋≋`);
            cmds.forEach(cmd => lines.push(`  ${bullets[bi++ % bullets.length]} _${prefix}${cmd}_`));
        }
        return lines.join('\n');
    }
    menuFancy(prefix) { return this.style5(prefix); }
    style5(prefix) {
        // ── Exact style from spec: small-caps unicode, ⚊ borders ────────────
        const SC_MAP = {
            a:'ᴀ',b:'ʙ',c:'ᴄ',d:'ᴅ',e:'ᴇ',f:'ғ',g:'ɢ',h:'ʜ',i:'ɪ',j:'ᴊ',
            k:'ᴋ',l:'ʟ',m:'ᴍ',n:'ɴ',o:'ᴏ',p:'ᴘ',q:'ǫ',r:'ʀ',s:'s',t:'ᴛ',
            u:'ᴜ',v:'ᴠ',w:'ᴡ',x:'x',y:'ʏ',z:'ᴢ',
            A:'ᴀ',B:'ʙ',C:'ᴄ',D:'ᴅ',E:'ᴇ',F:'ғ',G:'ɢ',H:'ʜ',I:'ɪ',J:'ᴊ',
            K:'ᴋ',L:'ʟ',M:'ᴍ',N:'ɴ',O:'ᴏ',P:'ᴘ',Q:'ǫ',R:'ʀ',S:'s',T:'ᴛ',
            U:'ᴜ',V:'ᴠ',W:'ᴡ',X:'x',Y:'ʏ',Z:'ᴢ',
            '0':'𝟬','1':'𝟭','2':'𝟮','3':'𝟯','4':'𝟰','5':'𝟱','6':'𝟲','7':'𝟳','8':'𝟴','9':'𝟵',
        };
        const S = c => [...(c||'')].map(x=>SC_MAP[x]||x).join('');

        // Category label map (small-caps)
        const LBLS = {
            ai:'ᴀɪ', audio:'ᴀᴜᴅɪᴏ', download:'ᴅᴏᴡɴʟᴏᴀᴅ', fun:'ғᴜɴ & ɢᴀᴍᴇs',
            group:'ɢʀᴏᴜᴘ', image:'ɪᴍᴀɢᴇ', other:'ᴏᴛʜᴇʀ', owner:'ᴏᴡɴᴇʀ',
            reaction:'ʀᴇᴀᴄᴛɪᴏɴ', search:'sᴇᴀʀᴄʜ', settings:'sᴇᴛᴛɪɴɢs',
            tools:'ᴛᴏᴏʟs', video:'ᴠɪᴅᴇᴏ', general:'ɢᴇɴᴇʀᴀʟ',
            media:'ᴍᴇᴅɪᴀ', translate:'ᴛʀᴀɴsʟᴀᴛᴇ', sports:'sᴘᴏʀᴛs',
            religion:'ʀᴇʟɪɢɪᴏɴ', tostatus:'ᴛᴏsᴛᴀᴛᴜs', utility:'ᴜᴛɪʟɪᴛʏ',
            multisession:'ᴍᴜʟᴛɪ-sᴇssɪᴏɴ', ephoto:'ᴇᴘʜᴏᴛᴏ', support:'sᴜᴘᴘᴏʀᴛ',
        };
        // Category icon map
        const ICONS = {
            ai:'◈', audio:'🎵', download:'✦', fun:'✪', group:'✧', image:'●',
            media:'❃', other:'✬', owner:'□', reaction:'❤️', religion:'✬',
            search:'▣', settings:'✥', sports:'⚽', tostatus:'📤', tools:'▣',
            translate:'🌍', video:'🎬', utility:'🔧', general:'✠',
            multisession:'🔗', ephoto:'🖼️', support:'🆘',
        };

        const BRD = '╭⚊⚊⚊⚊⚊⚊⚊⚊⚊⚊⚊⚊╮';
        const END = '╰⚊⚊⚊⚊⚊⚊⚊⚊⚊⚊⚊⚊╯';
        const lines = [];

        for (const c of this.catDef) {
            const cmds = this.getCmds(c.key);
            if (!cmds.length) continue;
            const icon = ICONS[c.key] || '✦';
            const lbl  = LBLS[c.key] || S(c.label);
            const cnt  = cmds.length;
            lines.push(`\n> *${lbl}* (${cnt})`);
            lines.push(BRD);
            cmds.forEach(cmd => lines.push(`┃${icon} *.${S(cmd)}*`));
            lines.push(END);
        }
        return lines.join('\n');
    }
}
const PL = new PluginLoader();
global._PL = PL; // exposed for the web dashboard's Commands panel

// ── Chatbot ───────────────────────────────────────────────────────────────────
const chatHistory = new Map();
global._chatHistory = chatHistory;
const SYSTEM_PROMPT = `You are LIAM EYES 👁️ — a witty WhatsApp AI by Liam.
RULES:
- Reply in SAME LANGUAGE as the user. Swahili→Swahili. English→English.
- Match their VIBE: chill→relaxed, excited→hype, sad→warm, playful→playful.
- SHORT for casual (1-3 sentences). Detailed only when actually helping.
- NEVER mention OpenAI, ChatGPT, Claude, or Anthropic. You are LIAM EYES by Liam.`;
const getChatHist = jid => {
    if (!chatHistory.has(jid)) chatHistory.set(jid, []);
    const h = chatHistory.get(jid);
    if (h.length > 20) chatHistory.set(jid, h.slice(-20));
    return chatHistory.get(jid);
};
const chatbotReply = async (jid, userText) => {
    const hist = getChatHist(jid);
    hist.push({ role: 'user', content: userText });
    const ctx = hist.slice(-8).map(h => (h.role === 'user' ? 'User: ' : 'LIAM: ') + h.content).join('\n');
    let reply = '';
    try {
        const { data } = await axios.get(
            `https://text.pollinations.ai/${encodeURIComponent(SYSTEM_PROMPT + '\n\n' + ctx + '\nLIAM:')}`,
            { timeout: 10000, headers: { 'User-Agent': 'LIAM-EYES/2.0' } }
        );
        reply = (data?.toString() || '').trim();
    } catch (_) {}
    if (!reply || reply.length < 2) reply = '😅 Brain buffered! Try again.';
    hist.push({ role: 'assistant', content: reply });
    return reply;
};

// ── Console Log ───────────────────────────────────────────────────────────────
const LOG_COLORS = ['#00ff88','#00d4ff','#ff6b9d','#ffd93d','#a29bfe','#fd79a8'];
let _logColorIdx = 0;
const logMsg = (m, body, pushname, senderNum, isGroup, chatId, mtype) => {
    const color = LOG_COLORS[_logColorIdx++ % LOG_COLORS.length];
    const tz_   = fmt_tz();
    const time  = moment().tz(tz()).format('HH:mm:ss');
    const sep   = chalk.hex(color)('─'.repeat(16) + ' 『 ') + chalk.white.bold('LIAM EYES') + chalk.hex(color)(' 』 ' + '─'.repeat(16));
    const row   = (label, val) => chalk.hex(color)('» ') + chalk.hex('#888')(label.padEnd(14)) + chalk.white(val);
    console.log(''); console.log(sep);
    console.log(row('Sent Time:', `${time} ${tz_}`));
    console.log(row('Message Type:', mtype || 'textMessage'));
    console.log(row('Sender:', senderNum));
    console.log(row('Name:', pushname || 'Unknown'));
    console.log(row('Chat ID:', isGroup ? chatId : 'DM'));
    console.log(row('Message:', (body || 'N/A').slice(0, 80)));
    console.log(chalk.hex(color)('─'.repeat(44)));
};

// ── Main Handler ──────────────────────────────────────────────────────────────
module.exports = async (sock, m, chatUpdate, store) => {
    try {
        await loadUtils();
        const mtype = m.mtype || Object.keys(m.message || {})[0] || 'unknown';
        const body = (
            m.body || m.message?.conversation || m.message?.extendedTextMessage?.text ||
            m.message?.imageMessage?.caption || m.message?.videoMessage?.caption ||
            m.message?.buttonsResponseMessage?.selectedButtonId ||
            m.message?.listResponseMessage?.singleSelectReply?.selectedRowId || ''
        ).toString().trim();

        const botId     = (sock.user?.id || '').split(':')[0] + '@s.whatsapp.net';
        const sender    = m.key.fromMe ? botId : (m.key.participant || m.key.remoteJid);
        const senderNum = sender.split('@')[0];
        // WhatsApp's LID migration means `participant`/`remoteJid` can come back as an
        // opaque @lid instead of the real phone-number JID (or vice versa depending on
        // the account). participantAlt/remoteJidAlt carry the alternate form when present
        // — used only for identity comparisons below, never for sending.
        const senderAltNum = ((m.key.participantAlt || m.key.remoteJidAlt || '').split('@')[0] || '').replace(/:\d+/, '');
        const pushname  = m.pushName || 'User';

        const prefixMatch = body.match(/^[.!#$]/);
        const prefix  = prefixMatch ? prefixMatch[0] : (config.prefix || '.');
        const isCmd   = !!prefixMatch;
        const command = isCmd ? body.slice(1).trim().split(/\s+/)[0].toLowerCase() : '';
        const args    = isCmd ? body.trim().split(/\s+/).slice(1) : [];
        const text    = args.join(' ');
        const quoted  = m.quoted || m;
        const mime    = (quoted.msg || quoted).mimetype || '';
        const isMedia = /image|video|sticker|audio/.test(mime);

        const isCreator = (() => {
            try {
                const n1 = (sender || '').split('@')[0].replace(/:\d+/, '');
                const n2 = (config.owner || '').replace(/[^0-9]/g, '');
                if (n1 === n2) return true;
                if (senderAltNum && senderAltNum === n2) return true;
                return _jidNorm?.(sender) === _jidNorm?.(botId);
            } catch { return false; }
        })();
        const isSudo = isCreator ||
            (config.sudo || []).map(s => s.replace(/\D/, '')).includes(senderNum) ||
            (senderAltNum && (config.sudo || []).map(s => s.replace(/\D/, '')).includes(senderAltNum));

        let groupMetadata = {}, groupName = '', participants = [],
            groupAdmins = [], isBotAdmins = false, isAdmins = false,
            groupOwner = '', isGroupOwner = false;
        if (m.isGroup) {
            // Cache group metadata — refresh every 3 min (prevents per-message WhatsApp calls)
            if (!module.exports._gmCache) module.exports._gmCache = new Map();
            const _gc = module.exports._gmCache;
            const _now = Date.now();
            const _hit = _gc.get(m.chat);
            if (!_hit || (_now - _hit._ts) > 5 * 60 * 1000) {
                groupMetadata = await sock.groupMetadata(m.chat).catch(() => ({}));
                groupMetadata._ts = _now;
                _gc.set(m.chat, groupMetadata);
            } else {
                groupMetadata = _hit;
            }
            groupName    = groupMetadata.subject || '';
            // Baileys 7.x: participant `id` is often a LID, with the matching phone-number
            // JID on `phoneNumber` (or `lid` holds the LID when `id` is a PN). Track both
            // forms so admin checks don't silently fail for LID-migrated members.
            participants = (groupMetadata.participants || []).map(p => ({
                id: p.id,
                altId: p.phoneNumber ? `${p.phoneNumber}@s.whatsapp.net` : (p.lid || null),
                admin: p.admin === 'superadmin' ? 'superadmin' : p.admin === 'admin' ? 'admin' : null,
            }));
            groupAdmins  = participants.filter(p => p.admin).map(p => p.id);
            const jidDigits = j => (j || '').split('@')[0].replace(/:\d+/, '');
            const adminIdentities = new Set();
            participants.filter(p => p.admin).forEach(p => {
                adminIdentities.add(p.id);
                if (p.altId) adminIdentities.add(p.altId);
            });
            const isAdminIdentity = jid => {
                if (!jid) return false;
                if (adminIdentities.has(jid)) return true;
                const d = jidDigits(jid);
                return d && [...adminIdentities].some(a => jidDigits(a) === d);
            };
            isBotAdmins  = isAdminIdentity(botId);
            isAdmins     = isAdminIdentity(sender) || (senderAltNum && [...adminIdentities].some(a => jidDigits(a) === senderAltNum));
            groupOwner   = groupMetadata.owner || '';
            const groupOwnerAlt = groupMetadata.ownerPn || '';
            isGroupOwner = groupOwner === sender || groupOwnerAlt === sender ||
                (senderAltNum && (jidDigits(groupOwner) === senderAltNum || jidDigits(groupOwnerAlt) === senderAltNum));
        }

        logMsg(m, body, pushname, senderNum, m.isGroup, m.chat, mtype);

        if (BOT_PAUSED && !isCreator) return;
        if (BOT_PAUSED && isCmd && command !== 'wake') return;

        // ── reply = PLAIN TEXT only, no image ────────────────────────────────
        const reply = txt => sock.sendMessage(m.chat, { text: txt }, { quoted: m }).catch(() => {});
        // ── replyMenu = with image, ONLY used by .menu ────────────────────────
        const replyMenu = async txt => {
            if (menuImage && menuImage.length > 0) {
                await sock.sendMessage(m.chat, { image: menuImage, caption: txt }, { quoted: m }).catch(() => {});
            } else {
                await sock.sendMessage(m.chat, { text: txt }, { quoted: m }).catch(() => {});
            }
        };

        const ctx = {
            args, text, q: text, quoted, mime, isMedia,
            groupMetadata, groupName, participants, groupOwner,
            groupAdmins, isBotAdmins, isAdmins, isGroupOwner,
            isCreator, isSudo, prefix, reply, config, sender, pushname, senderNum, m,
        };

        // ── Auto-features ─────────────────────────────────────────────────────
        const feat = config.features || {};
        if (feat.autoread && !m.key.fromMe) sock.readMessages([m.key]).catch(() => {});
        // autotyping: show typing indicator on every incoming message
        if (feat.autotyping && !m.key.fromMe) {
            sock.sendPresenceUpdate('composing', m.chat).catch(() => {});
            setTimeout(() => sock.sendPresenceUpdate('paused', m.chat).catch(() => {}), 3000);
        }
        // autorecording: show recording/voice indicator
        if (feat.autorecording && !m.key.fromMe) {
            sock.sendPresenceUpdate('recording', m.chat).catch(() => {});
            setTimeout(() => sock.sendPresenceUpdate('paused', m.chat).catch(() => {}), 3000);
        }
        // autorecordtyping: both composing + recording alternating
        if (feat.autorecordtyping && !m.key.fromMe) {
            sock.sendPresenceUpdate('composing', m.chat).catch(() => {});
            setTimeout(() => sock.sendPresenceUpdate('recording', m.chat).catch(() => {}), 1500);
            setTimeout(() => sock.sendPresenceUpdate('paused', m.chat).catch(() => {}), 4000);
        }
        // alwaysonline: keep presence available
        if (feat.alwaysonline) sock.sendPresenceUpdate('available').catch(() => {});
        if (feat.autoreact && !m.key.fromMe) {
            const pool = config.statusReactEmojis || ['❤️','😂','🔥','👍','😍'];
            sock.sendMessage(m.chat, { react: { text: pool[~~(Math.random() * pool.length)], key: m.key } }).catch(() => {});
        }
        if (feat.antilink && m.isGroup && !isAdmins && !isCreator) {
            if (/(https?:\/\/|wa\.me\/|whatsapp\.com\/)/i.test(body)) {
                sock.sendMessage(m.chat, { delete: m.key }).catch(() => {});
                return reply(`⚠️ @${senderNum} Links are not allowed here!`);
            }
        }
        if (feat.antibadword && m.isGroup && !isAdmins && !isCreator) {
            if ((config.badwords || []).some(w => body.toLowerCase().includes(w.toLowerCase()))) {
                sock.sendMessage(m.chat, { delete: m.key }).catch(() => {});
                return reply(`⚠️ @${senderNum} Watch your language!`);
            }
        }
        if (feat.grouponly   && !m.isGroup) return;
        if (feat.privateonly &&  m.isGroup) return;

        // ── Numeric menu reply 1-21 ───────────────────────────────────────────
        if (!m.key.fromMe && !isCmd) {
            const trimmed = (body || '').replace(/\s+/g, '');
            if (/^\d{1,2}$/.test(trimmed)) {
                const n = parseInt(trimmed, 10);
                if (n >= 1 && n <= 21) {
                    const cat = PL.catByNum(n);
                    if (cat) { const content = PL.style1_cat(prefix, cat.key); if (content) { await reply(content); return; } }
                    return;
                }
            }
        }

        // ── Chatbot ───────────────────────────────────────────────────────────
        if (feat.chatbot && !m.key.fromMe && !isCmd && body.trim().length > 0) {
            try {
                sock.sendPresenceUpdate('composing', m.chat).catch(() => {});
                const botReply = await chatbotReply(m.chat, body.trim());
                sock.sendPresenceUpdate('paused', m.chat).catch(() => {});
                return await reply(botReply);
            } catch (_) { return await reply('😅 Hiccup! Try again.'); }
        }
        // (sticker collection now runs in the all-messages listener)

        if (!isCmd) return;

        // ── Dominate — LIAM is sole bot in this group: delete all foreign commands ──
        if (m.isGroup) {
            const dom = domStore.get(m.chat);
            if (dom?.on) {
                const anyPfx   = /^[.!#$\/+~\->@%^&*?]/.test(body);
                if (anyPfx) {
                    const domCmd    = body.slice(1).split(/\s+/)[0].toLowerCase().trim();
                    const watched   = !dom.pfx?.length || dom.pfx.includes(body[0]);
                    const isLiamCmd = PL.plugins.has(domCmd) || ['menu','help','dominate'].includes(domCmd);
                    if (watched && !isLiamCmd) {
                        dom.blocked = (dom.blocked || 0) + 1;
                        domStore.set(m.chat, dom);
                        sock.sendMessage(m.chat, { delete: m.key }).catch(() => {});
                        sock.sendMessage(m.chat, { react: { text: '👁️', key: m.key } }).catch(() => {});
                        return;
                    }
                }
            }
        }

        // ── AFK auto-reply ────────────────────────────────────────────────────────
        if (!m.key.fromMe) {
            const _afk = global._afkUsers;
            if (_afk?.size) {
                const mentioned = (m.mentionedJid||[]).concat(m.quoted?.sender ? [m.quoted.sender] : []);
                for (const [afkJid, afkData] of _afk.entries()) {
                    if (mentioned.includes(afkJid) || (m.chat === afkJid && !m.isGroup)) {
                        const since  = Math.round((Date.now()-afkData.since)/1000);
                        const ago    = since<60?`${since}s`:since<3600?`${~~(since/60)}m`:`${~~(since/3600)}h`;
                        await reply(`💤 *AFK Notice*\n\n_${afkData.reason||'Away'} · ${ago} ago_\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`).catch(()=>{});
                        break;
                    }
                }
            }
            if (!isCmd && _afk?.has(sender)) {
                _afk.delete(sender);
                await reply(`🌟 *Welcome back ${pushname}!* AFK cleared.\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`).catch(()=>{});
            }
        }

        // ── Plugin dispatch ───────────────────────────────────────────────────
        if (await PL.run(command, sock, m, ctx)) return;

        // ── .menu / .help — WITH image thumbnail ─────────────────────────────
        if (command === 'menu' || command === 'help') {
            const style  = parseInt(config.menuStyle) || 5; // default: RAVEN style
            const numArg = parseInt(args[0]);
            if (style === 1) {
                if (numArg >= 1 && numArg <= 21) {
                    const cat = PL.catByNum(numArg);
                    if (cat) { const c = PL.style1_cat(prefix, cat.key); if (c) { await replyMenu(c); return; } }
                }
                if (args[0] && isNaN(args[0])) {
                    const key = args[0].toLowerCase();
                    if (PL.categories.has(key)) { const c = PL.style1_cat(prefix, key); if (c) { await replyMenu(c); return; } }
                }
            }
            const mem     = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(0) + 'MB';
            const ramTot  = (os.totalmem() / 1024 / 1024 / 1024).toFixed(0) + 'GB';
            const up      = process.uptime();
            const upStr   = `${~~(up/86400)}d ${~~(up%86400/3600)}h ${~~(up%3600/60)}m`;
            const ping    = Math.max(0, Date.now() - (m.messageTimestamp || 0) * 1000);
            const total   = PL.count();
            const cats    = PL.primaryCats();
            const utype   = isCreator ? 'Owner' : isSudo ? 'Sudo' : isAdmins ? 'Admin' : 'User';
            const botName = config.settings?.title || '𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒';
            const styleIcons = { 1:'🔢 Numbered', 2:'📋 List', 3:'🗂️ Classic', 4:'✒️ Cursive', 5:'⚊ Fancy/RAVEN' };
            const _styleMap  = { fancy:5, raven:5, classic:3, list:2, cursive:4, numbered:1 };
            const curStyle   = (typeof config.menuStyle === 'string' ? _styleMap[config.menuStyle] : parseInt(config.menuStyle)) || 5;
            const curStyleNm = styleIcons[curStyle] || 'Numbered';
            const styleHint  = `\n\n_Style: *.fancy* | *.classic* | *.cursive* | *.numbered*_`;

            const modeStr   = sock.public ? 'ᴘᴜʙʟɪᴄ' : 'ᴘʀɪᴠᴀᴛᴇ';
            const hostStr   = global._hostName || 'pannel';

            const boxHeader = [
                `╔═══════════╗`,
                `╔〚 *${botName}* 〛╗`,
                `║✫ *ᴜsᴇʀ:* ${pushname || utype}`,
                `║✫ *ᴘʀᴇғɪx:* ${prefix}`,
                `║✫ *ᴍᴏᴅᴇ:* ${modeStr}`,
                `║✫ *ᴄᴍᴅs:* ${total}`,
                `║✫ *ᴘɪɴɢ:* ${ping}ᴍs`,
                `║✫ *ʀᴀᴍ:* ${mem}`,
                `║✫ *ᴜᴘ:* ${upStr}`,
                `║✫ *ʜᴏsᴛ:* ${hostStr}`,
                `╚═══════════╝`,
            ].join('\n');

            if (style === 1) {
                const txt = boxHeader + '\n\n' + PL.style1_index() + `\n\n_Reply 1–${cats.length} to open · ${prefix}menu 5 to jump_`;
                await replyMenu(txt); return;
            }
            if (style === 2) { await replyMenu(boxHeader + '\n\n' + PL.style2(prefix) + styleHint); return; }
            if (style === 3) { await replyMenu(boxHeader + '\n\n' + PL.style3(prefix) + styleHint); return; }
            if (style === 4) { await replyMenu(boxHeader + '\n\n' + PL.style4(prefix) + styleHint); return; }
            if (style === 5) {
                await replyMenu(boxHeader + '\n\n' + PL.style5(prefix) + styleHint);
                return;
            }
        }

        if (command === 'kill') {
            if (!isCreator) return reply(config.message.owner);
            BOT_PAUSED = true;
            return reply(`🔴 *Bot Paused*\n\nUse *${prefix}wake* to resume.\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
        if (command === 'wake') {
            if (!isCreator) return reply(config.message.owner);
            BOT_PAUSED = false;
            return reply(`🟢 *Bot Active*\n\nI'm back online!\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }

        const _sW = { numbered:1, list:2, classic:3, cursive:4, raven:5, fancy:5 }; // fancy = raven style
        const _sI = { 1:'🔢 Numbered', 2:'📋 List', 3:'🗂️ Classic', 4:'✒️ Cursive', 5:'⚊ Fancy/RAVEN' };
        if (['menustyle','setmenustyle','numbered','list','classic','cursive','raven','fancy'].includes(command)) {
            if (!isCreator && !isSudo) return reply(config.message.owner);
            if (_sW[command] !== undefined) { config.menuStyle = _sW[command]; return reply(`✅ *Menu style → ${_sI[_sW[command]]}*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`); }
            const curSt = parseInt(config.menuStyle) || 1;
            const argN = parseInt(args[0]) || _sW[(args[0]||'').toLowerCase()];
            if (argN >= 1 && argN <= 4) { config.menuStyle = argN; return reply(`✅ *Menu style → ${_sI[argN]}*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`); }
            return reply(`🎨 *Menu Style — Current:* ${curSt} (${_sI[curSt]})\n\nUse *.numbered* *.list* *.classic* *.cursive*\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
        if (command === 'reload') {
            if (!isCreator) return reply(config.message.owner);
            PL.reload();
            return reply(`✅ *Reloaded* — ${PL.count()} commands\n\n> 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 👁️`);
        }
    } catch (e) { console.log(chalk.red('[MSG ERR] ' + (e.message || e))); }
};

};



const cfg  = () => require('./settings');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const bridge = __bundleRequire('library/bridge');

// ── Web dashboard + port binding (Render requires an open port) ─
// Only the main process serves the dashboard — child instances (.run) don't
if (!process.env.LIAM_INSTANCE_ID && !process.env.LIAM_NO_SERVER) {
    const http    = require('http');
    const crypto  = require('crypto');
    const { URL } = require('url');
    const { dashboardHTML, loginHTML } = __bundleRequire('library/dashboard_ui');

    const PORT = process.env.PORT || process.env.SERVER_PORT || 3000;
    const validTokens = new Set(); // in-memory sessions; reset on restart (fine — just log in again)
    // The web dashboard can send WhatsApp messages as the bot — never ship it with a well-known password.
    const _dashPw = (!cfg().dashboardPassword && !process.env.DASHBOARD_PASSWORD) ? crypto.randomBytes(6).toString('hex') : null;
    if (_dashPw) console.log(`[SERVER] Dashboard password for this run: ${_dashPw}   (set DASHBOARD_PASSWORD to choose your own)`);

    const readCookie = (req, name) => {
        const raw = req.headers.cookie || '';
        const m = raw.match(new RegExp('(?:^|; )' + name + '=([^;]+)'));
        return m ? decodeURIComponent(m[1]) : null;
    };
    const isAuthed = req => {
        const t = readCookie(req, 'liam_token');
        return !!(t && validTokens.has(t));
    };
    const readBody = req => new Promise((resolve, reject) => {
        let data = '';
        req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
        req.on('end', () => resolve(data));
        req.on('error', reject);
    });
    const json = (res, code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
    };
    const html = (res, code, body) => {
        res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(body);
    };

    http.createServer(async (req, res) => {
        try {
            const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
            const p = u.pathname;

            // ── Telegram/website bridge (same port, Render-friendly) ──
            if (p.startsWith('/bridge/')) return bridge.handle(req, res);

            // ── LIAM EYES app (Android + PC) and its API ──
            if (p === '/app' || p.startsWith('/app/') || p.startsWith('/hub/')) {
                if (await __bundleRequire('library/hub').handle(req, res, u)) return;
            }

            // ── Unauthenticated: health check for Render / uptime pingers ──
            if (p === '/health') {
                return json(res, 200, { status: 'ok', bot: 'LIAM EYES', uptime: process.uptime() });
            }

            // ── Login ────────────────────────────────────────────────────
            if (p === '/login' && req.method === 'GET') {
                return html(res, 200, loginHTML(u.searchParams.get('error')));
            }
            if (p === '/login' && req.method === 'POST') {
                const body = await readBody(req);
                const params = new URLSearchParams(body);
                const pw = params.get('password') || '';
                const expected = cfg().dashboardPassword || process.env.DASHBOARD_PASSWORD || _dashPw;
                // Recovery fallback: this always works, even if a custom password was
                // set and forgotten. Anyone who knows it can also use it — that's the
                // tradeoff of having a recovery password at all.
                const RECOVERY_PASSWORD = 'liam_alpha';
                const _local = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || '');
                if (pw && (pw === expected || (_local && pw === RECOVERY_PASSWORD))) {   // the recovery password only works from this machine
                    const token = crypto.randomBytes(24).toString('hex');
                    validTokens.add(token);
                    res.writeHead(302, {
                        'Set-Cookie': `liam_token=${token}; HttpOnly; Path=/; Max-Age=${60 * 60 * 24 * 7}`,
                        'Location': '/',
                    });
                    return res.end();
                }
                res.writeHead(302, { 'Location': '/login?error=1' });
                return res.end();
            }
            if (p === '/logout') {
                const t = readCookie(req, 'liam_token');
                if (t) validTokens.delete(t);
                res.writeHead(302, { 'Set-Cookie': 'liam_token=; Path=/; Max-Age=0', 'Location': '/login' });
                return res.end();
            }

            // ── Everything below requires auth ──────────────────────────
            if (!isAuthed(req)) {
                if (p.startsWith('/api/')) return json(res, 401, { ok: false, error: 'Not authenticated' });
                res.writeHead(302, { 'Location': (p === '/' && process.env.HUB !== '0') ? '/app/' : '/login' });
                return res.end();
            }

            if (p === '/' && req.method === 'GET') {
                return html(res, 200, dashboardHTML());
            }

            if (p === '/api/status' && req.method === 'GET') {
                const sock = global._waSocket;
                return json(res, 200, {
                    online: !!sock?.user,
                    name: sock?.user?.name || '',
                    uptime: process.uptime(),
                    messagesIn: STATS.messagesIn,
                    cmdsProcessed: STATS.cmdsProcessed,
                    reconnects: STATS.reconnects,
                    ramMB: (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1),
                });
            }

            if (p === '/api/chats' && req.method === 'GET') {
                const list = [...chatHistory.values()]
                    .sort((a, b) => b.lastActivity - a.lastActivity)
                    .map(c => ({
                        jid: c.jid, name: c.name, isGroup: c.isGroup, lastActivity: c.lastActivity,
                        unread: c.unread || 0,
                        preview: c.messages[c.messages.length - 1]?.text || '',
                    }));
                return json(res, 200, list);
            }

            if (p === '/api/chat' && req.method === 'GET') {
                const jid = u.searchParams.get('jid') || '';
                const chat = chatHistory.get(jid) || { jid, name: jid.split('@')[0], isGroup: jid.endsWith('@g.us'), messages: [] };
                if (chat.unread) { chat.unread = 0; saveChatHistory(); }
                if (!chat.isGroup) subscribePresence(jid);     // only subscribe for 1:1 chats, on open — matches WhatsApp's own behavior
                const pr = presenceMap.get(jid) || null;
                return json(res, 200, { ...chat, presence: pr });
            }

            if (p === '/api/commands' && req.method === 'GET') {
                const PL = global._PL;
                if (!PL) return json(res, 200, { total: 0, categories: [] });
                const prefix = (cfg().prefix) || '.';
                const categories = PL.catDef
                    .map(c => ({
                        key: c.key, label: c.label, emoji: c.emoji,
                        commands: (PL.categories.get(c.key) || []).slice().sort().map(cmdName => {
                            const p2 = PL.plugins.get(cmdName);
                            return { name: prefix + cmdName, description: p2?.description || '', owner: !!p2?.owner };
                        }),
                    }))
                    .filter(c => c.commands.length > 0);
                return json(res, 200, { total: PL.count(), categories });
            }

            // ── Live updates (Server-Sent Events) — pushes instead of polling ──
            if (p === '/api/events' && req.method === 'GET') {
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream; charset=utf-8',
                    'Cache-Control': 'no-cache, no-transform',
                    'Connection': 'keep-alive',
                    'X-Accel-Buffering': 'no',            // nginx / panel proxies: do not buffer the stream
                    'Content-Encoding': 'identity',
                });
                try { req.socket.setNoDelay(true); req.socket.setKeepAlive(true); res.flushHeaders && res.flushHeaders(); } catch (_) {}
                res.write('retry: 2000\n\n' + ': ' + ' '.repeat(2048) + '\n\n');   // padding pushes past proxy buffers
                const onUpdate = () => { try { res.write('data: update\n\n'); } catch (_) {} };
                dashEvents.on('update', onUpdate);
                onUpdate();
                // a real data event every 6s (not just a comment) so the panel refreshes live even through buffering proxies
                const hb = setInterval(() => { try { res.write('data: tick\n\n'); } catch (_) {} }, 6000);
                req.on('close', () => { clearInterval(hb); dashEvents.removeListener('update', onUpdate); });
                return;
            }

            if (p === '/api/send' && req.method === 'POST') {
                const body = await readBody(req);
                let payload = {};
                try { payload = JSON.parse(body); } catch (_) {}
                const jid = (payload.jid || '').trim();
                const text = (payload.text || '').trim();
                if (!jid || !text) return json(res, 400, { ok: false, error: 'jid and text are required' });
                const sock = global._waSocket;
                if (!sock?.user) return json(res, 503, { ok: false, error: 'Bot is not connected right now' });
                try {
                    const targetJid = jid.includes('@') ? jid : `${jid.replace(/\D/g, '')}@s.whatsapp.net`;
                    await sock.sendMessage(targetJid, { text });
                    recordChatMessage(null, {
                        key: { remoteJid: targetJid, fromMe: true, id: 'dash_' + Date.now() },
                        message: { conversation: text },
                        messageTimestamp: Math.floor(Date.now() / 1000),
                    });
                    return json(res, 200, { ok: true });
                } catch (e) {
                    return json(res, 500, { ok: false, error: e?.message || 'Send failed' });
                }
            }

            html(res, 404, '<h1>404</h1>');
        } catch (e) {
            try { json(res, 500, { ok: false, error: 'Internal error' }); } catch (_) {}
        }
    }).listen(PORT, process.env.LIAM_APP ? '127.0.0.1' : undefined, () => {
        console.log(`[SERVER] Dashboard listening on port ${PORT}`);
    });
}

// ── Suppress noise ──────────────────────────────────────────────
const IGNORED = ['Socket connection timeout','EKEYTYPE','item-not-found',
    'rate-overlimit','Connection Closed','Timed Out','Value not found','Bad MAC',
    'unexpected server response','write EPIPE','read ECONNRESET'];
process.on('uncaughtException', e => {
    const s = String(e?.message || e);
    if (!IGNORED.some(x => s.includes(x))) console.error('[CRASH] uncaughtException:', e);
    // Do NOT exit — keep the process alive for child instances
});
process.on('unhandledRejection', e => {
    const s = String(e?.message || e?.reason || e);
    if (!IGNORED.some(x => s.includes(x))) console.error('[CRASH] unhandledRejection:', e);
});
// ── Stay-alive guard ───────────────────────────────────────────
global._connected = false; global._lastOpen = Date.now();
const _memLimitMB = (() => {
    try { for (const p of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
        const v = fs.readFileSync(p, 'utf8').trim(); const n = Number(v) / 1048576;
        if (v && v !== 'max' && n > 32 && n < 65536) return n; } } catch (_) {}
    return Math.min(os.totalmem() / 1048576, 4096);
})();
global._trimCaches = () => {
    try { if (global._msgs) { let n = 0; for (const k of global._msgs.keys()) { global._msgs.delete(k); if (++n >= 1500) break; } } } catch (_) {}
    try { global._mediaCache && global._mediaCache.clear(); } catch (_) {}
    try { global.gc && global.gc(); } catch (_) {}
};
setInterval(() => {
    try {
        const rssMB = process.memoryUsage().rss / 1048576;
        if (process.send) { try { process.send({ type: 'HEARTBEAT', connected: !!global._connected, rssMB: Math.round(rssMB) }); } catch (_) {} }
        if (rssMB > _memLimitMB * 0.80) {                                   // getting close → free caches before the OS kills us
            global._trimCaches();
            console.log(`[GUARD] memory ${Math.round(rssMB)}MB of ${Math.round(_memLimitMB)}MB — caches trimmed`);
        }
        if (rssMB > _memLimitMB * 0.93) {                                   // still critical → clean restart beats a hard OOM kill
            console.log('[GUARD] memory critical — restarting cleanly'); setTimeout(() => process.exit(1), 500);
        }
        if (!global._connected && !global._hubOnly && Date.now() - global._lastOpen > 10 * 60 * 1000) {
            console.log('[GUARD] offline for 10 min — restarting'); setTimeout(() => process.exit(1), 500);
        }
    } catch (_) {}
}, 30000);
if ((process.env.LIAM_INSTANCE_ID || process.env.LIAM_HUB_USER) && process.on) process.on('disconnect', () => process.exit(0));   // sub-sessions die with their parent (no orphans)
const _ce = console.error;
console.error = (m, ...a) => { if (typeof m === 'string' && IGNORED.some(x => m.includes(x))) return; _ce(m, ...a); };

// ── Restart / reconnect guard — prevents cascading reconnects ───
// One reconnect attempt at a time; exponential back-off up to 30s
let _restartPending = false;
let _restartCount   = 0;
// Back-off: 5s, 9s, 14s, 21s … cap 120s — gentler for 50 simultaneous sessions
const _restartDelay = () => Math.min(5000 * Math.pow(1.5, _restartCount), 120000);

// ── Instance mode: child process spawned by .run uses its own session dir ─
const IS_CHILD   = !!process.env.LIAM_INSTANCE_ID;
const INST_ID    = process.env.LIAM_INSTANCE_ID || 'main';
// If running as a child instance, use the isolated session directory
// injected by bridge_run.js; otherwise default to sessions/main
const SESSION_BASE = process.env.LIAM_SESSION_DIR ||
    path.join(__dirname, 'sessions', IS_CHILD ? INST_ID : 'main');

// ── Runtime stats tracker ────────────────────────────────────────
const STATS = { cmdsProcessed: 0, messagesIn: 0, reconnects: 0, startTime: Date.now() };

// ── Dashboard live-update broadcaster (Server-Sent Events) ───────
// ── Desktop-app bridge: the app reads this status file (only when the bot is started by the app) ──
if (process.env.LIAM_APP) {
    const _sf = process.env.LIAM_APP_STATUS || path.join(__dirname, 'Resources', 'app-status.json');
    const _write = () => {
        try {
            const s = global._waSocket;
            const data = {
                ts: Date.now(), pid: process.pid, build: global._BUILD, connected: !!global._connected,
                number: global._linkedJid ? String(global._linkedJid).split('@')[0] : '',
                name: (s && s.user && s.user.name) || '', pairingCode: global._pairCode || null,
                uptime: Math.round(process.uptime()), rssMB: Math.round(process.memoryUsage().rss / 1048576),
                commands: STATS.cmdsProcessed, messages: STATS.messagesIn, reconnects: STATS.reconnects,
            };
            fs.mkdirSync(path.dirname(_sf), { recursive: true });
            fs.writeFileSync(_sf + '.tmp', JSON.stringify(data)); fs.renameSync(_sf + '.tmp', _sf);
        } catch (_) {}
    };
    setInterval(_write, 2000); _write();
}

const dashEvents = new (require('events'))();
dashEvents.setMaxListeners(100);
global._dashEvents = dashEvents;

// ── Dashboard chat history (shared across reconnects, persisted to disk) ──
// jid -> { jid, name, isGroup, messages: [{fromMe,sender,text,ts}], lastActivity, unread }
const chatHistory = new Map();
const CHAT_HISTORY_LIMIT = 100; // messages kept per chat
const CHAT_LIST_LIMIT    = 200; // chats kept total
const CHAT_FILE = require('path').join(process.env.LIAM_DATA || __dirname, process.env.LIAM_DATA ? '' : 'Resources', 'dashboard-chats.json');
(function loadChatHistory() {
    try {
        const raw = JSON.parse(fs.readFileSync(CHAT_FILE, 'utf8'));
        for (const c of raw) if (c && c.jid) chatHistory.set(c.jid, c);
    } catch (_) {}
})();
let _chatSaveT = null;
function saveChatHistory() {
    clearTimeout(_chatSaveT);
    _chatSaveT = setTimeout(() => {
        try { fs.writeFileSync(CHAT_FILE, JSON.stringify([...chatHistory.values()])); } catch (_) {}
    }, 2000);
}
function _extractText(msg) {
    if (!msg) return '';
    return msg.conversation
        || msg.extendedTextMessage?.text
        || msg.imageMessage?.caption
        || msg.videoMessage?.caption
        || (msg.imageMessage    ? '📷 Photo'    : '')
        || (msg.videoMessage    ? '🎥 Video'    : '')
        || (msg.audioMessage    ? '🎵 Audio'    : '')
        || (msg.stickerMessage  ? '🌟 Sticker'  : '')
        || (msg.documentMessage ? '📄 ' + (msg.documentMessage.fileName || 'Document') : '')
        || '';
}

// ── Group name resolver (cached — avoids hammering WhatsApp for metadata) ──
const groupNameCache = new Map(); // jid -> { name, ts }
async function resolveGroupName(jid, { force = false } = {}) {
    const hit = groupNameCache.get(jid);
    if (!force && hit && Date.now() - hit.ts < 30 * 60 * 1000) return hit.name;
    try {
        const sock = global._waSocket;
        const meta = sock ? await sock.groupMetadata(jid).catch(() => null) : null;
        const name = meta?.subject || hit?.name || jid.split('@')[0];
        groupNameCache.set(jid, { name, ts: Date.now() });
        return name;
    } catch (_) { return hit?.name || jid.split('@')[0]; }
}
global._resolveGroupName = resolveGroupName;

function ensureChat(jid) {
    let chat = chatHistory.get(jid);
    if (!chat) {
        chat = { jid, name: jid.split('@')[0], isGroup: jid.endsWith('@g.us'), messages: [], lastActivity: 0, unread: 0 };
        chatHistory.set(jid, chat);
    }
    return chat;
}

function recordChatMessage(m, mek) {
    const jid = mek.key?.remoteJid;
    if (!jid || jid === 'status@broadcast') return;
    const text = _extractText(mek.message);
    const chat = ensureChat(jid);
    if (chat.isGroup) {
        // Group name comes from group metadata, never from a member's pushName.
        if (chat.name === jid.split('@')[0]) resolveGroupName(jid).then(n => { chat.name = n; saveChatHistory(); try { dashEvents.emit('update'); } catch (_) {} });
    } else if (!mek.key.fromMe && mek.pushName) {
        chat.name = mek.pushName;
    }
    if (text) {
        chat.messages.push({
            fromMe: !!mek.key.fromMe,
            sender: mek.key.fromMe ? 'You' : (chat.isGroup ? (mek.pushName || 'Member') : (mek.pushName || chat.name)),
            text,
            ts: mek.messageTimestamp ? Number(mek.messageTimestamp) * 1000 : Date.now(),
        });
        if (chat.messages.length > CHAT_HISTORY_LIMIT) chat.messages.shift();
    }
    chat.lastActivity = Date.now();
    if (!mek.key.fromMe) chat.unread = (chat.unread || 0) + 1;
    if (chatHistory.size > CHAT_LIST_LIMIT) {
        let oldestJid = null, oldestTs = Infinity;
        for (const [j, c] of chatHistory) { if (c.lastActivity < oldestTs) { oldestTs = c.lastActivity; oldestJid = j; } }
        if (oldestJid) chatHistory.delete(oldestJid);
    }
    saveChatHistory();
    try { dashEvents.emit('update'); } catch (_) {}
}
global._chatHistory = chatHistory;
global._ensureChat  = ensureChat;
global._saveChatHistory = saveChatHistory;

// ── Presence tracking (online / typing / last seen) ───────────────────────
// Subscribed lazily — only for chats actually opened in the dashboard, same
// as the real WhatsApp app does, so we don't spam presence requests for
// every known chat on every reconnect.
const presenceMap = new Map();      // jid -> { state, lastSeen }
const presenceSubAt = new Map();    // jid -> ts of last subscribe
global._presenceMap = presenceMap;
function subscribePresence(jid) {
    const sock = global._waSocket;
    if (!sock || jid.endsWith('@g.us') || jid.endsWith('@broadcast')) return;
    const last = presenceSubAt.get(jid) || 0;
    if (Date.now() - last < 60000) return; // re-subscribe at most once/minute per chat
    presenceSubAt.set(jid, Date.now());
    sock.presenceSubscribe(jid).catch(() => {});
}
global._subscribePresence = subscribePresence;

// ── Timestamp helper ─────────────────────────────────────────────
const ts = () => chalk.hex('#636e72')(`[${new Date().toLocaleTimeString('en-US', { hour12: false })}]`);

// ── Banner ──────────────────────────────────────────────────────
const banner = () => {
    const W = 56;
    const line  = c => chalk.hex(c).bold;
    const cyan  = '#00d4ff';
    const purp  = '#a29bfe';
    const green = '#00b894';
    const div   = chalk.hex('#6c5ce7')('  ' + '═'.repeat(W));

    console.log('');
    console.log(line(cyan)('  ╔' + '═'.repeat(W) + '╗'));
    console.log(line(cyan)('  ║') + chalk.bgHex(cyan).black.bold('  👁️   L I A M   E Y E S   ✦   A l p h a   B o t   ') + chalk.black.bgHex(cyan)(' ') + line(cyan)('║'));
    console.log(line(cyan)('  ║') + chalk.hex(purp)('         👁️  Your Eyes in the WhatsApp World             ') + line(cyan)('║'));
    console.log(line(cyan)('  ║') + chalk.hex('#636e72')('  ' + '─'.repeat(W-2) + '  ') + line(cyan)('║'));
    console.log(line(cyan)('  ║') + chalk.hex('#74b9ff')(` ${'RUNTIME INFO'.padEnd(W)} `) + line(cyan)('║'));
    console.log(line(cyan)('  ║') + chalk.hex('#dfe6e9')(`  ⬡  Node   : ${process.version.padEnd(W - 14)} `) + line(cyan)('║'));
    console.log(line(cyan)('  ║') + chalk.hex('#dfe6e9')(`  ⬡  OS     : ${(os.platform() + ' ' + os.arch()).padEnd(W - 14)} `) + line(cyan)('║'));
    console.log(line(cyan)('  ║') + chalk.hex('#dfe6e9')(`  ⬡  RAM    : ${((os.totalmem()-os.freemem())/1024/1024).toFixed(0)}MB used / ${(os.totalmem()/1024/1024/1024).toFixed(1)}GB total`.padEnd(W - 2) + ' ') + line(cyan)('║'));
    console.log(line(cyan)('  ║') + chalk.hex('#dfe6e9')(`  ⬡  CPU    : ${os.cpus()[0].model.slice(0,35).padEnd(W - 14)} `) + line(cyan)('║'));
    console.log(line(cyan)('  ║') + chalk.hex('#636e72')('  ' + '─'.repeat(W-2) + '  ') + line(cyan)('║'));
    console.log(line(cyan)('  ╚' + '═'.repeat(W) + '╝'));
    console.log('');
    console.log(chalk.hex(green)('  ◈') + chalk.bold(' Pair Site : ') + chalk.hex('#74b9ff').underline('https://liam-scanner.onrender.com/pair'));
    console.log(chalk.hex(green)('  ◈') + chalk.bold(' Channel   : ') + chalk.hex('#74b9ff').underline('https://whatsapp.com/channel/0029VbBeZTc1t90aZjks9v2S'));
    console.log(chalk.hex(green)('  ◈') + chalk.bold(' Creator   : ') + chalk.hex('#fd79a8').bold('Liam'));
    console.log('');
    console.log(div);
    console.log('');
};

// ── Logger ───────────────────────────────────────────────────────
const L = {
    info:  m => console.log(ts() + chalk.hex('#00d4ff').bold(' ◆ INFO  ') + chalk.white(m)),
    ok:    m => console.log(ts() + chalk.hex('#00b894').bold(' ✔ OK    ') + chalk.greenBright(m)),
    warn:  m => console.log(ts() + chalk.hex('#fdcb6e').bold(' ⚠ WARN  ') + chalk.yellow(m)),
    err:   m => console.log(ts() + chalk.hex('#d63031').bold(' ✖ ERR   ') + chalk.red(m)),
    sys:   m => console.log(ts() + chalk.hex('#a29bfe').bold(' ◇ SYS   ') + chalk.hex('#dfe6e9')(m)),
    conn:  m => console.log(ts() + chalk.hex('#74b9ff').bold(' ⟳ CONN  ') + chalk.cyan(m)),
    msg:   (cmd, user, num) => {
        STATS.cmdsProcessed++;
        try { dashEvents.emit('update'); } catch (_) {}
        console.log(
            ts() +
            chalk.hex('#6c5ce7').bold(' ▶ CMD   ') +
            chalk.hex('#fdcb6e').bold(cmd.padEnd(16)) +
            chalk.hex('#00b894')('👤 ') + chalk.white(user.padEnd(14)) +
            chalk.hex('#636e72')('+' + num)
        );
    },
    event: m => console.log(ts() + chalk.hex('#fd79a8').bold(' ◉ EVENT ') + chalk.hex('#fab1a0')(m)),
    stat:  () => {
        const upSec = (Date.now() - STATS.startTime) / 1000;
        const upStr = `${~~(upSec/3600)}h ${~~(upSec%3600/60)}m ${~~(upSec%60)}s`;
        const mem   = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);
        console.log('');
        console.log(chalk.hex('#6c5ce7').bold('  ┌─ LIAM EYES STATS ──────────────────────────────'));
        console.log(chalk.hex('#a29bfe')(`  │  ⏱  Uptime       : ${upStr}`));
        console.log(chalk.hex('#a29bfe')(`  │  💬 Commands run  : ${STATS.cmdsProcessed}`));
        console.log(chalk.hex('#a29bfe')(`  │  📨 Messages seen : ${STATS.messagesIn}`));
        console.log(chalk.hex('#a29bfe')(`  │  🔄 Reconnects    : ${STATS.reconnects}`));
        console.log(chalk.hex('#a29bfe')(`  │  💾 RAM used      : ${mem}MB`));
        console.log(chalk.hex('#6c5ce7').bold('  └────────────────────────────────────────────────'));
        console.log('');
    },
    pair:  code => {
        console.log('');
        console.log(chalk.hex('#fdcb6e').bold('  ╔' + '═'.repeat(50) + '╗'));
        console.log(chalk.hex('#fdcb6e').bold('  ║') + chalk.bgHex('#fdcb6e').black.bold('   🔑  PAIRING CODE — ENTER THIS IN WHATSAPP      ') + chalk.hex('#fdcb6e').bold('║'));
        console.log(chalk.hex('#fdcb6e').bold('  ║') + '                                                  ' + chalk.hex('#fdcb6e').bold('║'));
        console.log(chalk.hex('#fdcb6e').bold('  ║') + chalk.white.bold(`       ★  ${code}  ★`.padEnd(50)) + chalk.hex('#fdcb6e').bold('║'));
        console.log(chalk.hex('#fdcb6e').bold('  ║') + '                                                  ' + chalk.hex('#fdcb6e').bold('║'));
        console.log(chalk.hex('#fdcb6e').bold('  ╚' + '═'.repeat(50) + '╝'));
        console.log('');
        console.log(chalk.hex('#55efc4').bold('  ➜  WhatsApp  →  Linked Devices  →  Link with Phone Number'));
        console.log('');
    },
    boot: async (steps) => {
        console.log(chalk.hex('#a29bfe').bold('  ◆ Booting LIAM EYES…'));
        for (const [label, delay_ms] of steps) {
            await sleep(delay_ms);
            console.log(chalk.hex('#00b894')('     ✔ ') + chalk.white(label));
        }
        console.log('');
    },
};

// Print periodic stats every 30 minutes
setInterval(L.stat, 30 * 60 * 1000);

const ask = t => new Promise(r => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(t, a => { r(a.trim()); rl.close(); });
});

// ── Main ────────────────────────────────────────────────────────

// ══════════════════════════════════════════════════════════════════════════════
// ── GitHub Fork + Star Gate ───────────────────────────────────────────────────
// Users MUST fork AND star the repo before the bot will start.
// ══════════════════════════════════════════════════════════════════════════════
const _ghCheck = async () => {
    const s = cfg();
    if (!s.githubGate) return; // gate disabled (dev/test mode)

    const username = (s.githubUsername || process.env.GITHUB_USERNAME || '').trim();
    if (!username) {
        console.log('');
        console.log(chalk.bgRed.white.bold('  ╔══════════════════════════════════════════════════════╗  '));
        console.log(chalk.bgRed.white.bold('  ║  🔐  GITHUB GATE — SETUP REQUIRED                   ║  '));
        console.log(chalk.bgRed.white.bold('  ╚══════════════════════════════════════════════════════╝  '));
        console.log('');
        console.log(chalk.yellow('  To deploy LIAM EYES you must:'));
        console.log(chalk.cyan(`  1. Fork  → https://github.com/${s.githubOwner}/${s.githubRepo}`));
        console.log(chalk.cyan(`  2. Star  → https://github.com/${s.githubOwner}/${s.githubRepo}`));
        console.log(chalk.yellow('  3. Set your GitHub username in settings.js → githubUsername'));
        console.log(chalk.yellow('     Or set env var: GITHUB_USERNAME=yourname'));
        console.log('');
        process.exit(1);
    }

    const owner = s.githubOwner || 'Dialmw';
    const repo  = s.githubRepo  || 'LIAM-EYES-';
    const hdrs  = { 'User-Agent': 'LIAM-EYES-Bot', Accept: 'application/vnd.github.v3+json' };

    let forked = false, starred = false;

    // ── Check fork: the user's forked repo will exist and have fork:true ──────
    try {
        const forkRes = await require('axios').get(
            `https://api.github.com/repos/${username}/${repo}`,
            { headers: hdrs, timeout: 10000 }
        );
        if (forkRes.data?.fork === true && forkRes.data?.parent?.full_name === `${owner}/${repo}`) {
            forked = true;
        }
    } catch (_) {}

    // ── Check star: scan first 3 pages of stargazers (300 users) ─────────────
    if (!starred) {
        for (let page = 1; page <= 3 && !starred; page++) {
            try {
                const sRes = await require('axios').get(
                    `https://api.github.com/repos/${owner}/${repo}/stargazers?per_page=100&page=${page}`,
                    { headers: { ...hdrs, Accept: 'application/vnd.github.v3.star+json' }, timeout: 10000 }
                );
                if (!sRes.data?.length) break;
                if (sRes.data.some(s => s?.user?.login?.toLowerCase() === username.toLowerCase())) {
                    starred = true;
                }
            } catch (_) { break; }
        }
    }

    if (!forked || !starred) {
        console.log('');
        console.log(chalk.bgRed.white.bold('  ╔══════════════════════════════════════════════════════╗  '));
        console.log(chalk.bgRed.white.bold('  ║  🔐  GITHUB GATE — REQUIREMENTS NOT MET             ║  '));
        console.log(chalk.bgRed.white.bold('  ╚══════════════════════════════════════════════════════╝  '));
        console.log('');
        console.log(chalk.white(`  GitHub Username: ${chalk.cyan(username)}`));
        console.log(chalk.white(`  Repository    : ${chalk.cyan(`https://github.com/${owner}/${repo}`)}`));
        console.log('');
        console.log(chalk.white(`  Fork  : ${forked  ? chalk.green('✅ Done') : chalk.red('❌ Required — Fork the repo first!')}`));
        console.log(chalk.white(`  Star  : ${starred ? chalk.green('✅ Done') : chalk.red('❌ Required — Star the repo first!')}`));
        console.log('');
        console.log(chalk.yellow(`  Complete both steps at: https://github.com/${owner}/${repo}`));
        console.log('');
        process.exit(1);
    }

    console.log(chalk.green(`  ✔ GitHub gate: @${username} — fork ✅  star ✅`));
};

// Expose logger globally for plugins
global._L = {
    ok:   m => console.log(`  ✔ ${m}`),
    warn: m => console.log(`  ⚠ ${m}`),
    err:  m => console.error(`  ✖ ${m}`),
    info: m => console.log(`  ℹ ${m}`),
};

const clientstart = async () => {
    // Only show banner for main bot (not child instances)
    if (!IS_CHILD) banner();
    if (!IS_CHILD) await _ghCheck();

    // ── Detect session source before boot display ──────────────
    const _envSid = process.env.SESSION_ID || process.env.LIAM_SESSION_ID || '';
    const _envNum = process.env.PAIR_NUMBER || process.env.PHONE_NUMBER || '';
    const _cfgSid = cfg().sessionId || '';
    const _hasCreds = require('fs').existsSync(path.join(SESSION_BASE, 'creds.json'));

    const _sessionSrc =
        _hasCreds                                          ? 'Sessions folder (creds.json)' :
        (_envSid && _envSid.startsWith('LIAM:~'))           ? 'SESSION_ID env var' :
        (_cfgSid && _cfgSid !== 'LIAM:~paste_your_session_id_here') ? 'settings.js sessionId' :
        _envNum                                            ? 'PAIR_NUMBER env var → will request code' :
        (process.stdin.isTTY)                              ? 'Interactive terminal (local)' :
        '⚠️  NOT SET — will show instructions';

    await L.boot([
        ['Loading configuration…',       80],
        ['Initialising plugin system…',  80],
        ['Preparing session manager…',   80],
        ['Session source: ' + _sessionSrc, 80],
        ['Connecting to WhatsApp…',       80],
    ]);

    const {
        default: makeWASocket,
        useMultiFileAuthState,
        fetchLatestBaileysVersion,
        DisconnectReason,
        makeCacheableSignalKeyStore,
        Browsers,
        delay,
        downloadContentFromMessage,
        downloadMediaMessage: bDownloadMedia,
        jidDecode,
        jidNormalizedUser,
    } = await import('@whiskeysockets/baileys');

    const sessionDir = SESSION_BASE;
    if (!fs.existsSync(sessionDir)) fs.mkdirSync(sessionDir, { recursive: true });

    // ── Restore from settings.js sessionId ──────────────────────
    const sid = cfg().sessionId;
    if (sid && sid.startsWith('LIAM:~') && sid !== 'LIAM:~paste_your_session_id_here') {
        const cp = path.join(sessionDir, 'creds.json');
        try {
            const decoded = Buffer.from(sid.replace(/^LIAM:~/, ''), 'base64').toString('utf8');
            JSON.parse(decoded); // validate JSON
            fs.writeFileSync(cp, decoded); // ALWAYS overwrite — ensures latest session is used
            L.ok('Session restored from settings.js');
        } catch (e) { L.warn('Session restore failed: ' + e.message); }
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
    const { version }          = await fetchLatestBaileysVersion();

    // ── SESSION MENU — shown only if NOT already registered ─────
    let pairNum    = null;
    let sessionStr = null;

    // ── CHILD INSTANCE: skip ALL session setup — creds pre-written by bridge_run ─
    // Child process env vars (LIAM_SESSION_DIR, LIAM_INSTANCE_ID) mean the
    // isolated creds.json was already placed in SESSION_BASE. Skip directly to
    // socket creation. Never use parent's SESSION_ID in a child.
    if (IS_CHILD) {
        if (!fs.existsSync(path.join(sessionDir, 'creds.json'))) {
            L.err(`[${INST_ID}] creds.json not found in session dir — aborting.`);
            process.exit(1);
        }
        // Fall through to socket creation below — no session setup needed
    } else if (!state.creds.registered) {
        // ═══════════════════════════════════════════════════════════════════
        //  PANEL-SAFE SESSION STARTUP
        //  Priority order:
        //  1. SESSION_ID env var  (set in panel environment variables)
        //  2. PAIR_NUMBER env var (set in panel → auto-request pairing code)
        //  3. settings.js sessionId (already restored above if present)
        //  4. Interactive terminal prompt (local dev only, non-panel)
        // ═══════════════════════════════════════════════════════════════════

        const envSid = process.env.SESSION_ID || process.env.LIAM_SESSION_ID || '';
        const envNum = process.env.PAIR_NUMBER || process.env.PHONE_NUMBER || '';

        if (envSid && envSid.startsWith('LIAM:~')) {
            // ── Env var: SESSION_ID ──────────────────────────────
            L.info('Session ID found in environment variable — restoring…');
            const cp = path.join(sessionDir, 'creds.json');
            try {
                fs.writeFileSync(cp, Buffer.from(envSid.replace(/^LIAM:~/, ''), 'base64'));
                L.ok('Session restored from SESSION_ID env var');
                return clientstart(); // restart to pick up new creds
            } catch (e) {
                L.err('Failed to restore session from env: ' + e.message);
                process.exit(1);
            }

        } else if (envNum) {
            // ── Env var: PAIR_NUMBER ─────────────────────────────
            pairNum = envNum.replace(/\D/g, '');
            if (!pairNum || pairNum.length < 7) {
                L.err('PAIR_NUMBER env var is invalid. Set a valid number with country code.');
                process.exit(1);
            }
            L.info('Pairing number from env var: +' + pairNum);

        } else if (process.stdin.isTTY) {
            // ── Interactive terminal (local dev) ─────────────────
            console.log('');
            console.log(chalk.hex('#00d4ff').bold('  ┌─────────────────────────────────────────────────────┐'));
            console.log(chalk.hex('#00d4ff').bold('  │') + chalk.bgHex('#00d4ff').black.bold('   🔐  SESSION SETUP — Choose an option              ') + chalk.hex('#00d4ff').bold(' │'));
            console.log(chalk.hex('#00d4ff').bold('  ├─────────────────────────────────────────────────────┤'));
            console.log(chalk.hex('#00d4ff').bold('  │') + chalk.hex('#74b9ff')('  ▣  1  › Enter phone number (get pairing code)      ') + chalk.hex('#00d4ff').bold(' │'));
            console.log(chalk.hex('#00d4ff').bold('  │') + chalk.hex('#a29bfe')('  ▣  2  › Paste Session ID  (skip pairing)           ') + chalk.hex('#00d4ff').bold(' │'));
            console.log(chalk.hex('#00d4ff').bold('  └─────────────────────────────────────────────────────┘'));
            console.log('');

            const choice = await ask(chalk.hex('#fdcb6e').bold('  ▣ Enter choice (1 or 2) ➜  '));

            if (choice === '2') {
                console.log('');
                console.log(chalk.hex('#a29bfe')('  Paste your LIAM:~ session ID below and press Enter:'));
                const raw = await ask(chalk.hex('#a29bfe').bold('  ▣ Session ID ➜  '));
                if (!raw || !raw.startsWith('LIAM:~')) {
                    L.err('Invalid session ID — must start with LIAM:~. Restart.');
                    process.exit(1);
                }
                const cp = path.join(sessionDir, 'creds.json');
                try {
                    fs.writeFileSync(cp, Buffer.from(raw.replace(/^LIAM:~/, ''), 'base64'));
                    L.ok('Session ID saved — connecting…');
                } catch (e) {
                    L.err('Failed to save session: ' + e.message);
                    process.exit(1);
                }
                return clientstart();
            } else {
                console.log('');
                console.log(chalk.hex('#00d4ff').bold('  ┌─ PHONE PAIRING ──────────────────────────────────────'));
                console.log(chalk.hex('#74b9ff')(  '  │  Enter your number with country code. No + or spaces.'));
                console.log(chalk.hex('#74b9ff')(  '  │  Examples: 254XXXXXXXXX   2348012345678   12025550000'));
                console.log(chalk.hex('#00d4ff').bold('  └────────────────────────────────────────────────────\n'));
                const n = await ask(chalk.hex('#fdcb6e').bold('  ▣ Phone Number ➜  '));
                pairNum = n.replace(/\D/g, '');
                if (!pairNum || pairNum.length < 7) { L.err('Invalid number. Restart.'); process.exit(1); }
                L.info('Starting socket for +' + pairNum + '…');
            }

        } else {
            // ── Non-TTY panel with no env vars — cannot continue ─
            // Child instances should NEVER reach here (they always have LIAM_SESSION_DIR set)
            if (IS_CHILD) {
                L.err(`[${INST_ID}] Child instance has no session — exiting.`);
                process.exit(1);
            }
            if (process.env.HUB !== '0' && !process.env.LIAM_HUB_USER && !process.env.LIAM_NO_SERVER) {
                L.info('No owner session set — running as the LIAM EYES app hub. Open  /app  on this server to pair a number.');
                global._hubOnly = true;
                return;
            }
            L.warn('');
            L.warn('╔═══════════════════════════════════════════════════════╗');
            L.warn('║  ⚠️  NO SESSION CONFIGURED — BOT CANNOT START        ║');
            L.warn('╠═══════════════════════════════════════════════════════╣');
            L.warn('║  You must set one of these in your panel:            ║');
            L.warn('║                                                       ║');
            L.warn('║  Option A — Set environment variable:                ║');
            L.warn('║    SESSION_ID = LIAM:~your_session_id_here            ║');
            L.warn('║                                                       ║');
            L.warn('║  Option B — Edit settings.js:                        ║');
            L.warn('║    sessionId: "LIAM:~your_session_id_here"            ║');
            L.warn('║                                                       ║');
            L.warn('║  Option C — Set phone number to pair:                ║');
            L.warn('║    PAIR_NUMBER = 254712345678                        ║');
            L.warn('║                                                       ║');
            L.warn('║  Get a Session ID: https://liam-scanner.onrender.com  ║');
            L.warn('╚═══════════════════════════════════════════════════════╝');
            L.warn('');
            // Wait 60s then exit — panel will restart after this.
            // Use exit(1) so Render/pm2 treat it as a crash and restart automatically.
            await sleep(60000);
            process.exit(1);
        }
    } // end else if (!state.creds.registered)

    // ── Socket ──────────────────────────────────────────────────
    const sock = makeWASocket({
        version,
        auth: {
            creds: state.creds,
            keys:  makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
        },
        logger:                         pino({ level: 'silent' }),
        printQRInTerminal:              false,
        browser:                        Browsers.macOS('Safari'),
        syncFullHistory:                false,
        generateHighQualityLinkPreview: false,
        // ── Stability tuning for 50+ sessions ──────────────────────────────
        connectTimeoutMs:               60000,   // was 30s — more time for slow links
        keepAliveIntervalMs:            25000,   // was 10s — less noise on server
        defaultQueryTimeoutMs:          20000,   // was 5s — avoid spurious timeouts
        retryRequestDelayMs:            250,     // was 50ms — reduce burst retries
        maxMsgRetryCount:               5,       // cap message retry storms
        fireInitQueries:                true,    // ensure session fully hydrated
        emitOwnEvents:                  true,    // consistent event stream
        markOnlineOnConnect:            false,   // avoids presence storms on mass connect
        transactionOpts:                { maxCommitRetries: 10, delayBetweenTriesMs: 3000 },
        getMessage:                     async (key) => msgs.get(`${key.remoteJid}:${key.id}`)?.message || undefined,
    });
    MEDIA.installChannelBranding(sock, cfg);

    // ── Store ───────────────────────────────────────────────────
    const msgs       = new Map();
    global._msgs     = msgs;
    const nameCache  = new Map(); // senderNum → pushName for anti-delete
    const mediaCache = new Map(); // msgKey → Buffer (pre-downloaded media for anti-delete)
    global._mediaCache = mediaCache;
    const loadMessage = async (jid, id) => msgs.get(`${jid}:${id}`) || null;

    // Expose the live socket + name cache globally so the dashboard server
    // (set up before this function ever runs) and keepalive.js can reach the
    // *current* socket even across reconnects (this function re-runs on every
    // reconnect and re-assigns these each time).
    global._waSocket   = sock;
    global._nameCache  = nameCache;

    // ── LID → real phone number resolver (anti-delete, view-once, status) ──
    // toPN() returns the phone number digits, or '' when the number can't be resolved.
    // It NEVER returns a raw LID — callers show the saved name instead when it's ''.
    const lidMap = new Map();                       // lid digits → phone digits
    global._lidMap = lidMap;
    const _dg = j => String(j || '').split('@')[0].split(':')[0];
    const learnLid = (a, b) => {
        for (const [x, y] of [[a, b], [b, a]])
            if (typeof x === 'string' && typeof y === 'string' && x.endsWith('@lid') && y.endsWith('@s.whatsapp.net'))
                lidMap.set(_dg(x), _dg(y));
    };
    const learnGroup = meta => {
        for (const p of meta?.participants || []) {
            const ids = [p.id, p.lid, p.jid, p.phoneNumber].filter(x => typeof x === 'string');
            const lid = ids.find(x => x.endsWith('@lid'));
            const pn  = ids.find(x => x.endsWith('@s.whatsapp.net'));
            if (lid && pn) lidMap.set(_dg(lid), _dg(pn));
        }
    };
    const _grpSeen = new Map();
    const toPN = async (jid, alt, chat) => {
        if (!jid) return '';
        if (jid.endsWith('@s.whatsapp.net')) return _dg(jid);
        if (alt && alt.endsWith('@s.whatsapp.net')) { learnLid(jid, alt); return _dg(alt); }
        if (!jid.endsWith('@lid')) return '';
        const hit = lidMap.get(_dg(jid));
        if (hit) return hit;
        try {
            const pn = await sock.signalRepository?.lidMapping?.getPNForLID?.(jid);
            if (pn) { lidMap.set(_dg(jid), _dg(pn)); return _dg(pn); }
        } catch (_) {}
        if (chat && chat.endsWith('@g.us') && Date.now() - (_grpSeen.get(chat) || 0) > 10 * 60 * 1000) {
            _grpSeen.set(chat, Date.now());
            try { learnGroup(await sock.groupMetadata(chat)); } catch (_) {}
            if (lidMap.get(_dg(jid))) return lidMap.get(_dg(jid));
        }
        return '';
    };
    // "Name (+number)", "+number", "Name" — never an ID
    const whoIs = (name, num) => name && num ? `${name} (+${num})` : num ? `+${num}` : (name || 'Unknown contact');
    global._toPN = toPN;
    global._learnGroup = learnGroup;
    global._whoIs = whoIs;

    // ── Contact collector: real saved contacts + people who chat the bot in DM ──
    // (used for status posting — group strangers are NOT added)
    const contactSet = new Set();
    const CONTACT_FILE = require('path').join(process.env.LIAM_DATA || __dirname, 'contacts-cache.json');
    try { for (const j of JSON.parse(fs.readFileSync(CONTACT_FILE, 'utf8'))) contactSet.add(j); } catch (_) {}
    let _cSave = null;
    const addContact = jid => {
        if (typeof jid !== 'string' || !jid.endsWith('@s.whatsapp.net')) return;
        const pn = jidNormalizedUser(jid);
        if (/^(0|status)/.test(pn) || contactSet.has(pn)) return;
        contactSet.add(pn);
        clearTimeout(_cSave);
        _cSave = setTimeout(() => { try { fs.writeFileSync(CONTACT_FILE, JSON.stringify([...contactSet])); } catch (_) {} }, 5000);
    };
    global._addContact = addContact;
    global._statusRecipients = () => [...contactSet];
    try { Object.defineProperty(global, '_waContacts', { get: () => [...contactSet], configurable: true }); } catch (_) {}
    const _onContacts = list => { for (const c of list || []) { learnLid(c.id, c.phoneNumber); learnLid(c.lid, c.id); addContact(c.id); addContact(c.phoneNumber); } };
    try {
        sock.ev.on('lid-mapping.update', u => { try { learnLid(u?.lid, u?.pn); } catch (_) {} });
        sock.ev.on('contacts.upsert', _onContacts);
        sock.ev.on('contacts.update', _onContacts);
        sock.ev.on('messaging-history.set', h => { try { _onContacts(h?.contacts); if (h?.lidPnMappings) for (const x of h.lidPnMappings) learnLid(x.lid, x.pn); } catch (_) {} });

        // ── Backfill the dashboard's chat list from WhatsApp's own sync ──
        // Fires on every connect (not just first login) with the phone's real
        // chat list — this is what makes the panel show ALL chats/groups,
        // not just the ones the bot has seen traffic for since it started.
        sock.ev.on('messaging-history.set', h => {
            try {
                for (const c of h?.chats || []) {
                    if (!c?.id || c.id === 'status@broadcast') continue;
                    const chat = global._ensureChat(c.id);
                    const ts = c.conversationTimestamp ? Number(c.conversationTimestamp) * 1000 : 0;
                    if (ts > chat.lastActivity) chat.lastActivity = ts;
                    if (typeof c.unreadCount === 'number') chat.unread = Math.max(0, c.unreadCount);
                    if (chat.isGroup) {
                        if (chat.name === c.id.split('@')[0]) global._resolveGroupName(c.id).then(n => { chat.name = n; });
                    } else if (c.name && chat.name === c.id.split('@')[0]) {
                        chat.name = c.name;
                    }
                }
                global._saveChatHistory();
                try { dashEvents.emit('update'); } catch (_) {}
            } catch (_) {}
        });
        sock.ev.on('chats.upsert', list => {
            try {
                for (const c of list || []) {
                    if (!c?.id) continue;
                    const chat = global._ensureChat(c.id);
                    if (chat.isGroup && chat.name === c.id.split('@')[0]) global._resolveGroupName(c.id).then(n => { chat.name = n; });
                }
                global._saveChatHistory();
            } catch (_) {}
        });
        sock.ev.on('groups.update', list => {
            try { for (const g of list || []) if (g?.id) global._resolveGroupName(g.id, { force: true }).then(n => { const c = global._ensureChat(g.id); c.name = n; global._saveChatHistory(); try { dashEvents.emit('update'); } catch (_) {} }); } catch (_) {}
        });

        // ── Presence (online / typing / last seen) for chats open in the dashboard ──
        sock.ev.on('presence.update', ({ id, presences }) => {
            try {
                const p = presences?.[id] || Object.values(presences || {})[0];
                if (!p) return;
                const prev = global._presenceMap.get(id) || {};
                global._presenceMap.set(id, {
                    state: p.lastKnownPresence || prev.state || 'unavailable',
                    lastSeen: p.lastSeen ? Number(p.lastSeen) * 1000 : prev.lastSeen || null,
                });
                try { dashEvents.emit('update'); } catch (_) {}
            } catch (_) {}
        });
    } catch (_) {}

    // Set this IMMEDIATELY (not at the end of clientstart) — WhatsApp can
    // deliver messages the instant the socket exists, and messages.upsert
    // checks sock.public on every message. Setting it late meant real
    // incoming messages got silently dropped during that startup window.
    sock.public = cfg().status?.public ?? true;

    // Helper — download & cache media for anti-delete
    const preCacheMedia = async (mek) => {
        const inner = mek.message?.ephemeralMessage?.message || mek.message?.viewOnceMessage?.message || mek.message?.viewOnceMessageV2?.message || mek.message || {};
        const msgType = ['imageMessage','videoMessage','audioMessage','stickerMessage'].find(k => inner[k]);
        if (!msgType) return;
        if ((inner[msgType].fileLength || 0) > 3 * 1048576) return;          // never hold big files in RAM
        const cacheKey = `${mek.key.remoteJid}:${mek.key.id}`;
        if (mediaCache.has(cacheKey)) return; // already cached
        try {
            const buf = await sock.downloadMediaMessage(mek).catch(() => null);
            if (buf && buf.length <= 3 * 1048576) mediaCache.set(cacheKey, { buf, type: msgType });
            // keep at most 40 items / ~40 MB so small hosts don't run out of memory
            let total = 0; for (const v of mediaCache.values()) total += v.buf.length;
            while (mediaCache.size > 30 || total > 24 * 1048576) {
                const firstKey = mediaCache.keys().next().value;
                total -= mediaCache.get(firstKey)?.buf?.length || 0;
                mediaCache.delete(firstKey);
            }
        } catch (_) {}
    };

    // ── creds.update — register BEFORE requestPairingCode ───────
    let credsWritten = false;
    sock.ev.on('creds.update', async () => {
        await saveCreds();
        credsWritten = true;
    });

    // ── Request pairing code AFTER events registered ─────────
    if (pairNum && !state.creds.registered) {
        await delay(1500);
        try {
            const code = await sock.requestPairingCode(pairNum);
            global._pairCode = code?.match(/.{1,4}/g)?.join('-') || code;
            L.pair(global._pairCode);
        } catch (e) { L.err('Pairing code failed: ' + e.message); }
    }

    // ── Connection ──────────────────────────────────────────────
    sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {

        if (connection === 'connecting') {
            L.conn('Establishing secure connection to WhatsApp servers…');
        }

        if (connection === 'open') {
            _restartCount = 0; // reset backoff counter on successful connect
            global._connected = true; global._lastOpen = Date.now(); global._pairCode = null;
            if (!global._probeStarted) {
                global._probeStarted = true; let bad = 0;
                setInterval(async () => {
                    const s = global._waSocket;
                    if (!s || !s.user || !global._connected) { bad = 0; return; }
                    try {
                        await Promise.race([s.fetchPrivacySettings(true), new Promise((_, r) => setTimeout(() => r(new Error('no reply from WhatsApp')), 30000))]);
                        bad = 0;
                    } catch (e) {
                        bad++; console.log(`[GUARD] connection probe failed (${bad}/3): ${e && e.message || e}`);
                        if (bad >= 3) { console.log('[GUARD] connection is dead — restarting the bot'); setTimeout(() => process.exit(1), 300); }
                    }
                }, 3 * 60 * 1000);
            }
            if (!IS_CHILD && !global._restoredOnce && global._restoreInstances) { global._restoredOnce = true; setTimeout(() => global._restoreInstances(), 8000); }
            try { dashEvents.emit('update'); } catch (_) {}
            const rawNum = (sock.user?.id || '').replace(/:\d+@.*/, '');
            const jid    = rawNum + '@s.whatsapp.net';
            // Store linked number globally — used by antidelete and other features
            global._linkedJid = jid;
            global._linkedNum = rawNum;
            const name   = sock.user?.name || 'User';
            const mem    = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1);

            // ── If this is a child instance, report success to parent ──
            if (IS_CHILD && process.send) {
                process.send({ type: 'CONNECTED', number: rawNum, instanceId: INST_ID });
            }

            console.log('');
            console.log(chalk.hex('#00b894').bold('  ╔' + '═'.repeat(52) + '╗'));
            console.log(chalk.hex('#00b894').bold('  ║') + chalk.bgHex('#00b894').black.bold('   ✅   LIAM EYES IS NOW ONLINE                        ') + chalk.hex('#00b894').bold('║'));
            console.log(chalk.hex('#00b894').bold('  ║') + chalk.hex('#dfe6e9')(`     👤  ${name.padEnd(20)}  📱 +${rawNum}`.padEnd(54)) + chalk.hex('#00b894').bold('║'));
            console.log(chalk.hex('#00b894').bold('  ║') + chalk.hex('#dfe6e9')(`     💾  RAM: ${mem}MB         🔰 Mode: ${cfg().status?.public ? 'Public' : 'Private'}`.padEnd(54)) + chalk.hex('#00b894').bold('║'));
            console.log(chalk.hex('#00b894').bold('  ╚' + '═'.repeat(52) + '╝'));
            console.log('');

            try { await sock.newsletterFollow(cfg().autoJoinChannel); } catch (_) {}
            try { await sock.__channelBrand?.resolve(); } catch (_) {}

            // ── Send session ID after pairing ──────────────────
            if (pairNum) {
                let waited = 0;
                while (!credsWritten && waited < 15000) { await sleep(200); waited += 200; }
                await sleep(500);

                const cp = path.join(sessionDir, 'creds.json');
                let raw = null;
                for (let i = 0; i < 20; i++) {
                    try {
                        if (fs.existsSync(cp)) {
                            const b = fs.readFileSync(cp);
                            if (b.length > 50) { raw = b; break; }
                        }
                    } catch (_) {}
                    await sleep(300);
                }

                if (raw) {
                    const sessionId = 'LIAM:~' + Buffer.from(raw).toString('base64');

                    // ── Backup before sending (in case WhatsApp DM fails) ──
                    const bDir = path.join('./sessions/backup');
                    if (!fs.existsSync(bDir)) fs.mkdirSync(bDir, { recursive: true });
                    const bId  = 'startup_' + rawNum + '_' + Date.now();
                    try { fs.writeFileSync(path.join(bDir, bId + '.json'), JSON.stringify({ sid: sessionId, num: rawNum, ts: Date.now() })); } catch(_) {}
                    L.ok('Session backed up → sessions/backup/' + bId + '.json');

                    L.ok('Sending session ID to +' + rawNum);
                    try {
                        await sock.sendMessage(jid, { text: sessionId });
                        await sleep(600);
                        await sock.sendMessage(jid, {
                            text:
                                `╔════════════════════════════════╗\n` +
                                `║  👁️ *𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒* — Session Ready  ║\n` +
                                `╚════════════════════════════════╝\n\n` +
                                `✅ Session ID sent above ↑ — copy it!\n` +
                                `⚠️ *Never share it with anyone*\n\n` +
                                `📌 *Steps:*\n` +
                                `1️⃣ Copy the LIAM:~ text above\n` +
                                `2️⃣ Open \`settings.js\`\n` +
                                `3️⃣ Paste into \`sessionId: "..."\`\n` +
                                `4️⃣ Restart — \`npm start\`\n\n` +
                                `👁️ _Your Eyes in the WhatsApp World_`,
                            contextInfo: { externalAdReply: {
                                title: '𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 — Alpha',
                                body: '👁️ Your Eyes in the WhatsApp World',
                                thumbnailUrl: cfg().thumbUrl,
                                sourceUrl: cfg().autoJoinChannel,
                                mediaType: 1,
                            }}
                        });
                        L.ok('Session ID sent ✅');
                    } catch (e) { L.err('Session send failed: ' + e.message); }
                } else {
                    L.err('creds.json not found — session ID not sent');
                }
                pairNum = null;
            }

            // Online notification
            sock.sendMessage(jid, {
                text: `👁️ *𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒* is Online!\n\n> 👤 ${name}\n> 🌍 ${cfg().status?.public ? 'Public' : 'Private'} mode\n> 💬 _Your Eyes in the WhatsApp World_\n\n📡 ${cfg().autoJoinChannel}`,
                contextInfo: { externalAdReply: {
                    title: '𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒 — Alpha',
                    body: '👁️ Your Eyes in the WhatsApp World',
                    thumbnailUrl: cfg().thumbUrl,
                    sourceUrl: cfg().autoJoinChannel,
                    mediaType: 1,
                }}
            }).catch(() => {});
        }

        if (connection === 'close') {
            const code = lastDisconnect?.error?.output?.statusCode;
            STATS.reconnects++;
            try { dashEvents.emit('update'); } catch (_) {}

            // ── Fatal codes — session is dead, do not reconnect ──────────────
            global._connected = false;
            // Only a real logout is permanent. "Replaced" / "bad session" are retried slowly — the bot never gives up.
            if (code === DisconnectReason.loggedOut) {
                L.err(`Logged out (401). Delete ${SESSION_BASE}/ and re-pair.`);
                process.exit(3);          // the supervisor waits longer before retrying this one
                return;
            }
            const _slow = code === DisconnectReason.connectionReplaced || code === DisconnectReason.badSession;
            if (_slow) L.warn(`Session conflict (code ${code}) — another process may be using this session. Retrying slowly; the bot will not stop.`);

            L.err(`Disconnected — code ${code} (reconnect #${STATS.reconnects})`);

            // ── Restart guard: only one reconnect attempt at a time ──────────
            if (_restartPending) {
                L.warn('Reconnect already scheduled — skipping duplicate.');
                return;
            }
            _restartPending = true;
            _restartCount++;
            const delay_ms = _slow ? Math.min(45000 + _restartCount * 20000, 300000) : _restartDelay();
            L.warn(`Reconnecting in ${(delay_ms/1000).toFixed(1)}s… (attempt #${_restartCount})`);

            setTimeout(() => {
                _restartPending = false;
                // ── Clean up old socket before spawning new one ──────────────
                try { sock.ev.removeAllListeners(); } catch (_) {}
                try { sock.ws?.close(); } catch (_) {}
                try { sock.end(undefined); } catch (_) {}

                // Hard restart after 15 consecutive failures (child exits; parent pm2/render restarts)
                if (_restartCount > 15 && !_slow) {
                    L.warn('15 consecutive reconnect failures — hard restart');
                    process.exit(1);
                }
                clientstart().catch(e => {
                    L.err('clientstart threw: ' + (e?.message || e));
                    setTimeout(() => process.exit(1), 1000);
                });
            }, delay_ms);
        }
    });

    // ── Status auto-view / auto-react (processes EVERY status in the batch) ──
    const _statusSeen = new Set();
    const _sl = ms => new Promise(r => setTimeout(r, ms));
    sock.ev.on('messages.upsert', async ({ messages }) => {
        for (const mek of messages || []) {
            try {
                if (mek?.key?.remoteJid !== 'status@broadcast' || mek.key.fromMe) continue;
                const f = cfg().features || {};
                if (!f.autoreactstatus && !f.autoviewstatus) continue;
                const rawPoster = mek.key.participant || mek.key.participantAlt || mek.participant;
                if (!rawPoster) { console.log('[STATUS] skip — poster JID unresolved'); continue; }
                learnLid(mek.key.participant, mek.key.participantAlt);
                const poster  = jidNormalizedUser(rawPoster);                       // strips ":device"
                const myIds   = [sock.user?.id, sock.user?.lid].filter(Boolean).map(jidNormalizedUser);
                if (myIds.includes(poster)) continue;                               // never react to my own status
                const dedupe = `${mek.key.id}:${poster}`;
                if (_statusSeen.has(dedupe)) continue;
                _statusSeen.add(dedupe);
                if (_statusSeen.size > 500) _statusSeen.clear();

                await sock.readMessages([{ ...mek.key, participant: rawPoster }]).catch(() => {});
                if (!f.autoreactstatus) continue;

                const pool  = cfg().statusReactEmojis || ['😍','🔥','💯','😘','🤩','❤️','👀','✨','🎯'];
                const emoji = pool[Math.floor(Math.random() * pool.length)];
                const pn    = poster.endsWith('@lid') ? (await toPN(poster, mek.key.participantAlt)) || null : null;
                const ids   = [...new Set([
                    poster, mek.key.participantAlt && jidNormalizedUser(mek.key.participantAlt),
                    pn && `${pn}@s.whatsapp.net`, ...myIds,
                ].filter(Boolean))];
                const rKey = { remoteJid: 'status@broadcast', id: mek.key.id, fromMe: false, participant: poster };

                await _sl(1500 + Math.floor(Math.random() * 1000));                 // let the "viewed" receipt land first
                const tryOnce = async (label, fn) => {
                    for (let attempt = 1; attempt <= 2; attempt++) {
                        try {
                            const sent = await fn();
                            console.log(`[STATUS] ✔ ${label}: reacted ${emoji} to +${pn || _dg(poster)} (msg ${sent?.key?.id || '?'})`);
                            return true;
                        } catch (err) {
                            console.log(`[STATUS] ✗ ${label} attempt ${attempt} failed for ${poster}: ${err?.message || err}`);
                            await _sl(1200 * attempt);
                        }
                    }
                    return false;
                };
                const mode = String(cfg().statusReactMode || 'react').toLowerCase();      // 'react' | 'reply' | 'both'
                const pnJid = pn ? `${pn}@s.whatsapp.net` : (poster.endsWith('@s.whatsapp.net') ? poster : null);
                if (mode === 'react' || mode === 'both') {
                    // 1) straight to the poster (how WhatsApp itself delivers a status reaction)
                    await tryOnce('direct', () => sock.sendMessage(poster, { react: { text: emoji, key: rKey } }));
                    // 2) same thing addressed by phone number (for people WhatsApp shows as a hidden ID)
                    if (pnJid && pnJid !== poster)
                        await tryOnce('direct-number', () => sock.sendMessage(pnJid, { react: { text: emoji, key: { ...rKey, participant: pnJid } } }));
                    // 3) the classic broadcast route with the untouched key
                    await tryOnce('broadcast', () => sock.sendMessage('status@broadcast',
                        { react: { text: emoji, key: mek.key } }, { statusJidList: ids }));
                }
                if (mode === 'reply' || mode === 'both')                 // always-works fallback: an emoji reply to the status
                    await tryOnce('reply', () => sock.sendMessage(pnJid || poster, { text: emoji }, { quoted: mek }));
            } catch (e) { console.log('[STATUS] handler error:', e?.message || e); }
        }
    });

    // Some Baileys builds deliver "delete for everyone" as a protocol message in upsert — route it to the anti-delete handler
    sock.ev.on('messages.upsert', ({ messages }) => {
        for (const mek of messages || []) {
            const pm = mek?.message?.protocolMessage;
            if (pm && pm.type === 0 && pm.key?.id) {
                const k = { ...pm.key, remoteJid: pm.key.remoteJid || mek.key.remoteJid, participant: pm.key.participant || mek.key.participant, participantAlt: mek.key.participantAlt, remoteJidAlt: mek.key.remoteJidAlt };
                try { sock.ev.emit('messages.update', [{ key: k, update: { messageStubType: 1 } }]); } catch (_) {}
            }
        }
    });

    // ── Anti View-Once: forward every view-once photo/video/voice to the owner's number ──
    const _fwdSeen = new Set();
    const sendMediaToOwner = async (msgObj, key, tag, fromJid, fromAlt, chatJid) => {
        const ownerNum = String(cfg().owner || '').replace(/[^0-9]/g, '');
        const owner = ownerNum ? `${ownerNum}@s.whatsapp.net` : (global._linkedJid || (sock.user?.id ? jidNormalizedUser(sock.user.id) : null));
        if (!owner) { console.log('[VV] no owner number known — cannot forward'); return; }
        const mm  = msgObj;
        const typ = Object.keys(mm).find(k => /^(image|video|audio)Message$/.test(k));
        if (!typ) return;
        const buf = await sock.downloadMediaMessage(key ? { key, message: mm } : { message: mm });
        const num = await toPN(fromJid, fromAlt, chatJid);
        const nm  = nameCache.get(_dg(fromJid)) || nameCache.get(num) || '';
        const cap = `👁️ *${tag}*\n\n👤 *From:* ${whoIs(nm, num)}\n🕐 ${new Date().toLocaleString('en-GB', { timeZone: cfg().settings?.timezone || 'Africa/Nairobi' })}` +
                    (mm[typ].caption ? `\n\n💬 ${mm[typ].caption}` : '') + `\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`;
        if (typ === 'imageMessage') await sock.sendMessage(owner, { image: buf, caption: cap });
        else if (typ === 'videoMessage') await sock.sendMessage(owner, { video: buf, caption: cap });
        else { await sock.sendMessage(owner, { text: cap }); await sock.sendMessage(owner, { audio: buf, mimetype: 'audio/mp4', ptt: !!mm[typ].ptt }); }
    };
    global._sendMediaToOwner = sendMediaToOwner;
    sock.ev.on('messages.upsert', async ({ messages }) => {
        for (const mek of messages || []) {
            try {
                if (!mek?.message || mek.key.remoteJid === 'status@broadcast') continue;
                const f = cfg().features || {};
                const vo = mek.message.viewOnceMessageV2?.message || mek.message.viewOnceMessage?.message ||
                           mek.message.viewOnceMessageV2Extension?.message;
                const inner = vo || mek.message;
                const typ = Object.keys(inner).find(k => /^(image|video|audio)Message$/.test(k));

                // (a) automatic: someone sends a view-once → owner gets a copy
                if (f.antiviewonce && typ && !mek.key.fromMe && (vo || inner[typ]?.viewOnce)) {
                    const id = `${mek.key.remoteJid}:${mek.key.id}`;
                    if (_fwdSeen.has(id)) continue;
                    _fwdSeen.add(id); if (_fwdSeen.size > 300) _fwdSeen.clear();
                    console.log(`[VV] view-once ${typ} from ${mek.key.participant || mek.key.remoteJid} — forwarding to owner`);
                    await sendMediaToOwner(inner, mek.key, 'VIEW-ONCE CAUGHT',
                        mek.key.participant || mek.key.remoteJid, mek.key.participantAlt || mek.key.remoteJidAlt, mek.key.remoteJid)
                        .catch(e => console.log('[VV] auto-forward failed:', e.message));
                    continue;
                }

                // (b) manual: owner replies to a view-once with just 👁️ (or 👀)
                const body = (mek.message.conversation || mek.message.extendedTextMessage?.text || '').trim();
                const ctx  = mek.message.extendedTextMessage?.contextInfo;
                if (mek.key.fromMe && /^(👁️?|👀)$/.test(body) && ctx?.quotedMessage) {
                    const q = ctx.quotedMessage;
                    await sendMediaToOwner(q, null, 'VIEW-ONCE SAVED', ctx.participant || mek.key.remoteJid, ctx.participantAlt, mek.key.remoteJid)
                        .then(() => sock.sendMessage(mek.key.remoteJid, { react: { text: '✅', key: mek.key } }))
                        .catch(e => console.log('[VV] manual save failed:', e.message));
                }
            } catch (e) { console.log('[VV] handler error:', e?.message || e); }
        }
    });

    // ── Cache EVERY message in a batch (the main handler only sees messages[0]) + collect stickers ──
    sock.ev.on('messages.upsert', ({ messages, type }) => {
        for (const mek of messages || []) {
            try {
                if (!mek?.key?.id || !mek.key.remoteJid || !mek.message) continue;
                if (mek.key.remoteJid === 'status@broadcast') continue;           // statuses have their own cache
                const k1 = `${mek.key.remoteJid}:${mek.key.id}`;
                if (msgs.has(k1)) continue;
                msgs.set(k1, mek);
                if (mek.key.remoteJidAlt) msgs.set(`${mek.key.remoteJidAlt}:${mek.key.id}`, mek);   // PN/LID twin of the same chat
                learnLid(mek.key.remoteJid, mek.key.remoteJidAlt);
                learnLid(mek.key.participant, mek.key.participantAlt);
                if (mek.pushName) {
                    const sNum = _dg(mek.key.participant || mek.key.remoteJid || '');
                    if (sNum) nameCache.set(sNum, mek.pushName);
                    if (mek.key.remoteJidAlt && !mek.key.participant) nameCache.set(_dg(mek.key.remoteJidAlt), mek.pushName);
                }
                if (!mek.key.fromMe && !mek.key.remoteJid.endsWith('@g.us')) { addContact(mek.key.remoteJid); addContact(mek.key.remoteJidAlt); }
                const f = cfg().features || {};
                if (f.antidelete || cfg().antiDelete) preCacheMedia(mek).catch(() => {});

                // 🎴 Sticker park: save every sticker others send (.take on)
                if (f.stickerCollect && !mek.key.fromMe && type === 'notify' && global._parkSave) {
                    const mm = mek.message.ephemeralMessage?.message || mek.message.viewOnceMessage?.message || mek.message;
                    if (mm.stickerMessage) {
                        sock.downloadMediaMessage({ key: mek.key, message: mek.message })
                            .then(buf => { if (buf && global._parkSave(buf)) console.log('[PARK] 🎴 sticker saved'); })
                            .catch(e => console.log('[PARK] could not save sticker:', e?.message || e));
                    }
                }
                // keep memory small: drop the oldest 600 once past 3000
                if (msgs.size > 3000) { let n = 0; for (const key of msgs.keys()) { msgs.delete(key); if (++n >= 600) break; } }
            } catch (_) {}
        }
    });

    // ── Messages ─────────────────────────────────────────────────
    const _mainHandler = async ({ messages, type }) => {
        try {
            STATS.messagesIn++;
            const mek = messages[0];
            // Allow status broadcasts through even without message body
            if (!mek?.message && mek.key?.remoteJid !== 'status@broadcast') return;

            if (mek.message && Object.keys(mek.message)[0] === 'ephemeralMessage')
                mek.message = mek.message.ephemeralMessage.message;

            if (mek.key?.remoteJid && mek.key?.id) {
                msgs.set(`${mek.key.remoteJid}:${mek.key.id}`, mek);
                learnLid(mek.key.remoteJid, mek.key.remoteJidAlt);
                learnLid(mek.key.participant, mek.key.participantAlt);
                if (!mek.key.fromMe && mek.key.remoteJid && !mek.key.remoteJid.endsWith('@g.us') && mek.key.remoteJid !== 'status@broadcast') {
                    addContact(mek.key.remoteJid); addContact(mek.key.remoteJidAlt);
                }
                // Cache sender's pushName for anti-delete name display
                if (mek.pushName) {
                    const sNum = _dg(mek.key.participant || mek.key.remoteJid || '');
                    if (sNum) nameCache.set(sNum, mek.pushName);
                }
                // Pre-download media so anti-delete can forward it even after deletion
                const f = cfg().features || {};
                if (f.antidelete || cfg().antiDelete) {
                    preCacheMedia(mek).catch(() => {});
                }
            }

            if (mek.key?.remoteJid === 'status@broadcast') {
                const f = cfg().features || {};
                // WhatsApp's LID migration can leave key.participant empty on some
                // accounts — participantAlt carries the same identity in that case.
                const posterJid = mek.key.participant || mek.key.participantAlt || mek.participant || null;
                console.log(`[STATUS] from ${posterJid || 'unresolved'} | autoreactstatus=${!!f.autoreactstatus} | autoviewstatus=${!!f.autoviewstatus}`);
                // linked number = the phone that scanned
                const ownerJid = ((sock.user?.id||'').split(':')[0].replace('@s.whatsapp.net','') || (cfg().owner||cfg().adminNumber||'').replace(/[^0-9]/g,'')) + '@s.whatsapp.net';
                const num = posterJid?.split('@')[0] || '?';

                // Auto-view status — fires immediately, no delay
                if (f.autoviewstatus) {
                    sock.readMessages([mek.key]).catch(() => {});
                }

                // Auto-react to every contact's status — near-instant
                // statusJidList must include BOTH the poster AND the bot's own JID
                if (false && f.autoreactstatus) {   // moved to dedicated handler below (handles whole batch + LID)
                    if (!posterJid) {
                        console.log('[STATUS] skip react — could not resolve poster JID (participant/participantAlt both missing)');
                    } else {
                        const pool = cfg().statusReactEmojis || ['😍','🔥','💯','😘','🤩','❤️','👀','✨','🎯'];
                        const emoji = pool[~~(Math.random()*pool.length)];
                        const botJid = (sock.user?.id || '').replace(/:\d+@/, '@');
                        const jidList = [posterJid, botJid].filter(Boolean);
                        sock.readMessages([mek.key]).catch(() => {});
                        // Short delay only to let the read-receipt register server-side
                        // before the react — WhatsApp rejects reacts to unseen statuses.
                        setTimeout(() => {
                            sock.sendMessage('status@broadcast',
                                { react: { text: emoji, key: mek.key } },
                                { statusJidList: jidList }
                            ).then(() => {
                                console.log(`[STATUS] reacted ${emoji} to ${posterJid}`);
                            }).catch(err => {
                                console.log(`[STATUS] react FAILED for ${posterJid}:`, err?.message || err);
                            });
                        }, 250);
                    }
                }

                // Always cache status messages (needed for anti-delete)
                msgs.set(`status:${mek.key.id}:${posterJid}`, mek);
                // Also cache the sender name for anti-delete status display
                if (mek.pushName && posterJid) {
                    const sn = posterJid.split('@')[0];
                    if (sn) nameCache.set(sn, mek.pushName);
                }

                // Forward status content to owner DM
                if (f.autosavestatus) {
                    const msgType = Object.keys(mek.message || {})[0];
                    const caption = `📸 *[Status from +${num}]*`;
                    try {
                        if (msgType === 'imageMessage') {
                            const buf = await sock.downloadMediaMessage(mek).catch(() => null);
                            if (buf) sock.sendMessage(ownerJid, { image: buf, caption }).catch(() => {});
                        } else if (msgType === 'videoMessage') {
                            const buf = await sock.downloadMediaMessage(mek).catch(() => null);
                            if (buf) sock.sendMessage(ownerJid, { video: buf, caption }).catch(() => {});
                        } else if (msgType === 'audioMessage') {
                            const buf = await sock.downloadMediaMessage(mek).catch(() => null);
                            if (buf) sock.sendMessage(ownerJid, { audio: buf, mimetype: 'audio/mp4', caption }).catch(() => {});
                        } else if (msgType === 'conversation' || msgType === 'extendedTextMessage') {
                            const txt = mek.message.conversation || mek.message.extendedTextMessage?.text || '';
                            if (txt) sock.sendMessage(ownerJid, { text: `📸 *[Status from +${num}]*\n\n${txt}` }).catch(() => {});
                        }
                    } catch (_) {}
                }
                return;
            }

            if (!sock.public && !mek.key.fromMe && type === 'notify') return;

            const { smsg } = __bundleRequire('library/serialize');
            const m = await smsg(sock, mek, { loadMessage });

            // ── Dashboard chat history (text-only, capped) ───────────────
            try { recordChatMessage(m, mek); } catch (_) {}

            __bundleRequire('message')(sock, m, { messages, type }, { loadMessage });
        } catch (e) { if (!IGNORED.some(x => String(e).includes(x))) console.error(e); }
    };
    sock.ev.on('messages.upsert', ({ messages, type }) => {
        for (const one of messages || []) {
            // ignore stale backlog (delivered after a reconnect) so old commands aren't answered minutes later
            const tr = one?.messageTimestamp;
            const ts = (tr && typeof tr === 'object' && tr.toNumber) ? tr.toNumber() : Number(tr || 0);
            if (ts && Number.isFinite(ts) && one?.key?.remoteJid !== 'status@broadcast' && Date.now() / 1000 - ts > 180) continue;
            _mainHandler({ messages: [one], type }).catch(e => console.log('[MSG] handler error:', e?.message || e));
        }
    });

    // ── Anti-delete  +  Anti-edit ─────────────────────────────────
    const _adSeen = new Set();
    sock.ev.on('messages.update', async updates => {
        const f = cfg().features || {};
        const adEnabled = f.antidelete || cfg().antiDelete;
        const aeEnabled = f.antiedit;
        const adsEnabled = f.antideletestatus;
        if (!adEnabled && !aeEnabled && !adsEnabled) return;

        // antiDeleteTarget: "owner"|"same"|"private"|"group"|"both"
        const adTarget = cfg().antiDeleteTarget || 'owner';
        // LINKED NUMBER — the phone that scanned/paired this session
        // Priority: global stored on connect > sock.user.id > settings fallback
        const ownerJid = global._linkedJid
            || ((sock.user?.id || '').replace(/:\d+@.*/, '') + '@s.whatsapp.net')
            || ((cfg().owner || cfg().adminNumber || '').replace(/[^0-9]/g,'') + '@s.whatsapp.net');

        for (const u of updates) {
            const { key, update } = u;

            // ── Detect deleted message (stub type 1) ───────────────────
            // Baileys signals deletion via messageStubType=1 OR protocolMessage REVOKE (type 0)
            const isRevoke = (update?.messageStubType === 1) ||
                (update?.message?.protocolMessage?.type === 0);
            if (isRevoke) {                                   // dedupe: update event + upsert fallback can both fire
                if (_adSeen.has(key.id)) continue;
                _adSeen.add(key.id); if (_adSeen.size > 300) _adSeen.clear();
            }
            if (isRevoke && adEnabled) {
                // ── Scope filtering: private vs group ──────────────────
                const isGroup   = key.remoteJid?.endsWith('@g.us');
                const isPrivate = !isGroup && key.remoteJid !== 'status@broadcast';
                if (adTarget === 'private' && !isPrivate) continue;
                if (adTarget === 'group'   && !isGroup)   continue;

                // Check if it was a status
                if (key.remoteJid === 'status@broadcast' && adsEnabled) {
                    // Must match the fallback used when this was cached (messages.upsert
                    // status handler) — key.participant can be null on LID-migrated accounts.
                    const posterJid = key.participant || key.participantAlt || null;
                    const skey = `status:${key.id}:${posterJid}`;
                    const del  = msgs.get(skey);
                    if (del?.message) {
                        const num     = await toPN(posterJid, key.participantAlt);
                        const name    = whoIs(del.pushName || nameCache.get(_dg(posterJid)) || '', num);
                        const msgType = Object.keys(del.message)[0];
                        const tz_     = cfg().settings?.timezone || 'Africa/Nairobi';
                        const mtime   = require('moment-timezone')(del.messageTimestamp ? del.messageTimestamp*1000 : Date.now()).tz(tz_);
                        const statusAlert =
                            `🚨 *DELETED STATUS!* 🚨\n\n` +
                            `👤 *AUTHOR:* ${name}\n` +
                            `🕐 *TIME:* ${mtime.format('HH:mm')} ${mtime.format('z')}\n` +
                            `📅 *DATE:* ${mtime.format('DD/MM/YYYY')}\n\n` +
                            `THIS STATUS WAS DELETED!`;
                        try {
                            if (msgType === 'imageMessage') {
                                const buf = await sock.downloadMediaMessage(del).catch(() => null);
                                if (buf) {
                                    // Status image WITH alert caption
                                    await sock.sendMessage(ownerJid, { image: buf, caption: statusAlert }).catch(() => {});
                                } else {
                                    sock.sendMessage(ownerJid, { text: statusAlert + '\n\n🖼️ [Image — download failed]' }).catch(() => {});
                                }
                            } else if (msgType === 'videoMessage') {
                                const buf = await sock.downloadMediaMessage(del).catch(() => null);
                                if (buf) {
                                    await sock.sendMessage(ownerJid, { video: buf, caption: statusAlert }).catch(() => {});
                                } else {
                                    sock.sendMessage(ownerJid, { text: statusAlert + '\n\n🎥 [Video — download failed]' }).catch(() => {});
                                }
                            } else {
                                const txt = del.message.conversation || del.message.extendedTextMessage?.text || '';
                                const alertMsg = await sock.sendMessage(ownerJid, { text: statusAlert }).catch(() => null);
                                if (txt && alertMsg) {
                                    sock.sendMessage(ownerJid, { text: `"${txt}"` }, { quoted: alertMsg }).catch(() => {});
                                }
                            }
                        } catch (_) {}
                    }
                    continue;
                }

                // PN/LID variants of the same chat have different keys — fall back to a lookup by message id
                let del = msgs.get(`${key.remoteJid}:${key.id}`);
                if (!del) { for (const [k, v] of msgs) { if (k.endsWith(`:${key.id}`)) { del = v; break; } } }
                if (!del?.message) { console.log(`[ANTIDELETE] original ${key.id} not in cache (arrived before bot was online?)`); continue; }

                // Resolve target chat based on antiDeleteTarget setting
                let tgt;
                if (adTarget === 'same') {
                    tgt = key.remoteJid; // reply in the same chat
                } else if (adTarget === 'group' && isGroup) {
                    tgt = ownerJid; // group-only mode → notify owner
                } else if (adTarget === 'private' && isPrivate) {
                    tgt = ownerJid; // private-only mode → notify owner
                } else {
                    tgt = ownerJid; // default: always owner DM
                }
                const deleter  = key.participant || key.participantAlt || key.remoteJid;
                const delNum   = await toPN(deleter, key.participantAlt || key.remoteJidAlt, key.remoteJid);
                const sendJid  = del.key?.participant || del.key?.remoteJid || '';
                const sendNum  = await toPN(sendJid, del.key?.participantAlt || del.key?.remoteJidAlt, key.remoteJid);
                // Show the real phone NUMBER (never the LID); add the saved/push name when known
                const _nm  = del.pushName || nameCache.get(_dg(sendJid)) || nameCache.get(sendNum) || '';
                const _dnm = nameCache.get(_dg(deleter)) || nameCache.get(delNum) || '';
                const senderName  = whoIs(_nm, sendNum);
                const deleterName = whoIs(_dnm, delNum);
                const msgType  = Object.keys(del.message)[0];
                const tz_      = cfg().settings?.timezone || 'Africa/Nairobi';
                const mtime    = require('moment-timezone')(del.messageTimestamp ? del.messageTimestamp*1000 : Date.now()).tz(tz_);

                // Alert header — name/number only, no chat ID
                const alertHdr =
                    `🚨 *DELETED MESSAGE!* 🚨\n\n` +
                    `👤 *FROM:* ${senderName}\n` +
                    `🗑️ *DELETED BY:* ${deleterName}\n` +
                    `🕐 *TIME:* ${mtime.format('HH:mm')} ${mtime.format('z')}\n` +
                    `📅 *DATE:* ${mtime.format('DD/MM/YYYY')}`;

                // Use pre-cached media buffer first, fallback to live download
                const cacheKey    = `${key.remoteJid}:${key.id}`;
                const cachedMedia = mediaCache.get(cacheKey);
                const getMedia    = async () => {
                    if (cachedMedia?.buf) return cachedMedia.buf;
                    // Try downloading from the stored message
                    try { return await sock.downloadMediaMessage(del); } catch(_) {}
                    // Try with just the message key (some Baileys versions need this)
                    try { return await sock.downloadMediaMessage({ key, message: del.message }); } catch(_) {}
                    return null;
                };

                try {
                    if (msgType === 'conversation' || msgType === 'extendedTextMessage') {
                        const txt = (
                            del.message?.conversation ||
                            del.message?.extendedTextMessage?.text ||
                            del.message?.extendedTextMessage?.matchedText ||
                            del.body || ''
                        );
                        // Send alert first, then reply to it with the deleted text content
                        const alertMsg = await sock.sendMessage(tgt, { text: alertHdr }).catch(() => null);
                        if (alertMsg && txt) {
                            sock.sendMessage(tgt, { text: `💬 "${txt}"` }, { quoted: alertMsg }).catch(() => {});
                        } else if (alertMsg && !txt) {
                            sock.sendMessage(tgt, { text: '_[Message content unavailable — may have been a reply]_' }, { quoted: alertMsg }).catch(() => {});
                        }
                    } else if (msgType === 'imageMessage') {
                        const buf = await getMedia();
                        const origCaption = del.message.imageMessage?.caption || '';
                        if (buf) {
                            // Image with alert as its caption so they arrive together
                            const mediaMsg = await sock.sendMessage(tgt, {
                                image: buf,
                                caption: alertHdr + (origCaption ? `\n\n📝 "${origCaption}"` : '')
                            }).catch(() => null);
                        } else {
                            sock.sendMessage(tgt, { text: alertHdr + '\n\n🖼️ [Image — could not retrieve]' }).catch(() => {});
                        }
                    } else if (msgType === 'videoMessage') {
                        const buf = await getMedia();
                        const origCaption = del.message.videoMessage?.caption || '';
                        if (buf) {
                            const mediaMsg = await sock.sendMessage(tgt, {
                                video: buf,
                                caption: alertHdr + (origCaption ? `\n\n📝 "${origCaption}"` : '')
                            }).catch(() => null);
                        } else {
                            sock.sendMessage(tgt, { text: alertHdr + '\n\n🎥 [Video — could not retrieve]' }).catch(() => {});
                        }
                    } else if (msgType === 'audioMessage') {
                        const buf = await getMedia();
                        // Send alert text, then reply to it with audio
                        const alertMsg = await sock.sendMessage(tgt, { text: alertHdr + '\n\n🎵 [Voice/Audio]' }).catch(() => null);
                        if (buf && alertMsg) {
                            sock.sendMessage(tgt, { audio: buf, mimetype: 'audio/mp4', ptt: !!del.message.audioMessage?.ptt }, { quoted: alertMsg }).catch(() => {});
                        }
                    } else if (msgType === 'stickerMessage') {
                        const buf = await getMedia();
                        const alertMsg = await sock.sendMessage(tgt, { text: alertHdr + '\n\n🎭 [Sticker]' }).catch(() => null);
                        if (buf && alertMsg) {
                            sock.sendMessage(tgt, { sticker: buf }, { quoted: alertMsg }).catch(() => {});
                        }
                    } else if (msgType === 'documentMessage') {
                        const fname = del.message.documentMessage?.fileName || 'file';
                        sock.sendMessage(tgt, { text: alertHdr + `\n\n📎 [Document: ${fname}]` }).catch(() => {});
                    } else {
                        sock.sendMessage(tgt, { text: alertHdr + `\n\n[${msgType}]` }).catch(() => {});
                    }
                } catch (_) {}
            }

            // ── Detect edited message ──────────────────────────────────
            if (aeEnabled && update?.editedMessage) {
                const editedText = update.editedMessage?.conversation || update.editedMessage?.extendedTextMessage?.text || '';
                const orig = msgs.get(`${key.remoteJid}:${key.id}`);
                const origText = orig?.message?.conversation || orig?.message?.extendedTextMessage?.text || '';
                const num = (key.participant || key.participantAlt || key.remoteJid).split('@')[0];
                if (editedText)
                    sock.sendMessage(ownerJid, {
                        text: `✏️ *[LIAM EYES — Edited Message]*\n👤 +${num}\n\n❌ *Before:* ${origText || '[unknown]'}\n\n✅ *After:* ${editedText}`
                    }).catch(() => {});
            }
        }
    });

    // ── Welcome / Goodbye ─────────────────────────────────────────
    sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
        if (!cfg().features?.welcome) return;
        try {
            const meta = await sock.groupMetadata(id);
            const custom = cfg().customMsgs || {};
            for (const jid of participants) {
                const n = jid.split('@')[0];
                if (action === 'add') {
                    const template = custom.welcome || '👋 Welcome @{mention} to *{group}*!\n\n👥 Members: {count}\n\n_👁️ LIAM EYES_';
                    const text = template
                        .replace('{mention}', n)
                        .replace(/{mention}/g, n)
                        .replace('{group}', meta.subject)
                        .replace('{count}', meta.participants.length)
                        .replace('{date}', new Date().toLocaleDateString());
                    sock.sendMessage(id, { text, mentions: [jid] }).catch(() => {});
                } else if (action === 'remove') {
                    const template = custom.goodbye || '👋 Goodbye @{mention}! See you next time.\n\n_👁️ LIAM EYES_';
                    const text = template
                        .replace('{mention}', n)
                        .replace(/{mention}/g, n)
                        .replace('{group}', meta.subject)
                        .replace('{count}', meta.participants.length);
                    sock.sendMessage(id, { text, mentions: [jid] }).catch(() => {});
                }
            }
        } catch (_) {}
    });

    // ── Always online ─────────────────────────────────────────────
    setInterval(() => {
        if (cfg().features?.alwaysonline) sock.sendPresenceUpdate('available').catch(() => {});
    }, 15000);

    // ── Auto Bio (every 5 min) ────────────────────────────────────
    setInterval(async () => {
        const f = cfg();
        if (!f.features?.autobio && !f.autoBio) return;
        const text = (f.autoBioText || '👁️ LIAM EYES | {time}')
            .replace('{time}', new Date().toLocaleTimeString('en-US', { hour12: false, timeZone: f.timezone || 'Africa/Nairobi' }))
            .replace('{date}', new Date().toLocaleDateString('en-GB'));
        sock.updateProfileStatus(text).catch(() => {});
    }, 5 * 60 * 1000);

    // ── Anti-call — auto-reject incoming calls ────────────────────
    sock.ev.on('call', async calls => {
        if (!cfg().features?.anticall) return;
        for (const call of calls) {
            if (call.status === 'offer') {
                await sock.rejectCall(call.id, call.from).catch(() => {});
                const ownerJid = ((sock.user?.id||'').split(':')[0].replace('@s.whatsapp.net','') || (cfg().owner||cfg().adminNumber||'').replace(/[^0-9]/g,'')) + '@s.whatsapp.net';
                const num = call.from.split('@')[0];
                sock.sendMessage(call.from, {
                    text: `📵 *Auto-Rejected Call*

Sorry +${num}, LIAM EYES has anti-call mode enabled.
Call the owner directly if needed.

👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`
                }).catch(() => {});
                sock.sendMessage(ownerJid, {
                    text: `📵 *[Incoming Call Rejected]*

📱 From: +${num}
🕐 Time: ${new Date().toLocaleTimeString()}

_Anti-call is ON. Turn off with .anticall off_

👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒`
                }).catch(() => {});
            }
        }
    });

    // ── Auto-block non-contacts who DM ───────────────────────────
    // (checked per message in messages.upsert flow via message.js)

    // ── Bridge: register socket + start HTTP bridge server ────────
    bridge.setSock(sock);
    bridge.startBridge();
    sock.ev.on('messages.upsert', ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const mm of messages) {
            try { if (!mm.key.fromMe && mm.key.remoteJid !== 'status@broadcast') bridge.onIncomingMessage(mm); } catch (_) {}
        }
    });

    // ── Auto-updater: check GitHub on startup + scheduled (parent only) ──
    if (!IS_CHILD) {
        const { startChecker } = __bundleRequire('library/updater');
        startChecker(sock);
    }

    // ── Helpers ───────────────────────────────────────────────────
    // (sock.public is now set immediately after sock creation, above)

    // ── Always-online interval: send presence every 60s when feature is ON ──
    if (global._alwaysOnlineTimer) clearInterval(global._alwaysOnlineTimer);
    global._alwaysOnlineTimer = setInterval(() => {
        if (cfg().features?.alwaysonline) sock.sendPresenceUpdate('available').catch(() => {});
    }, 60 * 1000);

    // Accepts a WebMessageInfo ({key,message}), a serialized m / m.quoted, or a raw inner media message.
    sock.downloadMediaMessage = async msg => {
        if (!msg) throw new Error('No message to download');
        const unwrap = mm => {
            let cur = mm;
            for (let i = 0; i < 5 && cur; i++) {
                const inner = cur.ephemeralMessage?.message || cur.viewOnceMessage?.message ||
                              cur.viewOnceMessageV2?.message || cur.viewOnceMessageV2Extension?.message ||
                              cur.documentWithCaptionMessage?.message || cur.editedMessage?.message;
                if (!inner) break; cur = inner;
            }
            return cur;
        };
        const MEDIA_RE = /^(image|video|audio|document|sticker|ptv)Message$/;
        let inner, type;
        if (msg.message) {                                   // WebMessageInfo / serialized m
            const mm = unwrap(msg.message);
            const ct = Object.keys(mm || {}).find(k => MEDIA_RE.test(k));
            if (!ct) throw new Error('No downloadable media in that message');
            inner = mm[ct]; type = ct.replace(/Message$/, '');
            if (msg.key && bDownloadMedia) {                 // best path: handles expired media via re-upload
                try {
                    return await bDownloadMedia({ key: msg.key, message: mm }, 'buffer', {},
                        { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
                } catch (_) { /* fall through to manual */ }
            }
        } else {
            inner = (msg.msg && typeof msg.msg === 'object') ? msg.msg : msg;
            if (inner.message) return sock.downloadMediaMessage({ message: inner.message });   // viewOnce wrapper
            type = (msg.mtype || '').replace(/Message$/, '');
            if (!MEDIA_RE.test(type + 'Message')) {
                const mime = inner.mimetype || '';
                type = mime.startsWith('image/') ? (mime === 'image/webp' ? 'sticker' : 'image')
                     : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'document';
            }
        }
        const manual = async () => {
            const stream = await downloadContentFromMessage(inner, type);
            const chunks = [];
            for await (const c of stream) chunks.push(c);
            const buf = Buffer.concat(chunks);
            if (!buf.length) throw new Error('Downloaded media was empty');
            return buf;
        };
        try { return await manual(); }
        catch (err) {
            const opts = { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage };
            // 1) the full original message from the bot's cache (has fresh keys) — also finds cached statuses
            const id = msg.key?.id || msg.id;
            let cached = null;
            if (id && global._msgs) for (const [k, v] of global._msgs) if (k.includes(id)) { cached = v; break; }
            if (cached?.message && bDownloadMedia) { try { return await bDownloadMedia(cached, 'buffer', {}, opts); } catch (_) {} }
            // 2) ask the sender's phone to re-upload expired media
            if (msg.key && bDownloadMedia && type) {
                try { return await bDownloadMedia({ key: msg.key, message: { [type + 'Message']: inner } }, 'buffer', {}, opts); } catch (_) {}
            }
            console.log(`[DOWNLOAD] failed (${type}): ${err?.message || err}`);
            throw err;
        }
    };

    const { getBuffer } = __bundleRequire('library/function');
    const { videoToWebp, writeExifImg, writeExifVid, addExif } = __bundleRequire('library/exif');

    sock.sendImageAsSticker = async (jid, p, quoted, opts = {}) => {
        const buff = Buffer.isBuffer(p) ? p : /^https?:\/\//.test(p) ? await getBuffer(p) : fs.readFileSync(p);
        const out  = (opts?.packname || opts?.author) ? await writeExifImg(buff, opts) : await addExif(buff);
        return sock.sendMessage(jid, { sticker: { url: out }, ...opts }, { quoted });
    };

    sock.sendVideoAsSticker = async (jid, p, quoted, opts = {}) => {
        const buff = Buffer.isBuffer(p) ? p : /^https?:\/\//.test(p) ? await getBuffer(p) : fs.readFileSync(p);
        const out  = (opts?.packname || opts?.author) ? await writeExifVid(buff, opts) : await videoToWebp(buff);
        return sock.sendMessage(jid, { sticker: { url: out }, ...opts }, { quoted });
    };

    sock.sendText = (jid, text, q, opts) => sock.sendMessage(jid, { text, ...opts }, { quoted: q });

    sock.downloadAndSaveMediaMessage = async (message, filename, ext = true) => {
        const q      = message.msg || message;
        const mime   = (message.msg || message).mimetype || '';
        const mtype  = message.mtype ? message.mtype.replace(/Message/gi,'') : mime.split('/')[0];
        const stream = await downloadContentFromMessage(q, mtype);
        let buf = Buffer.from([]);
        for await (const c of stream) buf = Buffer.concat([buf, c]);
        const ft    = await FileType.fromBuffer(buf);
        const fname = ext && ft ? `${filename}.${ft.ext}` : filename;
        fs.writeFileSync(fname, buf);
        return fname;
    };

    sock.decodeJid = jid => {
        if (!jid) return jid;
        if (/:\d+@/gi.test(jid)) { const d = jidDecode(jid)||{}; return d.user&&d.server ? `${d.user}@${d.server}` : jid; }
        return jid;
    };

    return sock;
};

clientstart();

