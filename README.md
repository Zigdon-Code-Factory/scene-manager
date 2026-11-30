# Scene Manager — Cartoon Director's Desk

An offline-first **storyboard, shot-direction, and animatic studio** built from the ground up for a director controlling the shots of a sketched cartoon show.

No backend, no build step — open `index.html` directly or serve the folder locally.

## Built for Cartoon Directing

- **Light-Table Sketch Stage (16:9)** — Sketch directly inside every shot with separate **Blue Rough Pencil**, **Cartoon Ink**, **Value/Silhouette Marker**, and toggleable **Director Redline** layers. Supports stylus pressure, undo/redo, onion skinning from the previous pose or shot, framing guides (rule of thirds, center cross, action safe), and reference image underlay.
- **Interactive Camera Staging** — Drag and resize visual **START (green)** and **END (amber)** camera framing boxes directly on your storyboard frame, or pick presets (`Push In`, `Pull Out`, `Pan L/R`, `Tilt U/D`, `Shake`) that animate live during playback.
- **Multi-Pose Beat Boards Inside a Shot** — Add multiple key poses (`Antic` → `Action` → `Hold`) within a single shot to board snappy cartoon gags without cluttering your shot list.
- **Live Animatic Player & Timing Strip** — Hit `Space` to play your sketched episode or current scene in real time at `24fps` or `12fps`, complete with interpolated camera moves, camera shake, burned-in timecode, shot numbers, dialogue subtitles, and SFX cues. Drag timeline clips to reorder and drag any clip's right edge to re-time its duration.
- **Director's Shot Sheet** — Control framing, camera angle, action/performance notes, character dialogue with a live **spoken read-time meter** (warns when a line won't fit the shot's duration), SFX/music cues, cut transitions (`Hard Cut`, `Smash Cut`, `Match Cut`, `L-Cut`, `J-Cut`), continuity hooks, and approval statuses (`Rough`, `Timing`, `Director Notes`, `Approved`, `Cut / Alt`).
- **3 Studio Views** — Switch instantly between **1. Director's Desk**, **2. Storyboard Wall** (drag-and-drop contact sheet across scenes with search/status filters), and **3. Screening Theater** (distraction-free playback with `N` to pause and drop a revision note on the exact shot).
- **Studio Accounts & SQLite Database (`server.js` + `data/scene-manager.db`)** — Zero-dependency Node + built-in SQLite (`node:sqlite`) backend with scrypt-hashed passwords, HttpOnly session cookies, multi-role studio accounts (`Director`, `Storyboard Artist`, `Animator`, `Writer`, `Producer`, `Reviewer`), and full studio library persistence.
- **Project & Episode Authorization (`A`)** — Hierarchical RBAC with 5 role presets (`Owner`, `Director`, `Artist`, `Reviewer`, `Viewer` + `No Access` episode hides), **Read-only guest previews** for signed-out visitors or **Invite only** for restricted projects, **episode-level overrides**, and **8 fine-grained capability toggles** (`View`, `Redline`, `Sketch`, `Edit Shots`, `Branch`, `Approve`, `Publish Cut`, `Manage Access`) enforced both in SQLite on the server and live in the UI.
- **Live Editing Log (`L`)** — Tracks every sketch stroke, camera adjustment, timing change, shot/pose/scene edit, branch switch, snapshot, rollback, permission change, and account action in an indexed SQLite `edit_logs` table with `before → after` diffs, filterable by account, category, episode/series scope, and search text, plus JSON & CSV export.
- **Cut Versioning, Branching & Rollback (`H` / `Ctrl+S`)** — Save named storyboard snapshots with content-addressed sketch deduplication, spin up alternate cut branches (from your live cut or any historical snapshot), auto-stash drafts when switching branches, inspect shot-by-shot visual diffs (added, removed, re-timed, resketched, dialogue/camera changes), promote winning cuts back to `main`, or roll back non-destructively to any prior checkpoint.
- **Offline Fallback & Pitch Exports** — Works offline via IndexedDB if opened directly via `index.html`, includes 4 pre-sketched test series, exports/imports full `.json` board bundles, and generates a clean **Printable / PDF Storyboard Sheet**.

## Run Locally (with SQLite DB & Accounts)

Requires Node.js 22.5+ (zero `npm install` needed):

```bash
npm start
```

Then open `http://127.0.0.1:3840` (default demo account: `director` / `director123`, or create new accounts in the modal).

You can also open `index.html` directly for offline browser-only mode.

## Keyboard Shortcuts

- `Space` — Play / Pause animatic
- `←` / `→` (or `,` / `.`) — Previous / Next shot
- `1` / `2` / `3` — Desk / Board / Theater view
- `P` — Blue Rough Pencil · `B` — Ink Pen · `M` — Value Marker · `R` — Redline · `E` — Eraser · `C` — Camera Framing Box
- `[` / `]` — Brush size down / up
- `O` — Toggle Onion Skin · `G` — Toggle Framing Guides
- `Ctrl+Z` / `Ctrl+Shift+Z` — Undo / redo shot sheet text, timing, status, camera edits and director notes on the open shot, and drawing edits on its active pose. Text fields keep their native undo while typing
- On the Sketch stage, **Place line** draws a stroke using start and end coordinates entered as percentages. It uses the selected drawing tool, brush size and pose.
- `N` — Insert shot after current (Desk) or Drop Director Note (Theater)
