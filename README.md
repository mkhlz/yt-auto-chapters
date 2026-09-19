# YT Auto Chapters

A private browser extension that adds chapters to YouTube videos that do not
already have them. It renders them as real chapter marks on the seek bar,
plus a chapter list in the player and under the video.

Started as a fork of [Auto Chapters for
YouTube](https://github.com/MohammadRRamis/summarize-youtube-videos) (MIT).
That extension's DOM injection work (mounting into YouTube's player, drawing
chapter segments on the seek bar) is the base this project builds on. Its
"drive the Gemini web app in a tab" idea is kept as one of two chapter
generation methods, alongside a proper Gemini API key path.

## Why fork instead of just using it

The upstream extension is free because it automates the Gemini website
instead of calling an API, so it needs no key. In practice it had two
problems:

1. **The hover fix.** Hovering the seek bar over a generated chapter should
   show the chapter name, but the name disappeared the moment the mouse
   stopped moving. YouTube periodically clears its own tooltip text, and the
   old code wrote the chapter name into that same YouTube element, so
   YouTube's own clear wiped it out a moment later.
2. **No way to use your own key.** When the Gemini website changes its
   layout, quota, or requires an extra click, the whole extension stops
   working with no fallback and no visibility into why.

## What's different here

- **Two chapter methods**, chosen in the extension's options:
  - **Gemini web (free).** Same idea as upstream: opens a background Gemini
    tab, asks it to watch the video, reads back the answer. The chat is
    saved in your normal Gemini history, so it doubles as an archive of
    every video you've generated chapters for.
  - **Gemini API (your key).** Calls `generativelanguage.googleapis.com`
    directly with an API key from
    [aistudio.google.com/apikey](https://aistudio.google.com/apikey),
    passing the YouTube URL straight to the model and asking for structured
    JSON output. No browser tab needed.
  - Either one can be set as primary, with the other as an automatic
    fallback if the primary fails (wrong key, quota, Gemini not signed in,
    page layout change, etc).
- **Hover fix.** The chapter name shown while hovering the seek bar is now
  drawn by our own element, positioned every animation frame from the
  tooltip's position, and only ever cleared by actually leaving the seek bar
  area. Whether or not YouTube's own tooltip text is present, the chapter
  name stays.
- **In-player chapter sidebar.** A list icon in the player's control bar (or
  `Shift+C`) opens a sidebar over the video with every chapter, its
  timestamp, and the video's summary. Clicking a chapter jumps to it. The
  currently playing chapter is highlighted and the sidebar auto-scrolls to
  follow it. This works in fullscreen, unlike the panel under the video.
- **Toggle button.** The page button now reads "Generate Chapters" only when
  there is nothing yet; once chapters exist it becomes "Show chapters" /
  "Hide chapters" for the panel under the video, instead of a permanently
  disabled "Chapters generated" label.
- **Regenerate.** The sidebar has a "Regenerate" action if the first attempt
  produced weak or wrong chapters.

## Setup

```bash
pnpm install
pnpm build
```

Then in your browser (Chrome, Brave, Edge, or any other Chromium browser):

1. Open the extensions page (`chrome://extensions` works in all of them;
   Brave's own `brave://extensions` is the same page).
2. **If the original Auto Chapters for YouTube extension is installed,
   disable it first.** Both extensions inject the same kind of elements into
   the YouTube page and will conflict if both are active.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select `build/chrome-mv3-prod`.
5. Click the extension's icon (or open its options from the extensions page)
   to choose a method:
   - Leave it on **Gemini web (free)** to match the original extension's
     behavior with no setup, or
   - Switch to **Gemini API** and paste a key from
     [aistudio.google.com/apikey](https://aistudio.google.com/apikey), then
     use "Test key and list models" to confirm it works.
   - Fallback to the other method is on by default.

For active development, `pnpm dev` starts Plasmo's watch build in
`build/chrome-mv3-dev`; reload the unpacked extension after each change.

## How it works

- `src/content.tsx` runs on `youtube.com/watch` pages. It detects whether the
  video already has native chapters, shows the Generate Chapters button when
  it doesn't, and renders whatever chapters are stored for a video: seek bar
  segments, the hover label, the panel under the video, and the in-player
  sidebar.
- `src/background.ts` is the service worker. It owns both chapter methods,
  tries the configured primary one, falls back to the other if enabled, and
  caches the result in `chrome.storage.local` (capped at the newest 500
  videos).
- `src/contents/gemini.ts` runs only on tabs the background worker itself
  opens (tagged with a `#yac-<id>` hash), types the prompt into Gemini, and
  reads back its JSON answer. It never touches a Gemini tab it didn't open.
- `src/chapters.ts` holds everything both sides need to agree on: storage
  keys, the prompt text, the JSON schema for the API's structured output, and
  timestamp parsing.
- `src/settings-form.tsx` is the shared options/popup UI.

## Status

- Chapter generation, both methods, with fallback: done.
- Seek bar segments, hover label fix, in-player sidebar, panel toggle: done.
- `pnpm build` and `pnpm typecheck` are clean.
- `tests/extension.spec.ts` covers the UI against stored chapters (button
  states, seek bar segments, hover label persistence, the sidebar, SPA
  navigation) using a mocked YouTube page. It does not yet exercise the
  actual generation request end to end (would need to fake the Gemini API
  response and the Gemini web tab), so a change to `background.ts` or
  `contents/gemini.ts` should still be checked by hand against a real video.
- Not submitted to any extension store; this stays a private, unpacked
  install.

## License

The retained upstream code (player DOM mounting, seek bar segment rendering)
is from `MohammadRRamis/summarize-youtube-videos`, MIT licensed as declared
on its Firefox Add-ons listing (the GitHub repository itself carries no
`LICENSE` file). Everything added here follows the same terms.
