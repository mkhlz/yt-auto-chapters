<div align="center">
  <img src="assets/icon.png" alt="YT Auto Chapters icon" width="80" height="80" />
  <h1>YT Auto Chapters</h1>
  <p>
    <strong>Generate YouTube chapters with Gemini - free web mode, your own API key, or <code>.srt</code>/<code>.vtt</code> subtitles - with real seek-bar segments, persistent hover previews, and an in-player sidebar.</strong>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Manifest-V3-4285F4?style=flat-square&logo=googlechrome&logoColor=white" alt="Manifest V3" />
    <img src="https://img.shields.io/badge/Plasmo-0.90-6C47FF?style=flat-square" alt="Plasmo" />
    <img src="https://img.shields.io/badge/TypeScript-5.3-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React" />
    <img src="https://img.shields.io/badge/Playwright-E2E-2EAD33?style=flat-square&logo=playwright&logoColor=white" alt="Playwright" />
    <img src="https://img.shields.io/badge/License-GPLv3-blue?style=flat-square" alt="GPL-3.0 License" />
  </p>
</div>

---

## Overview

**YT Auto Chapters** is a Chromium browser extension that uses Gemini to generate English navigation chapters and summaries for YouTube videos that don't already have them - without subscriptions or paywalls.

Use **Gemini web** for free (via a minimized background window), your own **Gemini API key** (for zero-window direct requests and >3-hour sectioned videos), or upload a local **`.srt` / `.vtt` subtitle file** when YouTube captions are unavailable.

## Features

- **Dual Generation Modes + Automatic Fallback**
  - **Gemini Web (Free):** Opens a minimized, unfocused background window to `gemini.google.com`, submits the video, reads back the structured JSON response, and closes itself automatically. Keeps a copy in your Gemini history.
  - **Gemini API (Bring Your Own Key):** Calls `generativelanguage.googleapis.com` directly with a key from [Google AI Studio](https://aistudio.google.com/apikey) for structured JSON output with no extra windows. Includes a live model picker populated from your key.
  - **Automatic Fallback:** Either method can be primary with the other as an automatic fallback.
- **Subtitle File Support (`.srt` / `.vtt`)**
  - Upload local `.srt` or `.vtt` transcripts to generate chapters directly from text - useful when a video has no captions or Gemini web can't watch it directly.
- **Long Video Support (>3 Hours)**
  - Videos over 3 hours are automatically split into ~90-minute sections via the Gemini API (`videoMetadata` time offsets) and merged seamlessly onto the full timeline.
  - By default, *"Use my API key only for videos over 3 hours"* is enabled so short videos stay free on Gemini web while long videos use your API key.
- **In-Player Sidebar & Draggable Toggle (`Shift+C`)**
  - Floating, draggable **"Chapters"** button on the player (remembers its relative position across default, theater, and fullscreen views; sits below YouTube's overlays).
  - Scrolling chapter list with video summary, live active-chapter highlighting, one-click seek, **Regenerate** action, and click-outside-to-close.
- **Seek-Bar Segments & Persistent Hover Preview**
  - Draws real chapter segments on YouTube's seek bar with a hover chapter label positioned above YouTube's preview stack that stays visible even when the mouse sits still.
  - Also renders a collapsible chapter panel under the video.
- **Native Chapters Support**
  - Videos that already have creator chapters cost zero Gemini requests - the sidebar reads YouTube's native chapters straight from the page (and fills in seek-bar segments if YouTube didn't draw them).
- **Local Caching & Durable Backups**
  - Results are cached in `chrome.storage.local` (up to 500 videos) so revisiting a video never spends another request.
  - Automatically backs up the full cache to `Downloads/YT Auto Chapters/archive.json`, plus manual **Export** and non-destructive **Import** in Settings.
- **Always English**
  - Chapter titles and summaries are returned in natural English regardless of the video's spoken language.

---

## Quick Start

### Prerequisites

- [Node.js](https://nodejs.org/) (v18+)
- [pnpm](https://pnpm.io/)

### Build & Load Unpacked

```bash
git clone https://github.com/mkhlz/yt-auto-chapters.git
cd yt-auto-chapters
pnpm install
pnpm build
```

Then in Chrome, Brave, Edge, or any Chromium browser:

1. Open `chrome://extensions` (or `brave://extensions`).
2. Disable any other AI YouTube chapter extension if installed (see [Known Interactions](#known-interactions)).
3. Enable **Developer mode** (top right).
4. Click **Load unpacked** and select `build/chrome-mv3-prod`.
5. Open the extension popup or **Options** page to configure your preferred method:
   - **Gemini web (free):** Works out of the box if you're signed into [gemini.google.com](https://gemini.google.com).
   - **Gemini API:** Paste your key from [aistudio.google.com/apikey](https://aistudio.google.com/apikey) and click **Test key and list models**.

---

## Usage

| Action | How |
| --- | --- |
| Generate chapters | Click **Generate Chapters** under the video (or upload `.srt`/`.vtt` subtitles) |
| Toggle in-player sidebar | Click the floating **Chapters** button or press `Shift+C` |
| Reposition the Chapters button | Drag it anywhere inside the player (saved per relative position) |
| Regenerate chapters | Open the sidebar and click **Regenerate** |
| Inspect generation details | Hover over the sidebar title (shows method, model, subtitle flag, timestamp) |
| Export / Import / Backup | Open the extension's **Options** page |

---

## Project Structure

```text
├── src/
│   ├── background.ts        # MV3 service worker: routing, Gemini API, sectioned long videos, caching
│   ├── content.tsx          # YouTube watch-page UI: seek-bar segments, hover label, sidebar, panel
│   ├── contents/
│   │   └── gemini.ts        # Content script for extension-opened Gemini web windows (#yac-<id>)
│   ├── chapters.ts          # Shared types, prompts, JSON schemas, method routing, timestamp parsing
│   ├── subtitles.ts         # .srt / .vtt parser and compact transcript builder
│   ├── archive.ts           # Auto-backup to Downloads and non-destructive JSON import/export
│   ├── settings-form.tsx    # Shared settings UI for popup and options page
│   ├── options.tsx          # Full extension options page
│   ├── popup.tsx            # Toolbar popup
│   └── style.css            # Tailwind styles
├── tests/
│   ├── extension.spec.ts    # Playwright E2E tests (mocked YouTube player, hover stability, sidebar, SPA)
│   ├── sections.spec.ts     # Long-video sectioning & fake Gemini API tests
│   ├── subtitles.spec.ts    # .srt / .vtt parsing & transcript tests
│   ├── chunks.spec.ts       # Timeline chunking & offset normalization tests
│   └── archive.spec.ts      # Backup/import/export tests
├── docs/
│   └── DESIGN_NOTES.md      # Deep-dive engineering notes, bug post-mortems, and architecture rationale
└── assets/
    └── icon.png             # Extension icon
```

---

## Development & Testing

```bash
# Watch build for active development (load build/chrome-mv3-dev unpacked)
pnpm dev

# Type-check with TypeScript
pnpm typecheck

# Run Playwright test suite
pnpm test:e2e

# Production build & package
pnpm build
pnpm package
```

---

## Known Interactions

- **Native YouTube chapters:** Detected automatically on every navigation; no duplicate generation button or panel is shown.
- **SponsorBlock:** Fully compatible; the floating Chapters button avoids flex-row collisions with SponsorBlock's player controls.
- **Other AI chapter extensions:** Keep only one enabled at a time so they don't compete for the same YouTube player DOM containers.

For detailed engineering notes - including the seek-bar hover bug analysis, MV3 service worker safeguards, why a minimized window is the practical floor for web mode, and long-video sectioning internals - see [docs/DESIGN_NOTES.md](docs/DESIGN_NOTES.md).

---

## Credits & License

Originally forked from [Auto Chapters for YouTube](https://github.com/MohammadRRamis/summarize-youtube-videos) by MohammadRRamis (MIT), which provided the initial YouTube player DOM mounting and seek-bar rendering base. See [NOTICE](NOTICE) for attribution details.

Licensed under the [GNU General Public License v3.0 (GPL-3.0)](LICENSE).
