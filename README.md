# YT Auto Chapters

A private browser extension that watches a YouTube video with Gemini and adds
chapters to it, on videos that don't already have any. Real segments on the
seek bar, a hover preview that actually stays on screen, and a sidebar you
can jump around from without leaving the video.

It exists because the free extensions that already do this are either
fragile, single-method, or both, and the paid ones ask for a subscription to
do something that costs a few cents in API calls. This does one method for
free and one with your own key, whichever you'd rather trust, with the other
as a fallback.

## Where it came from

Started as a fork of [Auto Chapters for
YouTube](https://github.com/MohammadRRamis/summarize-youtube-videos) (MIT).
That extension's DOM work - mounting into YouTube's player, drawing chapter
segments on the seek bar, the panel under the video - is the base this
project builds on, and its "drive the Gemini web app in a tab" idea survives
as one of the two generation methods here. Everything else grew out of
running the original for a day and hitting its rough edges one at a time:
a hover label that vanished the instant the mouse stopped moving, a button
that jumped around whenever another extension's button so much as twitched,
and no way to fall back to something more reliable when the free path had a
bad day.

## What it does

- **Two ways to generate chapters**, picked in the extension's options page:
  - **Gemini web (free).** Opens a background, minimized, unfocused window
    (not a tab you'll see or a window that steals focus), asks Gemini to
    watch the video, and reads back its answer. The chat lands in your
    normal Gemini history, so it doubles as an archive of every video you've
    run this on. The window always closes itself once it's done - on
    success, and on a failure that's fully explained by its own error
    message (Gemini refusing or erroring). It only stays open, un-minimized
    and focused, for a failure you could actually do something about by
    looking at the page yourself (a sign-in wall, a layout it doesn't
    recognize) - see "The Gemini window not closing" below for why this
    needed fixing at all, and why a minimized window is close to the
    practical floor for how unobtrusive this can be made.
  - **Gemini API (your key).** Calls `generativelanguage.googleapis.com`
    directly with a key from
    [aistudio.google.com/apikey](https://aistudio.google.com/apikey), passing
    the YouTube URL straight to the model and asking for structured JSON
    back. No tab, no window, just a request.
  - Either one can be primary, with the other as an automatic fallback.
    A real model dropdown in settings shows a starting list before you've
    entered a key, and your key's actual available models after you test it.
- **A hover label that survives sitting still.** Point at a spot on the seek
  bar and the chapter name shows up above YouTube's preview (clear of the thumbnail, the
  "Pull up for precise seeking" hint and the timestamp) - and stays
  there whether or not the mouse ever moves again, which took genuinely more
  effort than it should have (see below).
- **A sidebar**, opened from a labeled "Chapters" button floating in the
  corner of the player itself (visible with the video, no scrolling to the
  actions row underneath needed) or with `Shift+C`: every chapter, its
  timestamp, and the video's summary, all in one scrolling list. Click a
  chapter to jump to it. The one currently playing is highlighted and the
  sidebar follows it. Click outside the sidebar to close it. Works in
  fullscreen, unlike the panel under the video.
- **A panel under the video too**, toggled by the same button that starts
  generation - it reads "Generate Chapters" until there's something to show,
  then becomes "Show chapters" / "Hide chapters".
- **Regenerate**, in the sidebar, for when the first pass produced weak or
  wrong chapters.
- Chapters always come back in English, translated rather than
  transliterated, regardless of what language the video is actually in.
- **Videos that already have chapters work too**, without spending a
  request on them. The sidebar reads the creator's own chapters straight
  out of the page (YouTube's native chapter panel markup when present, or
  the timestamp links in the description as a fallback) and shows them the
  same way as generated ones, minus the Regenerate action, which doesn't
  apply to something Gemini never produced. The seek bar depends on what
  YouTube itself did: some videos have chapters only in YouTube's chapter
  panel while YouTube still draws one undivided segment on its own seek bar.
  On those, this draws its own segments (and hover label) from the
  creator's chapters. Where YouTube's own bar is already divided, it's left
  alone.

## The hover bug, in full

This is worth writing down because it took two attempts to actually fix, and
the reason why is instructive.

The upstream extension wrote the chapter name straight into one of YouTube's
own tooltip elements. YouTube clears that element's text a moment after the
mouse stops moving (as part of its own preview-tooltip lifecycle), which
wiped out the borrowed name right along with it - so the label only ever
looked like it worked while the mouse was actively moving.

**First fix:** stop touching YouTube's tooltip; draw the name in our own
element, positioned from wherever YouTube's preview tooltip currently is.
This didn't work either, for a subtler reason: the position was still
_derived from_ whether that tooltip was currently visible, and YouTube hides
its own tooltip on the same "mouse went idle" schedule. Same bug, one layer
down.

**Second fix, the actual one:** it turned out the extension's own remount
logic was the real culprit. The chapter UI re-scans and rebuilds itself on
_any_ nearby DOM mutation - and YouTube's tooltip mutates constantly while
you hover the seek bar. Every rebuild unconditionally tore down and
recreated the hover event listeners, and that teardown cleared the hover
state as a side effect. While the mouse kept moving, a fresh `mousemove`
re-populated the label before anyone would notice; the instant it stopped,
nothing re-triggered it after the next teardown, so it just stayed cleared.
The fix was to make that rebuild idempotent: skip it entirely when the
underlying element hasn't actually changed. There's a regression test
(`tests/extension.spec.ts`) that fires a burst of unrelated mutations with
the mouse held still, specifically so this can't quietly come back.

**Where the label goes** took four tries, and the reason is worth keeping.
YouTube's preview is a stack, and measured on a real player it reads, top to
bottom: the "Pull up for precise seeking" hint, a 5px gap, the thumbnail, a
14px gap, the timestamp, a 19px gap, the seek bar. Below the thumbnail landed
on the timestamp (which YouTube renders in a different element on different
videos, so the first fix, which cleared one of them, missed on the other).
Inside the thumbnail covered the preview image, which is the thing being
looked at. None of the gaps fit a 25px label. The only free space is above
the whole stack, so that's where it goes, clamped to stay inside the player,
falling back to the thumbnail's bottom edge only on a player too short to
fit it above. The placement math was checked on the live page at the left
edge, middle and right edge of the bar, against every element in the stack.

## The button getting stuck on "Generating chapters..."

The actual cause, once tracked down: Gemini can answer with a plain-text
refusal or error instead of chapters - "I seem to be encountering an error.
Can I try something else for you?" is a real one it gives, on an otherwise
completely ordinary short video. That text never matches the JSON parser
looking for chapters, and the Gemini-tab content script (`src/contents/
gemini.ts`) had no other way to notice Gemini was actually done responding -
it just kept quietly waiting for JSON that was never going to arrive, until
the background worker's own multi-minute timeout eventually gave up. That
timeout is accurate, but for something that plainly already finished, "wait
several minutes to time out" reads exactly like being stuck.

**The fix, second attempt.** The first version treated "the page's text
stopped changing for 5 seconds" as Gemini being done, and that was wrong. It
broke a healthy run on a real video: Gemini keeps its Stop button on screen
for as long as it's working, and while it watches a video it can sit for 20+
seconds with that button up and not one character of page text changing
(measured: text static from second 1 to second 21, the JSON appearing at 21,
Stop disappearing at 22). The check fired at about 5 seconds, reported a
failure, and the window closed with no chapters.

The signal that actually means done is that Stop button going away. While
it's up, the script keeps waiting no matter what the text does. Once it has
been seen and then gone, a short settle period with still no valid JSON
means the answer isn't coming, and that's reported immediately with a short
excerpt of what Gemini said ("Gemini did not return chapters: 'I seem to be
encountering an error.'"). If the Stop button is never seen at all (Gemini
restyled or relabeled it), it falls back to plain text quiescence, but with
a 90 second period instead of 5, long enough to outlast that silent stretch.

Two more defensive layers went in alongside this, for failure modes that
aren't specific to Gemini refusing:

- A backstop on the content script's own side, in case the background
  service worker is killed mid-request without ever calling back (a real
  MV3 failure mode - a service worker can be terminated while a long await
  is pending, and the message port doesn't always report that cleanly). The
  button no longer waits on a promise that might never resolve at all.
- A periodic check for a button stuck on "Generating chapters..." with
  nothing left to react to it - no new page activity, no storage change -
  so a truly stale in-flight state still gets re-evaluated instead of
  sitting there until something else happens to touch the page.

## The Gemini window not closing

Related to the bug above, and exposed by fixing it: the window is supposed
to close itself once it's done, but the code that decided that had a bug -
on _any_ failure, it unconditionally un-minimized and focused the window
"so the user can see what went wrong," with no way to tell that from a
success. Before the quiescence fix, most runs either succeeded or ran out
the multi-minute timeout, so this rarely got exercised. After it, Gemini
refusing or erroring is caught and reported in seconds instead of minutes -
which means this code path, and the bug in it, started running far more
often, and a window meant only for genuinely actionable failures (not
signed in, a layout it doesn't recognize) started popping back open for
every ordinary refusal too, whether or not you were watching for it.

Fixed by making the decision explicit instead of blanket: a structured
result now says outright whether the window is worth keeping open (only
"not signed in" and "couldn't find the page's own composer/send button" set
this - a failure the user could actually act on by looking at the page),
and everything else - success, or Gemini answering but not usefully -
closes it the same way a normal run would.

**On making it stealthier still:** the honest answer is that a minimized
window is close to the practical floor for what a normal browser extension
can do here. The API that would truly do better - `chrome.offscreen`, which
creates a document with no window or tab representation in the OS at all -
is restricted to a static HTML file bundled with the extension itself; its
own docs are explicit that the url can't point at an arbitrary external
site like gemini.google.com. There's no supported way to run a real,
JS-executing page for a third-party website with zero OS-level footprint.
The alternative that _would_ have no window at all - talking to whatever
private, undocumented API the Gemini web app itself calls, instead of
driving its actual UI - was considered and rejected: that's automating
around the interface rather than automating it, almost certainly against
Gemini's terms, fragile in a way a UI change wouldn't be (an API contract
changing silently, with no error page to notice), and a plausible way to
get the account it runs under flagged. If the minimized window ever becomes
the real blocker, the honest next step is the **Gemini API** method instead

- no window at all, at the cost of needing your own key.

## Improving the sidebar button

The sidebar's own toggle button has moved three times.

It started inside `.ytp-right-controls`, the player's own control row, where
it got shoved around by SponsorBlock's buttons (see "Known interactions
with other extensions" below). Fixed by giving it a fixed spot floating
directly on the player instead of sharing that row with anyone - which
solved the displacement problem but created a new one: it now had to stay
visible against whatever the video itself happened to be showing. A dark,
mostly-still scene made a dark 65%-opacity circle nearly disappear -
found by testing against an actual reported video, not just reasoning
about the CSS. A light ring and a drop shadow around it fixed that specific
case, verified by live-patching the button's style on the real page and
zooming in before and after.

That looked like the wrong battle to keep fighting - a floating button was
always going to need to work against arbitrary video content - so it moved
again, into the actions row under the video, next to Generate Chapters when
that button exists: rendered against YouTube's own UI chrome instead of the
video, contrast was never a question there.

That traded one problem for another it should have been obvious mattered
more: that row needs scrolling to reach on plenty of screens, especially
with a larger player, and an icon with no label gave no hint what it even
did - reported back directly as "I don't see the button" and "add text
explaining what it does." Settled by moving it back to floating on the
player (keeping the ring-and-shadow contrast fix from the first move) and
adding a "Chapters" text label next to the icon. Visible with the video
itself, no scrolling, and self-explanatory - the actions row's genuine
advantage (never fighting video content for contrast) turned out to matter
less than just being where the video already is.

The button is also draggable now. It was fixed in the top-left corner and sat
at z-index 65, above YouTube's own overlay layer (`.ytp-overlays-container`,
59), so anything YouTube showed in that corner (end screen cards, ad
overlays, the fullscreen title) was covered by it, and clicks meant for those
elements hit the button instead. It's now at 58, under YouTube's layers, and
you can drag it anywhere in the player to get it out of the way. The position
is remembered, stored as a fraction of the room it has to move in rather than
in pixels, so a spot picked in a small player is the same relative spot in
fullscreen, and it can't be dragged onto the control bar. A drag doesn't
count as a click, so it doesn't open the sidebar.

## Caching, so a video already done never costs another request

Generating chapters costs a Gemini request either way (an API call, or a
chat in your Gemini web history), so revisiting a video shouldn't ever
trigger a second one. It doesn't: `generate()` in `src/background.ts` checks
`chrome.storage.local` for that video's `videoId` before doing anything else,
and returns the cached result immediately if one exists. The content script
never even shows a "Generate Chapters" button for a video that already has a
cached result - it shows "Show chapters" instead, which just toggles the
panel, no network involved. The only way to spend a request on a video
that's already been done is the sidebar's explicit **Regenerate** button.

**Where it lives:** `chrome.storage.local`, under the key `videoId`. This is
the standard place for a browser extension to keep its own persistent data:

- It's written to disk, not memory, so it survives closing the browser,
  restarting the computer, or coming back ten days later - there's no
  expiry.
- It's private to this extension. No web page, and no other extension, can
  read or write it.
- It only goes away if you clear it yourself (the Clear button in the
  extension's settings), if you clear this extension's site data from the
  browser's own settings, or if you uninstall the extension.
- It's capped at the newest 500 videos (`MAX_STORED_RESULTS` in
  `src/chapters.ts`) so it can't grow without bound; the oldest ones are
  dropped first once you're past that.

**What's stored with each result** (`ChapterMetadata` in `src/chapters.ts`),
so a cached result from weeks ago can be told apart from what generating it
today would actually produce:

- `method` - `"api"` or `"web"`, whichever one actually produced this result
  (which can differ from your current primary setting, if fallback kicked
  in that time).
- `model` - the exact model id, for API-method results (the web method's
  effective model isn't something the page exposes).
- `usedFallback` - true if the configured primary failed for this request
  and the other method produced it instead.
- `generatedAt` - when, as a real timestamp (`capturedAt` is kept too, for
  older code paths, and is the same value).
- `promptVersion` - a number bumped every time the prompt materially
  changes (a new rule, the English-only change, a different response
  shape), so old chapters can be recognized as coming from an older prompt
  without needing to remember dates.
- `extensionVersion` - this build's version, useful if a quality issue turns
  out to be version-specific.
- `videoTitle` and `videoDurationSeconds` - captured at generation time.

Results from before this existed just don't have a `metadata` field - every
reader treats it as optional and falls back to the plain label that used to
be the only thing stored (`source`, still kept for that reason). Hovering
the sidebar's title shows this as a readable line (method, model, when).

## Backups, and what removing the extension does

Removing the extension (or clearing the browser's data) deletes everything in
its storage, including every saved chapter. That's what happened once: it was
removed and re-added, and every video's chapters were gone. Three things
exist so that doesn't cost anything again.

- **A backup file, written automatically.** After each successful
  generation, the whole cache is written to
  `Downloads\YT Auto Chapters\archive.json` (one fixed file, overwritten each
  time, and its entry is cleared from the browser's download list so it
  doesn't pile up there). It's outside the browser's own data, so it survives
  removing the extension. Turn it off in settings if you'd rather not have
  it; "Back up now" writes it on demand.
- **Export and Import**, in settings. Import lives on the full settings page
  (the toolbar popup closes the moment a file picker takes focus, taking the
  chosen file with it) and **never replaces chapters you already have**: a
  video that already has chapters is left alone, and only missing or empty
  ones are filled in. It accepts this extension's own archive, a plain map of
  results, or a plain list of `{ videoId, chapters, summary }` rows, and
  skips unusable entries instead of rejecting the whole file.
- **Clear asks first**, and says what it costs.

Chapters can also be rebuilt after the fact, because the free method leaves
every answer in your Gemini chat history: each chat contains the video link
and the JSON Gemini returned. That's how the 13 videos lost in that removal
were recovered, by loading each chat and reading its answer back out.

Two bugs found while looking into it:

- **Empty answers were being saved as results.** When Gemini answered with an
  empty chapter list (the prompt allows it, for a video it can't follow), that
  was stored as a successful result. Regenerate could therefore replace good
  chapters with nothing, and an empty entry reads as "not done", so the same
  video was asked about again, and then again. An empty answer is now a
  failure: nothing is saved, the previous chapters stay, and with fallback on
  the other method gets a try.
- **Concurrent saves could lose a result.** Every save reads the whole cache,
  adds one video, and writes it all back, so two finishing at the same moment
  would each start from the same copy and the later write would drop the
  other's video. Saves now run strictly one at a time.

## Long videos (films, documentaries, lectures)

Most videos comfortably fit within what one request can process. The one
real limit worth knowing about, straight from Google's own video-
understanding docs: **models with a 1M-token context window can process
video up to about 3 hours long**, at the default resolution setting (which
for video is already the setting that maximizes this - there's no extra
configuration needed to reach it). Past that, the model doesn't error out,
but it can lose track of the back half of the video, so chapters near the
end get thin or unreliable rather than the request failing outright.

What this extension does about it:

- **With a Gemini API key, a long video is processed in sections.** The API
  can be pointed at a time range of a video (`videoMetadata` with
  `startOffset` and `endOffset` on the video part), so anything over 3 hours
  is cut into sections of about 90 minutes (a short leftover is folded into
  the section before it, since a 5-minute tail has too little to chapter),
  each sent as its own request, one after another. Each section is told it's
  section N of M, covering a specific stretch, and to time everything from
  its own start. The answers are shifted onto the whole video's timeline and
  joined: chapters are clamped into their section, a chapter that continues
  across a cut isn't repeated, and if a section reports whole-video
  timestamps instead of section-relative ones, they're used as they are
  rather than shifted twice. A failing section is retried once (unless it's
  a bad key or an exhausted quota, which a retry can't fix), and one short
  text-only request combines the section summaries into one. The result is
  stored with how many sections it took.
- **The key is for long videos and nothing else, by default.** The setting
  "Use my API key only for videos over 3 hours" is on out of the box. With it
  on, every video that fits in one request uses the free Gemini website,
  whatever the main method says and even when the website fails, so a paid
  key can't be charged for something the free method handles. Over 3 hours
  with a key set, the API method runs first (sectioned), with the free
  website as the backup if it fails and fallback is on. Turn the setting off
  and the old behavior returns: your chosen main method, with the other as
  fallback, and a long video still goes to the API first because only the
  API can be given a time range. The routing is one pure function
  (`chooseMethods` in `src/chapters.ts`) with a test for every combination of
  settings and length. Nothing else spends the key either: the model-list
  check is free, and the summary-combining request only happens inside a
  sectioned run.
- **Without a key, it asks first.** The free web method hands Gemini the
  whole video, and past 3 hours the back half gets thin or missing, so
  clicking Generate Chapters on a video that long shows a confirmation that
  says so, and that adding an API key makes long videos work properly.
- **Timeouts scale with the video**, instead of a fixed one that could cut
  off a legitimately long-running request for a multi-hour film before
  Gemini finishes (`computeProcessingTimeoutMs` in `src/chapters.ts`, used by
  both methods). Each section gets its own, sized to the section.
- **The free API tier has its own daily cap** independent of any single
  video's length: about 8 hours of video processing per day. A 4-hour video
  uses 4 of those hours however it's sectioned, so a couple of long videos
  back to back on a free key can hit it. That isn't something this extension
  can see coming; it surfaces as the API's own quota error, and the sections
  already done are not kept (a partial set of chapters would be worse than
  none), so the whole video is retried from the start next time.

One thing not verified against the live API: the request format
(`videoMetadata` as a sibling of `fileData` in the same part, offsets as
strings like `"5400s"`) comes from Google's API reference, and the logic is
tested end to end against a fake API (`tests/sections.spec.ts`), but it
hasn't been run against the real one. The one thing the docs don't say is
whether timestamps in the answer are relative to the clip or to the original
video, which is why both are handled.

The free **Gemini web** method's own model choice and limits aren't something
this extension can inspect: whatever gemini.google.com can handle for a
pasted video link is what you get there.

## Known interactions with other extensions

- **Videos that already have real YouTube chapters.** Detected before
  anything is rendered. No Generate Chapters button (there's nothing to
  generate) and no panel under the video of this extension's own. The
  sidebar still mounts, reading the creator's own chapters straight out of
  YouTube's page instead of asking Gemini anything. Seek bar segments are
  drawn only when YouTube's own seek bar isn't already divided into
  chapters - on videos where the chapters exist only in YouTube's panel, it
  isn't, and nothing would show on the bar otherwise. This is all checked fresh every time the page
  changes, not cached, so it stays correct if a creator adds chapters to a
  video you'd already generated chapters for.
- **SponsorBlock.** Different purpose (segment skipping, plus its own
  optional community chapters), and safe to run alongside this extension.
  The one real interaction found: SponsorBlock's own buttons in the player's
  control row can insert or resize a sibling on hover, which used to shove
  this extension's sidebar button out from under the mouse because both
  lived in the same flex row. Fixed by giving the button its own fixed spot
  floating on the player instead of sharing that row with anyone (see
  "Improving the sidebar button" below for the rest of that button's story).
  Storage and messaging are fully isolated per extension by the browser
  itself, so there's no way for the two to collide on that front regardless.
- **Other "generate chapters with AI" extensions** (the original Auto
  Chapters for YouTube, or similar ones like "YouTube AI Chapters"). These
  are not meant to run at the same time as this one, or as each other - they
  all mount similar-looking UI into the same player areas and can stomp on
  one another's DOM. Keep exactly one enabled.
- **Anything else that mounts into YouTube's native chapter container**
  (`.ytp-chapters-container`). This extension hides YouTube's own default
  segment there while showing generated chapters, and used to do that by
  hiding _every_ element in that container it didn't recognize - which would
  have silently hidden anything another extension put there too. It now only
  ever hides YouTube's own native segment markup specifically, leaving
  anything else alone.

None of this is exhaustive; it's what turned up from reading the code and
testing against SponsorBlock and one other AI-chapters extension. If
something else conflicts, it's worth a look at `mountGeneratedChapterPanel`
and the mount-target finders in `src/content.tsx` first.

## Setup

```bash
pnpm install
pnpm build
```

Then in your browser (Chrome, Brave, Edge, or any other Chromium browser):

1. Open the extensions page (`chrome://extensions` works in all of them;
   Brave's own `brave://extensions` is the same page).
2. **If another "generate chapters with AI" extension is installed, disable
   it first** - see Known interactions above.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select `build/chrome-mv3-prod`.
5. Open the extension's popup or options page to choose a method:
   - Leave it on **Gemini web (free)** for no setup at all, or
   - Switch to **Gemini API**, paste a key from
     [aistudio.google.com/apikey](https://aistudio.google.com/apikey), and
     use "Test key and list models" to pick a model and confirm it works.
   - Fallback to the other method is on by default.

For active development, `pnpm dev` starts Plasmo's watch build in
`build/chrome-mv3-dev`; reload the unpacked extension after each change.

## How it works

- `src/content.tsx` runs on `youtube.com/watch` pages. It detects whether a
  video already has native chapters, shows the Generate Chapters button when
  it doesn't, and renders whatever chapters are stored for that video: seek
  bar segments, the hover label, the panel under the video, and the
  in-player sidebar.
- `src/background.ts` is the service worker. It owns both chapter methods,
  tries the configured primary one, falls back to the other if enabled, and
  caches results in `chrome.storage.local` (capped at the newest 500
  videos).
- `src/contents/gemini.ts` runs only in windows the background worker itself
  opens (tagged with a `#yac-<id>` hash), types the prompt into Gemini, and
  reads back its JSON answer. It never touches a Gemini tab it didn't open.
- `src/chapters.ts` holds everything both sides need to agree on: storage
  keys, prompt text, the JSON schema for the API's structured output, and
  timestamp parsing.
- `src/settings-form.tsx` is the shared options/popup UI.

## Status

- Chapter generation, both methods, with fallback: done.
- Seek bar segments, hover label, in-player sidebar, click-outside-to-close,
  panel toggle: done.
- `pnpm build` and `pnpm typecheck` are clean.
- `tests/extension.spec.ts` covers the UI against stored chapters (button
  states, seek bar segments, hover label persistence under DOM churn, the
  sidebar, SPA navigation) using a mocked YouTube page. It does not yet
  exercise the actual generation request end to end (would need to fake the
  Gemini API response and the Gemini web window), so a change to
  `background.ts` or `contents/gemini.ts` should still be checked by hand
  against a real video.
- Not submitted to any extension store; this stays a private, unpacked
  install.

## License

The retained upstream code (player DOM mounting, seek bar segment rendering)
is from `MohammadRRamis/summarize-youtube-videos`, MIT licensed as declared
on its Firefox Add-ons listing (the GitHub repository itself carries no
`LICENSE` file). Everything added here follows the same terms.
