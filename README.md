<div align="center">
  <a href="https://git.io/typing-svg">
    <img src="https://readme-typing-svg.demolab.com?font=Orbitron&size=44&pause=1000&color=2F8BFF&center=true&width=910&height=90&lines=LIAM+EYES;See+Everything;Know+Everything;Created+by+Liam" alt="LIAM EYES"/>
  </a>
</div>

<p align="center"><img src="Resources/bot_image.jpg" alt="Liam Eyes Creations — L.E.C." width="760"/></p>

<p align="center"><i>"See Everything. Know Everything."</i></p>

<div align="center">

[![Version](https://img.shields.io/badge/Version-Alpha-2f8bff?style=for-the-badge&logo=whatsapp&logoColor=white)](https://github.com/Dialmw/LIAM-EYES)
[![Node.js](https://img.shields.io/badge/Node.js-20+-0055cc?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![App](https://img.shields.io/badge/App-Android%20%2B%20PC-00b4ff?style=for-the-badge)](#-the-app)

</div>

**LIAM EYES** is a multi-device WhatsApp bot by Liam. It downloads music, video and social media, edits images, posts to status, auto-views and reacts to statuses, and catches deleted messages and view-once media — controlled from WhatsApp or from the **LIAM EYES app** (Android + PC).

## 📱 The app

Host the bot once. Everyone then uses it from the app — nothing to deploy on their side.

1. Open **`https://YOUR-HOST/app`** (Chrome / Edge / Safari)
2. **Get started** → enter your WhatsApp number → type the pairing code in *WhatsApp → Linked devices*
3. Done. The bot runs on the server and starts by itself after every restart. Settings, live logs and switches are all in the app.

**Install it like a normal app:** Android — Chrome menu → *Install app* · PC — install icon in the address bar · iPhone — Share → *Add to Home Screen*.
Each user gets their own private bot (own session, settings and logs).

## 🚀 Host it (Render or any host)

| | |
|---|---|
| Build / install | `npm install` |
| Start | `node index.js` |
| Health check | `/health` |

Open `/app` on your URL — that's it, no session id needed.

| Variable | What it does |
|---|---|
| `DASHBOARD_PASSWORD` | Password for the old web dashboard (a random one is printed in the logs if unset) |
| `HUB_DIR` | Folder for accounts + sessions — **point it at a persistent disk** or users must re-pair after each redeploy |
| `HUB_MAX_BOTS` | Bots running at once (auto-sized from memory; ~150 MB each) |
| `HUB_MAX_USERS` | Max accounts (default 100) |
| `HUB=0` | Turn the app hub off (single-bot mode) |
| `SESSION_ID` / `PAIR_NUMBER` | Optional: also run the owner's own bot on the same server |

Free hosts that sleep when idle stop the bots — use an always-on plan or an uptime pinger on `/health`.

---

<p align="center">
  <a href="https://whatsapp.com/channel/0029VbBeZTc1t90aZjks9v2S">📡 Join Channel</a> ·
  <a href="https://liam-scanner.onrender.com/pair">🔗 Pair Site</a> ·
  <a href="https://github.com/Dialmw/LIAM-EYES">💻 GitHub</a>
</p>

<p align="center"><strong>Created with ❤️ by Liam · Liam Eyes Creations (L.E.C.)</strong></p>
