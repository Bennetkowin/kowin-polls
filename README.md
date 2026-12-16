# 🗳️ KOWIN // Live Polling & Q&A Room

A zero-dependency, full-stack **Live Polling & Audience Q&A** web application powered by Node.js, Server-Sent Events (SSE), and a responsive single-file dashboard UI (`kowin.html`).

![Node.js](https://img.shields.io/badge/Node.js-Built--in%20HTTP-339933?style=flat-square&logo=node.js)
![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-a855f7?style=flat-square)
![Realtime](https://img.shields.io/badge/Realtime-Server--Sent%20Events-ec4899?style=flat-square)

---

## ✨ Features

* **Real-Time Multi-Tab Sync (SSE):** Votes, new polls, timer countdowns, and Q&A updates stream instantaneously across all connected browsers via `/api/stream`.
* **Live Audience Presence & Clock:** Displays the number of active connected clients (`X online`) alongside a live local day/date/time badge in the header.
* **One-Vote-Per-Browser Protection:** Tracks browser voters via `localStorage` (`voterId`) to prevent duplicate voting while allowing users to switch their vote to another option (`PATCH /api/vote`).
* **Timed Auto-Close & Poll Duplication:** Launch polls with optional countdown timers (`30s`, `60s`, `3m`, `5m`) that automatically lock voting at zero, or clone any poll into a fresh round in one click.
* **Ranked Q&A Queue:** Attendees can submit questions and upvote top items; presenters can search, filter (`All`, `Open`, `Answered`), mark items answered, or delete entries.
* **Spotlight Present Mode & Share Link:** Toggle a distraction-free **Present Mode** for screen sharing/projectors and copy the room URL to the clipboard in one click.
* **Bearer-Token Admin Controls:** Protects poll creation, switching, timer updates, vote resets, and deletions behind an `Authorization: Bearer <token>` header.
* **JSON & CSV Reporting:** Export structured poll tallies, percentages, and ranked Q&A logs directly as **JSON** (`/api/export`) or **CSV** (`/api/export/csv`).
* **Atomic JSON Persistence:** Safely writes state updates via temporary file rename (`kowin-polls.json.tmp` → `kowin-polls.json`) to prevent file corruption.

---

## 🏗️ Architecture

```text
Startup2/
├── kowin.js          # Zero-dependency Node.js HTTP server, SSE broadcaster & REST API
├── kowin.html        # Self-contained frontend UI (HTML, CSS, Vanilla JS)
├── kowin-polls.json  # Auto-generated atomic state store (ignored in Git)
├── .gitignore        # Excludes runtime state files
└── README.md         # Project documentation