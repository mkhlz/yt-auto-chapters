# Design & Engineering Notes

This document preserves the architectural decisions, edge cases, and root-cause analyses behind **YT Auto Chapters**. For installation and usage, see the main [README](../README.md).

---

## Where It Came From

Started as a fork of [Auto Chapters for YouTube](https://github.com/MohammadRRamis/summarize-youtube-videos) (MIT). That extension's DOM work — mounting into YouTube's player, drawing chapter segments on the seek bar, and rendering the panel under the video — is the base this project builds on, and its "drive the Gemini web app in a tab" idea survives as one of the two generation methods here.

Everything else grew out of running the original for a day and hitting its rough edges one at a time: a hover label that vanished the instant the mouse stopped moving, a button that jumped around whenever another extension's button so much as twitched, and no way to fall back to something more reliable when the free path had a bad day.

---

## The Hover Bug, in Full

This took two attempts to actually fix, and the reason why is instructive.

The upstream extension wrote the chapter name straight into one of YouTube's own tooltip elements. YouTube clears that element's text a moment after the mouse stops moving (as part of its own preview-tooltip lifecycle), which wiped out the borrowed name right along with it — so the label only ever looked like it worked while the mouse was actively moving.

- **First fix:** Stop touching YouTube's tooltip; draw the name in our own element, positioned from wherever YouTube's preview tooltip currently is. This didn't work either, for a subtler reason: the position was still _derived from_ whether that tooltip was currently visible, and YouTube hides its own tooltip on the same "mouse went idle" schedule. Same bug, one layer down.
- **Second fix (the actual one):** It turned out the extension's own remount logic was the real culprit. The chapter UI re-scans and rebuilds itself on _any_ nearby DOM mutation — and YouTube's tooltip mutates constantly while you hover the seek bar. Every rebuild unconditionally tore down and recreated the hover event listeners, and that teardown cleared the hover state as a side effect. While the mouse kept moving, a fresh `mousemove` re-populated the label before anyone would notice; the instant it stopped, nothing re-triggered it after the next teardown, so it just stayed cleared. The fix was to make that rebuild idempotent: skip it entirely when the underlying element hasn't actually changed. There is a regression test (`tests/extension.spec.ts`) that fires a burst of unrelated mutations with the mouse held still, specifically so this can't quietly come back.

### Hover Label Placement

**Where the label goes** took four tries. YouTube's preview is a vertical stack, and measured on a real player it reads top to bottom:

1. `"Pull up for precise seeking"` hint
2. 5px gap
3. Preview thumbnail
4. 14px gap
5. Timestamp
6. 19px gap
7. Seek bar

Below the thumbnail landed on the timestamp (which YouTube renders in a different element on different videos, so the first fix, which cleared one of them, missed on the other). Inside the thumbnail covered the preview image. None of the gaps fit a 25px label. The only free space is above the whole stack, so that's where it goes — clamped to stay inside the player, falling back to the thumbnail's bottom edge only on a player too short to fit it above. The placement math was verified on the live page at the left edge, middle, and right edge of the bar, against every element in the stack.

---

## The Button Getting Stuck on "Generating chapters..."

Gemini can answer with a plain-text refusal or error instead of chapters (e.g., *"I seem to be encountering an error. Can I try something else for you?"* on an otherwise ordinary short video). That text never matches the JSON parser looking for chapters, and the Gemini-tab content script (`src/contents/gemini.ts`) previously had no other way to notice Gemini was done responding — it just kept quietly waiting for JSON until the background worker's multi-minute timeout expired.

**The fix (second attempt):** The first version treated "the page's text stopped changing for 5 seconds" as Gemini being done, which broke healthy runs on real videos: Gemini keeps its **Stop** button on screen while it watches a video and can sit for 20+ seconds with no page text changing (measured: text static from second 1 to second 21, JSON appearing at 21, Stop disappearing at 22).

The signal that actually means done is that **Stop** button going away. While it's up, the script keeps waiting regardless of text activity. Once it has been seen and then disappears, a short settle period with still no valid JSON means the answer isn't coming, and that's reported immediately with a short excerpt of what Gemini said. If the Stop button is never seen at all (e.g., Gemini restyled or relabeled it), it falls back to plain text quiescence with a 90-second window.

Two additional defensive layers were added alongside this:

- **Content-script backstop:** Guards against Manifest V3 service worker termination mid-request (an MV3 worker can be killed while a long `await` is pending without cleanly rejecting the message port).
- **Periodic staleness check:** Re-evaluates a stuck `"Generating chapters..."` button even if no new page activity or storage events arrive.

---

## The Gemini Window Not Closing

Exposed by the quiescence fix above: on _any_ failure, the background worker used to unconditionally un-minimize and focus the Gemini window "so the user can see what went wrong." Once refusals were caught in seconds instead of minutes, the window started popping open for every ordinary refusal.

Fixed by making the decision explicit: a structured result flags whether the window is actually worth keeping open (only actionable failures like *"not signed in"* or *"couldn't find the composer/send button"*). Everything else — success or an ordinary Gemini refusal — closes the window automatically.

### Why a Minimized Window Is the Practical Floor

`chrome.offscreen` (which creates a document with no OS window or tab) is restricted to static HTML files bundled inside the extension itself and cannot load external URLs like `gemini.google.com`. There is no supported MV3 API to run a real JS-executing third-party page with zero OS-level footprint.

Talking directly to Gemini web's private, undocumented RPC endpoints was considered and rejected: it bypasses the UI, risks account flagging, and breaks silently on contract changes. If a minimized window is ever undesirable, the **Gemini API** method runs with zero windows at all.

---

## Evolution of the Sidebar Button

The sidebar's toggle button moved three times before settling on its current design:

1. **Inside `.ytp-right-controls`:** Got shoved around by SponsorBlock's hover-expanding buttons in the same flex row.
2. **Floating dark circle on the player:** Solved displacement, but a 65%-opacity dark circle nearly vanished over dark scenes. Added a light ring and drop shadow, verified against live video frames.
3. **Actions row under the video:** Guaranteed contrast against YouTube's chrome, but required scrolling on larger players and an unlabeled icon wasn't self-explanatory.
4. **Back to floating on the player — with label, dragging, and proper z-index:** Keeps the ring-and-shadow contrast fix, adds a `"Chapters"` text label, sits at `z-index: 58` (below YouTube's `.ytp-overlays-container` at `59` so it never blocks end screens, ad overlays, or fullscreen titles), and can be dragged anywhere in the player (clamped above the control bar). Its position is saved as a fraction of the available player area so it scales cleanly between default, theater, and fullscreen views.

---

## Caching & Metadata Schema

Generating chapters costs a Gemini request (API call or web chat), so `generate()` in `src/background.ts` checks `chrome.storage.local` by `videoId` first and returns cached results immediately. The only way to spend a new request on an already-chaptered video is the sidebar's explicit **Regenerate** button.

- **Persistence:** Stored on disk in `chrome.storage.local` (no expiry, private to this extension).
- **Eviction:** Capped at the newest 500 videos (`MAX_STORED_RESULTS` in `src/chapters.ts`); oldest entries drop first.
- **Metadata (`ChapterMetadata` in `src/chapters.ts`):**
  - `method`: `"api"` or `"web"` (whichever actually produced the result).
  - `model`: Exact model ID (for API results).
  - `fromSubtitles`: `true` if generated from a user-supplied `.srt`/`.vtt` file.
  - `usedFallback`: `true` if the primary method failed and fallback produced the result.
  - `generatedAt` / `capturedAt`: Generation timestamp.
  - `promptVersion`: Incremented whenever the prompt materially changes.
  - `extensionVersion`: Build version from `manifest.json`.
  - `videoTitle` & `videoDurationSeconds`: Captured at generation time.

Hovering the sidebar title displays a human-readable summary of this metadata (method, model, timestamp).

---

## Backups, Recovery & Concurrency Fixes

Uninstalling an unpacked extension or clearing browser site data wipes `chrome.storage.local`. To prevent losing saved chapters:

- **Automatic archive:** After each successful generation, the full cache is written to `Downloads/YT Auto Chapters/archive.json` (overwriting one fixed file and erasing its download-shelf entry so it doesn't clutter history). Can be toggled off or triggered on demand via **"Back up now"** in settings.
- **Non-destructive Import/Export:** Import lives on the full Options page (toolbar popups close as soon as a native file picker takes focus) and **never overwrites existing chapters** — it only fills in missing or empty entries. Accepts the extension's archive format, a plain `videoId -> result` map, or an array of `{ videoId, chapters, summary }` rows.
- **Clear confirmation:** Clearing the cache explicitly confirms first.

Two bugs uncovered and fixed while building this:

- **Empty results were cached as successes:** When Gemini returned an empty chapter list, saving it could overwrite good chapters on Regenerate and cause repeated retries. Empty answers are now treated as failures (preserving prior chapters and allowing fallback to run).
- **Concurrent save races:** Two concurrent generations finishing together could overwrite each other's cache writes. Cache writes are now serialized strictly one at a time.

---

## Long Videos (>3 Hours)

Per Google's video-understanding documentation, Gemini models with a 1M-token context window can process video up to roughly **3 hours** at default resolution. Beyond that, the model doesn't necessarily error out, but chapters in the back half become thin or unreliable.

- **Sectioned API processing:** Videos over 3 hours are split into ~90-minute sections (short trailing tails are folded into the preceding section) using `videoMetadata` (`startOffset` / `endOffset`) on the video part. Each section is requested sequentially, shifted onto the full timeline, clamped to its range, deduplicated across cuts, and normalized whether the model returns section-relative or whole-video timestamps. Failing sections retry once (except bad-key or quota errors), and a short text-only call merges the section summaries.
- **API-only-for-long-videos default:** *"Use my API key only for videos over 3 hours"* is enabled by default so short videos always use the free web method and never spend API quota. Routing is handled by one pure function (`chooseMethods` in `src/chapters.ts`) covered by unit tests across all combinations of settings and durations.
- **Web-mode confirmation:** Without an API key, clicking Generate Chapters on a >3-hour video asks for confirmation first and explains the 3-hour context limit.
- **Scaled timeouts:** `computeProcessingTimeoutMs` in `src/chapters.ts` scales request timeouts with video (or section) duration.
- **Free API tier daily cap:** Google's free API tier allows roughly 8 hours of video processing per day. If quota is exhausted mid-run, partial sections are discarded rather than saved.

---

## Known Interactions with Other Extensions

- **Videos with native YouTube chapters:** Detected fresh on every navigation (not cached). No "Generate Chapters" button or duplicate under-video panel is rendered, while the sidebar still mounts and reads the creator's chapters directly from the page (YouTube's chapter panel markup or description timestamp links). Seek-bar segments are drawn only if YouTube's own bar is undivided.
- **SponsorBlock:** Safe to run alongside this extension. Storage and messaging are isolated by the browser, and floating the Chapters button avoids flex-row collisions with SponsorBlock's controls.
- **Other AI chapter extensions:** Do not run alongside the original *Auto Chapters for YouTube* or similar extensions — they target the same player containers and will stomp on each other's DOM.
- **Extensions targeting `.ytp-chapters-container`:** When hiding YouTube's default undivided seek-bar segment, this extension hides only YouTube's own native segment markup specifically, leaving any third-party elements untouched.
