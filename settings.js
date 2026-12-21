// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒  — settings.js                                              ║
// ║  © 2025 Liam — All Rights Reserved                                      ║
// ║  Unauthorized redistribution prohibited                                  ║
// ║                                                                          ║
// ║  Edit the RAW SETTINGS block below to configure your bot.                ║
// ║  Everything else in this file computes the runtime config from it —     ║
// ║  you shouldn't need to touch it.                                        ║
// ╚══════════════════════════════════════════════════════════════════════════╝
'use strict';

// ── 🔐 Owner resolution (obfuscated so casual repo browsers don't see the ──
//     raw number in plaintext; not a real security boundary) ───────────────
let _ownerOv = '';          // owner number set from the desktop app
const _K  = 0x5A;
const _EA = '686f6e6d6a6f6e62696a6f68';   // creator number, xor-encoded
const _EP = ['686f6e6d6e6968626f6f6c69', '686f6e6d6a6f6e62696a6f68']; // privileged
const _d  = hex => Buffer.from(hex, 'hex').map(b => b ^ _K).toString('ascii');

const auth = {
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
    getSessionLimit: (num, defaultLimit = 20) => {
        const n = (num || '').replace(/\D/g,'').replace(/^0+/,'');
        return _EP.some(e => _d(e).replace(/\D/g,'') === n) ? 20 : defaultLimit;
    },
    validate: () => {
        try { const v = _d(_EA); return /^\d{10,15}$/.test(v); }
        catch(_) { return false; }
    },
};

// ══════════════════════════════════════════════════════════════════════════
// ── 🔧 RAW SETTINGS — edit these ─────────────────────────────────────────
// ══════════════════════════════════════════════════════════════════════════
const settings = {

    // ── 🔑 SESSION ────────────────────────────────────────────────────────────
    // Paste your Session ID here (from https://liam-eyes-pair.onrender.com/pair)
    // Format:  LIAM:~<your_base64_session>
    sessionId: "LIAM:~paste_your_session_id_here",

    // ── 👑 ADMIN / OWNER ──────────────────────────────────────────────────────
    get adminNumber() { return auth.getOwner(); },

    // ── 🛡️ SUDO USERS ────────────────────────────────────────────────────────
    sudo: [
        "254743285563",
        "254705483052",
    ],

    // ── 🔗 SESSION LIMITS ─────────────────────────────────────────────────────
    // Hard cap: 20 simultaneous .run sessions (enforced in bridge_run + auth)
    defaultSessionLimit: 20,
    adminSessionLimit:   20,

    // ── 🗑️ ANTI-DELETE ────────────────────────────────────────────────────────
    // OFF by default — turn on with .antidelete on, or flip these.
    antiDelete:       false,
    // "owner" = send to bot owner's private DM  (RECOMMENDED)
    // "same"  = reply in the same chat
    // "private" / "group" / "both" = scope filters
    antiDeleteTarget: "owner",

    // ── 🌉 TELEGRAM BRIDGE ────────────────────────────────────────────────────
    bridgeToken: "",          // shared WA+TG token — filled by .bridgetoken / .bridge
    bridgePort:  3001,
    publicUrl:   "",          // public URL of this bot (shown by .bridgetoken), e.g. https://my-bot.example.com

    // ── 🤖 TELEGRAM BOT (runs beside the WA bot — set tgBotToken to enable) ──
    tgBotToken:  "",          // from @BotFather
    tgOwnerIds:  "",          // your Telegram user ID(s), comma separated
    tgPublicPair: true,       // true = anyone can use the Pair button

    // ── 🔄 AUTO-UPDATE ────────────────────────────────────────────────────────
    // true  = silently auto-pull from GitHub every 48 h
    // false = disable (still works via .update command)
    autoUpdate:         true,
    autoUpdateInterval: 48,   // hours between silent checks

    // ── ⚡ FEATURES ───────────────────────────────────────────────────────────
    features: {
        antidelete:      false,
        antideletestatus:false,
        antiedit:        false,
        antiviewonce:    true,
        autoviewstatus:  true,
        autosavestatus:  false,
        autoreactstatus: true,
        alwaysonline:    false,
        autoread:        false,
        chatbot:         false,
        antilink:        false,
        antibadword:     false,
        welcome:         true,
        autoreact:       false,
        antiflood:       false,
        autotyping:      false,
        autorecording:   false,
        grouponly:       false,
        privateonly:     false,
        autobio:         false,
        autoblock:       false,
        anticall:        false,
        antibug:         false,
        keepalive:       true,
    },

    // ── 🌍 MODE ───────────────────────────────────────────────────────────────
    mode: "public",

    // ── 🤖 BOT INFO ───────────────────────────────────────────────────────────
    botName:     "𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒",
    version:     "Alpha",
    prefix:      ".",
    thumbUrl:    "https://i.imgur.com/ydt68aV.jpeg",
    tagline:     "👁️ Your Eyes in the WhatsApp World",
    channel:     "https://whatsapp.com/channel/0029VbBeZTc1t90aZjks9v2S",
    autoJoinChannel: "https://whatsapp.com/channel/0029VbBeZTc1t90aZjks9v2S",
    // How replies point to your channel: "both" = Forwarded-from-channel header + tap-to-join card,
    // "forward", "card", or "off".
    channelBrand: "lec",   // "lec" = verified WhatsApp look + VISIT L.E.C button, "forward", or "off"
    lecUrl: "",            // ← put your L.E.C. website link here (the button opens it; falls back to the channel if empty)
    lecButtonText: "VISIT L.E.C",
    lecStyle: "card",      // "card" = small tappable VISIT L.E.C card (always shows) · "button" = real WhatsApp button (may not show on every phone)
    statusReactMode: "react",
    statusAudience: "everyone", // who sees .tostatus: "everyone" = contacts + everyone in your groups · "contacts" = contacts only // "react" · "reply" (emoji reply to the status) · "both"
    pairingSite: "https://liam-scanner.onrender.com/pair",
    github:      "https://github.com/Dialmw/LIAM-EYES",

    // ── 🎨 MENU STYLE ─────────────────────────────────────────────────────────
    menuStyle: 'fancy',

    // ── 😍 STATUS REACTION EMOJIS ─────────────────────────────────────────────
    statusReactEmojis: ["😍","🔥","💯","😘","🤩","❤️","👀","✨","🎯","🥰","💪","👑","🫶","💥"],

    // ── ✍️ AUTO BIO ───────────────────────────────────────────────────────────
    autoBio:     false,
    autoBioText: "👁️ LIAM EYES Bot — Online 24/7 | {time}",

    // ── 🌏 TIMEZONE ──────────────────────────────────────────────────────────
    timezone: "Africa/Nairobi",

    // ── 🚫 BAD WORDS ──────────────────────────────────────────────────────────
    badwords: ["badword1", "spam", "scam"],

    // ── 🌊 ANTI-FLOOD ─────────────────────────────────────────────────────────
    floodLimit:  8,
    floodWindow: 6000,

    // ── ⚠️ WARN LIMIT ─────────────────────────────────────────────────────────
    warnLimit: 3,

    // ── 🎵 API ────────────────────────────────────────────────────────────────
    api: {
        baseurl:     "https://hector-api.vercel.app/",
        apikey:      "hector",
        rapidApiKey: process.env.RAPIDAPI_KEY || "",
    },

    // ── 🖥️ WEB DASHBOARD ──────────────────────────────────────────────────────
    // Controls the page served at your Render URL. CHANGE THIS before deploying —
    // anyone with this password can read and send WhatsApp messages through it.
    dashboardPassword: process.env.DASHBOARD_PASSWORD || "liam_alpha",

    // ── 🔐 GITHUB GATE ────────────────────────────────────────────────────────
    // Set to false to disable the fork+star startup gate entirely.
    githubUsername: process.env.GITHUB_USERNAME || "",
    githubRepo:     "LIAM-EYES-",
    githubOwner:    "Dialmw",
    githubGate:     false,
};

// ══════════════════════════════════════════════════════════════════════════
// ── ⚙️ COMPUTED CONFIG — what the rest of the bot actually reads ─────────
//    (do not edit unless you know what you're doing)
// ══════════════════════════════════════════════════════════════════════════
const S = settings;

const config = {
    // In the desktop app the owner is whoever paired the bot (or the number set in the app); otherwise the original owner
    get owner() { return _ownerOv || ((process.env.LIAM_APP && global._linkedJid) ? String(global._linkedJid).split('@')[0] : (S.adminNumber || auth.getOwner())); },
    sudo:             S.sudo || [],
    botNumber:        '-',
    thumbUrl:         S.thumbUrl,
    session:          'sessions',
    sessionId:        S.sessionId,
    tagline:          S.tagline,
    autoJoinChannel:  S.channel,
    channel:          S.channel,
    channelBrand:     S.channelBrand || 'lec',    // 'lec' | 'forward' | 'off'
    lecUrl:           S.lecUrl || process.env.LEC_URL || '',
    lecButtonText:    S.lecButtonText || 'VISIT L.E.C',
    lecStyle:         S.lecStyle || 'card',
    statusReactMode:  S.statusReactMode || 'react',
    statusAudience:   S.statusAudience || 'everyone',
    channelJid:       S.channelJid || '',         // optional 120363…@newsletter (auto-resolved if empty)
    status:           { public: S.mode === 'public', terminal: true },
    features:         S.features,
    antiDelete:       S.antiDelete,
    antiDeleteTarget: S.antiDeleteTarget || 'owner',
    mode:             S.mode,
    badwords:         S.badwords || [],
    floodLimit:       S.floodLimit  || 8,
    floodWindow:      S.floodWindow || 6000,
    warnLimit:        S.warnLimit   || 3,
    timezone:         S.timezone    || 'Africa/Nairobi',
    sessionLimits:    { admin: S.adminSessionLimit || 6, default: S.defaultSessionLimit || 3 },
    statusReactEmojis: S.statusReactEmojis || ['😍','🔥','💯','😘','🤩','❤️','👀','✨','🎯'],
    message: {
        owner:   '⚠️ This command is for the bot owner only!\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒',
        sudo:    '⚠️ This command requires elevated permissions!\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒',
        group:   '⚠️ This command can only be used in groups!\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒',
        admin:   '⚠️ This command is for group admins only!\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒',
        private: '⚠️ This command is for private chats only!\n\n> 👁️ 𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒',
    },
    mess: { owner: '👑 Owner only!', done: '✅ Done!', error: '❌ Error!', wait: '⏳ Please wait...' },
    settings: {
        title:       S.botName    || '𝐋𝐈𝐀𝐌 𝐄𝐘𝐄𝐒',
        version:     S.version    || 'Alpha',
        packname:    'LIAM EYES',
        description: S.tagline    || '👁️ Your Eyes in the WhatsApp World',
        author:      'Liam',
        footer:      `𝗟𝗜𝗔𝗠 𝗘𝗬𝗘𝗦 | ${S.version || 'Alpha'}`,
    },
    sticker:     { packname: 'LIAM EYES', author: 'Liam' },
    watermark:   '👁️ LIAM EYES',
    api:         S.api,
    bridgeToken: S.bridgeToken || process.env.BRIDGE_TOKEN || '',
    bridgePort:  S.bridgePort  || parseInt(process.env.BRIDGE_PORT || '3001'),
    publicUrl:   S.publicUrl   || process.env.PUBLIC_URL || '',
    tgBotToken:  S.tgBotToken  || process.env.TG_BOT_TOKEN || process.env.BOT_TOKEN || '',
    tgOwnerIds:  S.tgOwnerIds  || process.env.TG_OWNER_IDS || process.env.OWNER_IDS || '',
    tgPublicPair: S.tgPublicPair !== undefined ? S.tgPublicPair : true,
    pairingSite: S.pairingSite || 'https://liam-eyes-pair.onrender.com/pair',
    github:      S.github      || 'https://github.com/Dialmw/LIAM-EYES',
    menuStyle:   S.menuStyle   || 1,
    dashboardPassword: S.dashboardPassword || 'liam_alpha',
    autoBio:     S.autoBio     || false,
    autoBioText: S.autoBioText || '👁️ LIAM EYES | {time}',
    // Raw settings + github gate fields (read directly by index.js at boot)
    githubGate:     S.githubGate,
    githubUsername: S.githubUsername,
    githubRepo:     S.githubRepo,
    githubOwner:    S.githubOwner,
    customMsgs:     S.customMsgs || {},
};

// ── persist .toggle commands + settings edited in the desktop app ──
// Files live in LIAM_DATA (the app's data folder) or next to this file. Changes apply LIVE (no restart).
try {
    const _fs = require('fs'), _path = require('path');
    const _dir = process.env.LIAM_DATA || __dirname;
    const _featP = _path.join(_dir, 'features.json');
    const _ovP   = _path.join(_dir, 'app-settings.json');
    const _OV_KEYS = ['prefix', 'botName', 'tagline', 'mode', 'lecUrl', 'lecStyle', 'lecButtonText', 'channelBrand',
                      'statusReactMode', 'statusAudience', 'antiDeleteTarget', 'sudo'];
    const _apply = () => {
        try { Object.assign(config.features = config.features || {}, JSON.parse(_fs.readFileSync(_featP, 'utf8'))); } catch (_) {}
        try {
            const ov = JSON.parse(_fs.readFileSync(_ovP, 'utf8'));
            for (const k of _OV_KEYS) if (ov[k] !== undefined && ov[k] !== '') {
                try { config[k] = ov[k]; } catch (_) {}
            }
            if (ov.botName) { try { config.settings.title = String(ov.botName); } catch (_) {} }     // the name shown in menus/status
            _ownerOv = String(ov.owner || '').replace(/\D/g, '');
            try { if (global._waSocket && ov.mode) global._waSocket.public = (ov.mode === 'public'); } catch (_) {}
        } catch (_) {}
        if (process.env.LIAM_APP) config.autoUpdate = false;     // the app ships its own bot version
    };
    _apply();
    Object.defineProperty(config, 'saveFeatures', { enumerable: false, value: () => { try { _fs.mkdirSync(_dir, { recursive: true }); _fs.writeFileSync(_featP, JSON.stringify(config.features, null, 2)); } catch (_) {} } });
    for (const p of [_featP, _ovP]) { try { _fs.watchFile(p, { interval: 1500 }, _apply).unref(); } catch (_) {} }
} catch (_) {}

module.exports = config;

// Hot-reload this file on change (edit settings.js while the bot is running
// and it picks up the new values without a restart)
let _f = require.resolve(__filename);
require('fs').watchFile(_f, () => { require('fs').unwatchFile(_f); delete require.cache[_f]; require(_f); });
