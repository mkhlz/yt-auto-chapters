import type { PlasmoCSConfig } from "plasmo"

import {
  BUTTON_POSITION_KEY,
  describeChapterResult,
  extractYoutubeVideoId,
  IN_FLIGHT_REQUESTS_KEY,
  IN_FLIGHT_TTL_MS,
  normalizeGeminiChapters,
  normalizeTimestamp,
  parseTimestampToSeconds,
  SAFE_MAX_VIDEO_SECONDS,
  SETTINGS_KEY,
  VIDEO_CHAPTERS_KEY,
  withSettingDefaults,
  type ButtonPosition,
  type ChapterMetadata,
  type GeminiChapter,
  type GenerateChaptersMessage,
  type GenerateChaptersResponse,
  type InFlightRequests,
  type Settings,
  type StoredGeminiChapterResults
} from "~chapters"
import { compactTranscript, parseSubtitles } from "~subtitles"

export const config: PlasmoCSConfig = {
  matches: ["https://www.youtube.com/*"]
}

const HOVER_LABEL_ID = "yac-hover-label"
const OVERLAY_ID = "yac-overlay"
const OVERLAY_BUTTON_ID = "yac-overlay-button"
const SUMMARY_BUTTON_HOST_ID = "plasmo-summarize-youtube-host"
const SUMMARY_BUTTON_ID = "plasmo-summarize-youtube-button"
const SUBTITLE_BUTTON_ID = "plasmo-summarize-youtube-subtitle-button"
const SUBTITLE_INPUT_ID = "plasmo-summarize-youtube-subtitle-input"
const CHAPTER_PANEL_HOST_ID = "plasmo-summarize-youtube-chapters-host"
const CHAPTER_PANEL_ID = "plasmo-summarize-youtube-engagement-panel"
const CHAPTER_TOGGLE_HOST_ID = "plasmo-summarize-youtube-chapter-toggle-host"
const CHAPTER_TOGGLE_ID = "plasmo-summarize-youtube-chapter-toggle"
const CHAPTER_TIMELINE_ID = "plasmo-summarize-youtube-chapter-timeline"
const GENERATED_TIMELINE_HIDDEN_ATTR = "data-plasmo-generated-base-hidden"
const SUMMARY_BUTTON_STYLE_ID = "plasmo-summarize-youtube-style"
const URL_CHANGE_EVENT = "plasmo:urlchange"

let buttonResetTimeout: number | null = null
let historyListenersInstalled = false
let keyboardShortcutInstalled = false
let mutationObserverInstalled = false
let youtubeRefreshScheduled = false
let generatedChapterPanelOpen = false
let overlayOpen = false
// Where the user has dragged the Chapters button, or null for its default
// corner. Loaded once at startup and kept in sync across tabs.
let buttonPosition: ButtonPosition | null = null
// Chapter under the mouse while hovering the seek bar, or null when not hovering.
let hoveredChapterTitle: string | null = null
let hoverLabelFrame: number | null = null
let isHoveringProgressBar = false
// Last place (relative to the player) to draw the hover label, kept fresh by
// mouse movement and, when available, refined against YouTube's own preview
// tooltip. Never cleared just because that tooltip becomes hidden: YouTube
// hides its own preview after the mouse sits still for a moment, which is
// exactly the case this label needs to keep working through.
let hoverLabelAnchor: {
  below?: boolean
  left: number
  maxWidth?: number
  top: number
} | null = null
let generatedChapterMountSequence = 0
let generatedChapterSync: {
  callback: () => void
  chapters: ResolvedGeminiChapter[]
  video: HTMLVideoElement
} | null = null
let generatedChapterHoverSync: {
  clearHover: () => void
  handleDocumentMove: (event: MouseEvent) => void
  handleMove: (event: MouseEvent) => void
  progressBar: HTMLElement
} | null = null
let generatedChapterTooltipSync: {
  chapters: ResolvedGeminiChapter[]
  observer: MutationObserver
  tooltips: HTMLElement[]
} | null = null

const isYoutubeWatchPage = () =>
  window.location.hostname === "www.youtube.com" &&
  window.location.pathname === "/watch"

const getCurrentYoutubeVideoId = () =>
  extractYoutubeVideoId(window.location.href)

const injectButtonStyles = () => {
  if (document.getElementById(SUMMARY_BUTTON_STYLE_ID)) {
    return
  }

  const style = document.createElement("style")

  style.id = SUMMARY_BUTTON_STYLE_ID
  style.textContent = `
    #${SUMMARY_BUTTON_HOST_ID} {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-right: 8px;
      flex: 0 0 auto;
    }

    #${SUMMARY_BUTTON_ID},
    #${SUBTITLE_BUTTON_ID} {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 36px;
      padding: 0 16px;
      border-radius: 9999px;
      border: 0;
      background: #f2f2f2;
      color: #0f0f0f;
      font: 500 14px/1 "Roboto", "Arial", sans-serif;
      letter-spacing: 0.01em;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 160ms ease, color 160ms ease, box-shadow 160ms ease;
    }

    #${SUBTITLE_BUTTON_ID} {
      padding: 0 12px;
      font-size: 13px;
    }

    #${SUBTITLE_BUTTON_ID}[hidden],
    #${SUBTITLE_INPUT_ID} {
      display: none;
    }

    html[dark] #${SUMMARY_BUTTON_ID},
    html[dark] #${SUBTITLE_BUTTON_ID} {
      background: #272727;
      color: #f1f1f1;
    }

    #${SUMMARY_BUTTON_ID}:hover:not(:disabled),
    #${SUBTITLE_BUTTON_ID}:hover:not(:disabled) {
      background: #e5e5e5;
    }

    html[dark] #${SUMMARY_BUTTON_ID}:hover:not(:disabled),
    html[dark] #${SUBTITLE_BUTTON_ID}:hover:not(:disabled) {
      background: #3f3f3f;
    }

    #${SUMMARY_BUTTON_ID}:focus-visible,
    #${SUBTITLE_BUTTON_ID}:focus-visible {
      outline: 2px solid rgba(6, 95, 212, 0.38);
      outline-offset: 2px;
    }

    #${SUMMARY_BUTTON_ID}:disabled,
    #${SUBTITLE_BUTTON_ID}:disabled {
      cursor: default;
      opacity: 0.6;
    }

    #${SUMMARY_BUTTON_ID}[data-state="success"] {
      background: rgba(255, 0, 51, 0.08);
      box-shadow: inset 0 0 0 1px rgba(255, 0, 51, 0.12);
      color: #b91c1c;
    }

    html[dark] #${SUMMARY_BUTTON_ID}[data-state="success"] {
      background: rgba(255, 78, 78, 0.18);
      box-shadow: inset 0 0 0 1px rgba(255, 138, 138, 0.18);
      color: #ffb3b3;
    }

    #${SUMMARY_BUTTON_ID}[data-state="busy"] {
      background: rgba(255, 0, 51, 0.12);
      color: #b91c1c;
    }

    html[dark] #${SUMMARY_BUTTON_ID}[data-state="busy"] {
      background: rgba(255, 78, 78, 0.22);
      color: #ffc4c4;
    }

    #${SUMMARY_BUTTON_ID}[data-state="error"] {
      background: rgba(196, 18, 18, 0.12);
      color: #991b1b;
    }

    html[dark] #${SUMMARY_BUTTON_ID}[data-state="error"] {
      background: rgba(196, 18, 18, 0.22);
      color: #fecaca;
    }

    #${CHAPTER_TOGGLE_HOST_ID} {
      display: inline-flex;
      align-items: center;
      flex: 0 1 auto;
      min-width: 0;
      height: 56px;
      max-width: min(460px, 40vw);
      margin-left: 12px;
      padding: 0;
      box-sizing: border-box;
      color: white;
      align-self: center;
    }

    .ytp-left-controls #${CHAPTER_TOGGLE_HOST_ID} {
      align-self: center;
    }

    #${CHAPTER_TOGGLE_ID} {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 0;
      max-width: 100%;
      min-height: 24px;
      padding: 0 8px;
      box-sizing: border-box;
      border-radius: 12px;
      color: white;
      line-height: 1.2;
      opacity: 0.94;
    }

    #${CHAPTER_TOGGLE_ID} .ytp-chapter-title-prefix {
      flex: 0 0 auto;
      margin-right: 6px;
      color: rgba(255, 255, 255, 0.7);
      font-size: 14px;
      line-height: 1;
    }

    #${CHAPTER_TOGGLE_ID} .ytp-chapter-title-content {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    #${CHAPTER_TOGGLE_ID}[aria-expanded="true"] {
      opacity: 1;
    }

    #${CHAPTER_TIMELINE_ID} {
      position: absolute;
      inset: 0;
      display: flex;
      gap: 4px;
      height: 100%;
      pointer-events: none;
      z-index: 1;
    }

    #${CHAPTER_TIMELINE_ID} .plasmo-ai-chapter-segment {
      flex: var(--chapter-flex, 1) 1 0%;
      min-width: 0;
      height: 100%;
      position: relative;
      overflow: hidden;
    }

    #${CHAPTER_TIMELINE_ID} .plasmo-ai-chapter-segment .ytp-progress-bar-padding {
      display: none;
    }

    #${CHAPTER_TIMELINE_ID} .plasmo-ai-chapter-segment .ytp-progress-list {
      position: absolute;
      inset: 0;
      border-radius: inherit;
      overflow: hidden;
    }

    #${CHAPTER_TIMELINE_ID} .plasmo-ai-chapter-segment .ytp-play-progress,
    #${CHAPTER_TIMELINE_ID} .plasmo-ai-chapter-segment .ytp-load-progress,
    #${CHAPTER_TIMELINE_ID} .plasmo-ai-chapter-segment .ytp-hover-progress {
      left: 0;
      transform-origin: left center;
    }

    #${CHAPTER_TIMELINE_ID} .plasmo-ai-chapter-segment .ytp-hover-progress,
    #${CHAPTER_TIMELINE_ID} .plasmo-ai-chapter-segment .ytp-ad-progress-list {
      display: none;
    }

    #${CHAPTER_PANEL_HOST_ID} {
      display: block;
      width: 100%;
      margin-top: 12px;
      margin-bottom: 16px;
    }

    #${CHAPTER_PANEL_HOST_ID}[hidden] {
      display: none;
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-shell {
      display: block;
      border: 1px solid rgba(0, 0, 0, 0.08);
      border-radius: 16px;
      background: #fff;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
      overflow: hidden;
    }

    html[dark] #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-shell {
      border-color: rgba(255, 255, 255, 0.08);
      background: #0f0f0f;
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.32);
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      padding: 16px 16px 8px;
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-title {
      margin: 0;
      font: 600 20px/1.2 "Roboto", "Arial", sans-serif;
      color: #0f0f0f;
    }

    html[dark] #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-title {
      color: #f1f1f1;
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-close {
      border: 0;
      background: transparent;
      color: #606060;
      cursor: pointer;
      font: 500 13px/1 "Roboto", "Arial", sans-serif;
      padding: 6px 0;
    }

    html[dark] #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-close {
      color: #aaa;
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-summary {
      margin: 0;
      padding: 0 16px 12px;
      color: #606060;
      font: 400 14px/1.5 "Roboto", "Arial", sans-serif;
    }

    html[dark] #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-summary {
      color: #aaa;
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-panel-list {
      display: grid;
      padding: 0 8px 8px;
      gap: 2px;
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-item {
      display: grid;
      grid-template-columns: auto 1fr;
      align-items: center;
      gap: 12px;
      width: 100%;
      padding: 12px 8px;
      border: 0;
      border-radius: 12px;
      background: transparent;
      color: inherit;
      text-align: left;
      cursor: pointer;
      transition: background-color 160ms ease;
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-item:hover,
    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-item[data-active="true"] {
      background: rgba(0, 0, 0, 0.05);
    }

    html[dark] #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-item:hover,
    html[dark] #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-item[data-active="true"] {
      background: rgba(255, 255, 255, 0.08);
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-time {
      color: #606060;
      font: 500 13px/1.2 "Roboto", "Arial", sans-serif;
    }

    html[dark] #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-time {
      color: #aaa;
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-copy {
      display: grid;
      gap: 4px;
      min-width: 0;
    }

    #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: #0f0f0f;
      font: 500 14px/1.35 "Roboto", "Arial", sans-serif;
    }

    html[dark] #${CHAPTER_PANEL_HOST_ID} .plasmo-ai-native-chapter-title {
      color: #f1f1f1;
    }

    /* Chapter name on the seek bar preview, directly below the preview
       thumbnail and above the timestamp underneath. Our own element,
       positioned from the tooltip/mouse, so YouTube re-rendering its tooltip
       cannot wipe it. */
    #${HOVER_LABEL_ID} {
      position: absolute;
      z-index: 1010;
      max-width: 320px;
      padding: 3px 10px;
      border-radius: 6px;
      background: rgba(15, 15, 15, 0.9);
      color: #fff;
      font: 500 12.5px/1.3 "Roboto", "Arial", sans-serif;
      text-align: center;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
      /* top/left mark this label's bottom-center point by default. */
      transform: translate(-50%, -100%);
    }

    #${HOVER_LABEL_ID}[hidden] {
      display: none;
    }

    /* Lift YouTube's preview thumbnail and "Pull up for precise seeking" hint
       slightly while our chapter label is shown, opening clean space between
       the thumbnail and the timestamp underneath without moving the timestamp
       into the seek bar. Uses standalone translate so any transform YouTube
       sets stays intact. */
    .ytp-tooltip[data-yac-lifted="true"] .ytp-tooltip-bg,
    .ytp-tooltip[data-yac-lifted="true"] .ytp-tooltip-edu {
      translate: 0 -24px;
    }

    /* Overlay chapter sidebar inside the player. */
    #${OVERLAY_ID} {
      position: absolute;
      /* Below and in line with the chapters button in the top-left corner,
         rather than the opposite corner from it. */
      top: 56px;
      left: 10px;
      bottom: 64px;
      z-index: 65;
      display: flex;
      flex-direction: column;
      width: min(340px, 45%);
      border-radius: 12px;
      background: rgba(15, 15, 15, 0.86);
      backdrop-filter: blur(8px);
      color: #f1f1f1;
      font-family: "Roboto", "Arial", sans-serif;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
      overflow: hidden;
    }

    #${OVERLAY_ID}[hidden] {
      display: none;
    }

    #${OVERLAY_ID} .yac-overlay-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px 12px 8px 16px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    }

    #${OVERLAY_ID} .yac-overlay-title {
      flex: 1 1 auto;
      margin: 0;
      font: 600 16px/1.2 "Roboto", "Arial", sans-serif;
    }

    #${OVERLAY_ID} .yac-overlay-action {
      border: 0;
      border-radius: 6px;
      padding: 6px 8px;
      background: transparent;
      color: #aaa;
      font: 500 12px/1 "Roboto", "Arial", sans-serif;
      cursor: pointer;
    }

    #${OVERLAY_ID} .yac-overlay-action:hover {
      background: rgba(255, 255, 255, 0.1);
      color: #fff;
    }

    /* Summary and the chapter list scroll together in here; only the header
       above stays fixed. */
    #${OVERLAY_ID} .yac-overlay-body {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
    }

    #${OVERLAY_ID} .yac-overlay-summary {
      margin: 0;
      padding: 10px 16px;
      color: #bbb;
      font: 400 13px/1.45 "Roboto", "Arial", sans-serif;
      border-bottom: 1px solid rgba(255, 255, 255, 0.1);
    }

    #${OVERLAY_ID} .yac-overlay-list {
      padding: 6px;
    }

    #${OVERLAY_ID} .yac-overlay-item {
      display: grid;
      grid-template-columns: 64px 1fr;
      align-items: baseline;
      gap: 8px;
      width: 100%;
      padding: 9px 10px;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: inherit;
      text-align: left;
      cursor: pointer;
    }

    #${OVERLAY_ID} .yac-overlay-item:hover {
      background: rgba(255, 255, 255, 0.1);
    }

    #${OVERLAY_ID} .yac-overlay-item[data-active="true"] {
      background: rgba(255, 0, 51, 0.22);
    }

    #${OVERLAY_ID} .yac-overlay-time {
      color: #3ea6ff;
      font: 500 13px/1.3 "Roboto", "Arial", sans-serif;
      font-variant-numeric: tabular-nums;
    }

    #${OVERLAY_ID} .yac-overlay-item-title {
      font: 400 14px/1.35 "Roboto", "Arial", sans-serif;
    }

    /* Floating on the player itself, not in the actions row under the video:
       that row needs scrolling to reach on plenty of screens, and this
       button needs to be visible with zero scrolling, right by the video.
       (It lived in that row briefly; moved back for exactly this reason.)
       Labeled with text now too, since an icon alone didn't say what it
       does. The ring plus shadow is the fix for the contrast problem a
       floating button has that a button in the page's own UI chrome
       doesn't: a plain dark fill nearly disappeared against a dark, still
       video scene in testing. The ring holds up against dark video content,
       the fill against light content, the shadow separates it from either. */
    #${OVERLAY_BUTTON_ID} {
      position: absolute;
      top: 10px;
      left: 10px;
      /* Below YouTube's own overlay layer (.ytp-overlays-container is 59) on
         purpose: at 65 this sat on top of whatever YouTube showed in the
         same corner (end screen cards, ad overlays, the fullscreen title)
         and swallowed the clicks meant for it. Below it, YouTube's own UI
         wins wherever the two overlap. */
      z-index: 58;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 32px;
      padding: 0 12px 0 10px;
      border: 0;
      border-radius: 16px;
      background: rgba(15, 15, 15, 0.85);
      box-shadow:
        0 0 0 1.5px rgba(255, 255, 255, 0.55),
        0 1px 5px rgba(0, 0, 0, 0.55);
      color: #fff;
      font: 500 13px/1 "Roboto", "Arial", sans-serif;
      white-space: nowrap;
      cursor: grab;
      touch-action: none;
      user-select: none;
      opacity: 1;
      transition: opacity 160ms ease;
    }

    #${OVERLAY_BUTTON_ID}[data-dragging="true"] {
      cursor: grabbing;
      transition: none;
    }

    /* Follow YouTube's own control-fade so this doesn't linger over the
       video once the native controls have hidden themselves. */
    #movie_player.ytp-autohide #${OVERLAY_BUTTON_ID} {
      opacity: 0;
      pointer-events: none;
    }

    #${OVERLAY_BUTTON_ID} svg {
      width: 18px;
      height: 18px;
      fill: #fff;
      flex: 0 0 auto;
    }

    #${OVERLAY_BUTTON_ID}[aria-pressed="true"] {
      background: rgba(255, 0, 51, 0.75);
    }
  `

  document.head.append(style)
}

const isVisible = (element: Element | null): element is HTMLElement => {
  if (!(element instanceof HTMLElement)) {
    return false
  }

  const rect = element.getBoundingClientRect()

  return rect.width > 0 && rect.height > 0
}

const isExtensionManagedNode = (node: Node | null) => {
  if (!node) {
    return false
  }

  const element = node instanceof Element ? node : node.parentElement

  if (!element) {
    return false
  }

  if (
    element.id === SUMMARY_BUTTON_HOST_ID ||
    element.id === CHAPTER_PANEL_HOST_ID ||
    element.id === CHAPTER_TOGGLE_HOST_ID ||
    element.id === CHAPTER_TIMELINE_ID ||
    element.id === SUMMARY_BUTTON_STYLE_ID ||
    element.id === HOVER_LABEL_ID ||
    element.id === OVERLAY_ID ||
    element.id === OVERLAY_BUTTON_ID
  ) {
    return true
  }

  return Boolean(
    element.closest(
      `#${SUMMARY_BUTTON_HOST_ID}, #${CHAPTER_PANEL_HOST_ID}, #${CHAPTER_TOGGLE_HOST_ID}, #${CHAPTER_TIMELINE_ID}, #${SUMMARY_BUTTON_STYLE_ID}, #${HOVER_LABEL_ID}, #${OVERLAY_ID}, #${OVERLAY_BUTTON_ID}`
    )
  )
}

const shouldIgnoreMutation = (mutation: MutationRecord) => {
  if (isExtensionManagedNode(mutation.target)) {
    return true
  }

  const changedNodes = [
    ...Array.from(mutation.addedNodes),
    ...Array.from(mutation.removedNodes)
  ]

  return changedNodes.length > 0 && changedNodes.every(isExtensionManagedNode)
}

const findYoutubeActionRow = () => {
  const selectors = [
    "ytd-watch-metadata #top-level-buttons-computed",
    "#above-the-fold #top-level-buttons-computed",
    "#actions-inner #top-level-buttons-computed"
  ]

  for (const selector of selectors) {
    const match = document.querySelector(selector)

    if (isVisible(match)) {
      return match
    }
  }

  return null
}

const updateSummaryButton = (
  label: string,
  state: "busy" | "error" | "idle" | "success",
  disabled: boolean
) => {
  const button = document.getElementById(
    SUMMARY_BUTTON_ID
  ) as HTMLButtonElement | null

  if (!button) {
    return
  }

  button.textContent = label
  button.dataset.state = state
  button.disabled = disabled
  button.setAttribute("aria-busy", String(state === "busy"))

  const subtitleButton = document.getElementById(
    SUBTITLE_BUTTON_ID
  ) as HTMLButtonElement | null

  if (subtitleButton) {
    subtitleButton.disabled = disabled || state === "busy"
    subtitleButton.hidden = state === "success"
  }
}

const syncSummaryButtonState = async () => {
  const videoId = getCurrentYoutubeVideoId()

  if (!videoId) {
    updateSummaryButton("Generate Chapters", "idle", false)

    return
  }

  const [inFlight, storedResults] = await Promise.all([
    getLocalStorageValue<InFlightRequests>(IN_FLIGHT_REQUESTS_KEY),
    getLocalStorageValue<StoredGeminiChapterResults>(VIDEO_CHAPTERS_KEY)
  ])

  if (isRequestInFlight(inFlight, videoId)) {
    updateSummaryButton("Generating chapters...", "busy", true)

    return
  }

  const chapterResult = storedResults?.[videoId]

  if (chapterResult && chapterResult.chapters.length > 0) {
    // Ready: the button now toggles the chapter list under the video.
    updateSummaryButton(
      generatedChapterPanelOpen ? "Hide chapters" : "Show chapters",
      "success",
      false
    )

    return
  }

  updateSummaryButton("Generate Chapters", "idle", false)
}

const isRequestInFlight = (
  inFlight: InFlightRequests | undefined,
  videoId: string
) => {
  const startedAt = inFlight?.[videoId]

  return (
    typeof startedAt === "number" && Date.now() - startedAt < IN_FLIGHT_TTL_MS
  )
}

const scheduleButtonReset = () => {
  if (buttonResetTimeout !== null) {
    window.clearTimeout(buttonResetTimeout)
  }

  buttonResetTimeout = window.setTimeout(() => {
    void syncSummaryButtonState()
  }, 2200)
}

const sendMessage = <TResponse,>(message: unknown) =>
  new Promise<TResponse>((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response: TResponse) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message))

        return
      }

      resolve(response)
    })
  })

// Backstop for a background worker that dies mid-request without ever
// calling back (a real MV3 failure mode: the service worker can be killed
// while a long await is pending, and the message port doesn't always report
// that cleanly). Without this the button waits on a promise that may never
// resolve at all. ms should match how long a legitimate request can actually
// take, not be some arbitrary shorter guess, or this fires on real work.
const withTimeout = <TValue,>(
  promise: Promise<TValue>,
  ms: number,
  message: string
) =>
  new Promise<TValue>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms)

    promise.then(
      (value) => {
        window.clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        window.clearTimeout(timer)
        reject(error)
      }
    )
  })

const getLocalStorageValue = <TValue,>(key: string) =>
  new Promise<TValue | undefined>((resolve, reject) => {
    chrome.storage.local.get([key], (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message))

        return
      }

      resolve(result[key] as TValue | undefined)
    })
  })

const setLocalStorageValue = <TValue,>(key: string, value: TValue) =>
  new Promise<void>((resolve, reject) => {
    chrome.storage.local.set({ [key]: value }, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message))

        return
      }

      resolve()
    })
  })

const hasDescriptionTimestampLinks = () => {
  const description = document.querySelector(
    "#description, ytd-watch-metadata #description-inline-expander, ytd-text-inline-expander#description-inline-expander"
  )

  if (!description) {
    return false
  }

  const timestampLinks = Array.from(description.querySelectorAll("a")).filter(
    (link) => parseTimestampToSeconds(link.textContent?.trim() ?? "") !== null
  )

  return timestampLinks.length >= 3
}

const hasNativeYoutubeChapters = () => {
  const nativeSelectors = [
    "ytd-macro-markers-list-renderer",
    "ytd-macro-markers-list-item-renderer",
    'ytd-engagement-panel-section-list-renderer[target-id*="chapter"]',
    'ytd-engagement-panel-section-list-renderer[target-id*="macro-markers"]'
  ]

  return (
    nativeSelectors.some((selector) => {
      const match = document.querySelector(selector)

      return Boolean(match && !isExtensionManagedNode(match))
    }) || hasDescriptionTimestampLinks()
  )
}

// Reads the creator's own chapters back out of YouTube's own UI, for the
// sidebar on videos that already have real chapters. The seek bar and the
// panel under the video are left alone entirely on these videos — YouTube's
// own versions of both are already there and already correct; only the
// sidebar is genuinely additive (one click away, works in fullscreen).
const extractNativeChaptersFromMarkers = (): GeminiChapter[] => {
  const chapters: GeminiChapter[] = []

  for (const item of Array.from(
    document.querySelectorAll("ytd-macro-markers-list-item-renderer")
  )) {
    const timeText = item
      .querySelector<HTMLElement>("#details #time, #time")
      ?.textContent?.trim()
    const titleText = item
      .querySelector<HTMLElement>("#details h3")
      ?.textContent?.trim()
    const start = timeText ? normalizeTimestamp(timeText) : null

    if (!start || !titleText) {
      continue
    }

    chapters.push({ start, title: titleText })
  }

  return chapters
}

// Fallback for videos where chapters exist only as plain timestamp links in
// the description (never promoted to YouTube's own native chapter feature),
// which is how hasDescriptionTimestampLinks recognizes them too. Each
// qualifying line is assumed to read like "0:00 Intro" or "0:00 - Intro".
const DESCRIPTION_TIMESTAMP_LINE = /^(\d{1,2}:)?\d{1,2}:\d{2}\b/

const extractNativeChaptersFromDescription = (): GeminiChapter[] => {
  const description = document.querySelector<HTMLElement>(
    "#description, ytd-watch-metadata #description-inline-expander, ytd-text-inline-expander#description-inline-expander"
  )

  if (!description) {
    return []
  }

  const chapters: GeminiChapter[] = []

  for (const rawLine of (description.innerText ?? "").split("\n")) {
    const line = rawLine.trim()
    const match = line.match(DESCRIPTION_TIMESTAMP_LINE)

    if (!match) {
      continue
    }

    const start = normalizeTimestamp(match[0])
    const title = line
      .slice(match[0].length)
      .replace(/^[\s\-–—:|]+/, "")
      .trim()

    if (!start || !title) {
      continue
    }

    chapters.push({ start, title })
  }

  return chapters
}

const extractNativeChapters = () => {
  const fromMarkers = extractNativeChaptersFromMarkers()

  return normalizeGeminiChapters(
    fromMarkers.length > 0
      ? fromMarkers
      : extractNativeChaptersFromDescription()
  )
}

type ResolvedGeminiChapter = GeminiChapter & {
  endSeconds: number
  startSeconds: number
}

const getVideoElement = () =>
  document.querySelector("video") as HTMLVideoElement | null

const getVideoDurationSeconds = () => {
  const video = getVideoElement()
  const durationText = document
    .querySelector<HTMLElement>(".ytp-time-duration")
    ?.textContent?.trim()
  const sliderMaxValue = Number(
    document
      .querySelector<HTMLElement>(".ytp-progress-bar")
      ?.getAttribute("aria-valuemax") ?? ""
  )

  if (video && Number.isFinite(video.duration) && video.duration > 0) {
    return Math.floor(video.duration)
  }

  const parsedDuration = durationText
    ? parseTimestampToSeconds(durationText)
    : null

  if (parsedDuration !== null) {
    return parsedDuration
  }

  if (Number.isFinite(sliderMaxValue) && sliderMaxValue > 0) {
    return Math.floor(sliderMaxValue)
  }

  return null
}

const resolveGeminiChapters = (
  chapters: GeminiChapter[],
  durationSeconds: number | null
) => {
  const baseChapters = chapters
    .map((chapter) => {
      const startSeconds = parseTimestampToSeconds(chapter.start)
      const explicitEndSeconds = chapter.end
        ? parseTimestampToSeconds(chapter.end)
        : null

      if (startSeconds === null) {
        return null
      }

      return {
        ...chapter,
        explicitEndSeconds,
        startSeconds
      }
    })
    .filter(
      (
        chapter
      ): chapter is GeminiChapter & {
        explicitEndSeconds: number | null
        startSeconds: number
      } => chapter !== null
    )

  if (baseChapters.length === 0) {
    return []
  }

  const derivedDuration = Math.max(
    durationSeconds ?? 0,
    ...baseChapters.map(
      (chapter) => chapter.explicitEndSeconds ?? chapter.startSeconds
    )
  )

  return baseChapters.map((chapter, index) => {
    const nextChapter = baseChapters[index + 1]
    const fallbackEnd = nextChapter
      ? nextChapter.startSeconds
      : Math.max(derivedDuration, chapter.startSeconds + 1)
    const endSeconds = Math.max(
      chapter.startSeconds + 1,
      chapter.explicitEndSeconds ?? fallbackEnd
    )

    return {
      endSeconds,
      startSeconds: chapter.startSeconds,
      ...(chapter.end ? { end: chapter.end } : {}),
      start: chapter.start,
      title: chapter.title
    }
  })
}

const getCurrentResolvedChapter = (
  chapters: ResolvedGeminiChapter[],
  currentTime: number
) => {
  return (
    chapters.find((chapter, index) => {
      const isLastChapter = index === chapters.length - 1

      if (isLastChapter) {
        return currentTime >= chapter.startSeconds
      }

      return (
        currentTime >= chapter.startSeconds && currentTime < chapter.endSeconds
      )
    }) ?? chapters[0]
  )
}

const findChapterPanelMountTarget = () => {
  const selectors = [
    "#secondary-inner",
    "#meta-contents",
    "ytd-watch-metadata",
    "#above-the-fold",
    "#secondary",
    "#related"
  ]

  for (const selector of selectors) {
    const match = document.querySelector(selector)

    if (match instanceof HTMLElement) {
      return match as HTMLElement
    }
  }

  return null
}

const findChapterToggleMountTarget = () => {
  const selectors = [".ytp-time-display", ".ytp-left-controls"]

  for (const selector of selectors) {
    const match = document.querySelector(selector)

    if (match instanceof HTMLElement) {
      return match
    }
  }

  return null
}

const findChapterTimelineMountTarget = () => {
  const selectors = [".ytp-chapters-container", ".ytp-progress-bar"]

  for (const selector of selectors) {
    const match = document.querySelector(selector)

    if (match instanceof HTMLElement) {
      return match
    }
  }

  return null
}

const restoreGeneratedTimelineBaseSegments = (root: ParentNode = document) => {
  for (const baseSegment of Array.from(
    root.querySelectorAll<HTMLElement>(
      `[${GENERATED_TIMELINE_HIDDEN_ATTR}="true"]`
    )
  )) {
    const previousDisplay = baseSegment.dataset.plasmoOriginalDisplay ?? ""

    if (previousDisplay) {
      baseSegment.style.display = previousDisplay
    } else {
      baseSegment.style.removeProperty("display")
    }

    delete baseSegment.dataset.plasmoOriginalDisplay
    baseSegment.removeAttribute(GENERATED_TIMELINE_HIDDEN_ATTR)
  }
}

const removeGeneratedChapterUi = () => {
  document.getElementById(CHAPTER_PANEL_HOST_ID)?.remove()
  document.getElementById(CHAPTER_TOGGLE_HOST_ID)?.remove()
  document.getElementById(CHAPTER_TIMELINE_ID)?.remove()
  removeOverlay()
  setGeneratedTimelineTooltipTitle("")

  restoreGeneratedTimelineBaseSegments()

  for (const generatedTimelineHost of Array.from(
    document.querySelectorAll<HTMLElement>(
      `.ytp-chapters-container[data-plasmo-generated="true"]`
    )
  )) {
    if (!generatedTimelineHost.querySelector(`#${CHAPTER_TIMELINE_ID}`)) {
      generatedTimelineHost.remove()
    }
  }
}

const unbindGeneratedChapterSync = () => {
  if (!generatedChapterSync) {
    return
  }

  const { callback, video } = generatedChapterSync

  video.removeEventListener("timeupdate", callback)
  video.removeEventListener("seeking", callback)
  video.removeEventListener("loadedmetadata", callback)
  video.removeEventListener("durationchange", callback)

  generatedChapterSync = null
}

const unbindGeneratedChapterHoverSync = () => {
  if (!generatedChapterHoverSync) {
    return
  }

  const { clearHover, handleDocumentMove, handleMove, progressBar } =
    generatedChapterHoverSync

  document.removeEventListener("mousemove", handleDocumentMove, true)
  progressBar.removeEventListener("mouseenter", handleMove)
  progressBar.removeEventListener("mousemove", handleMove)
  progressBar.removeEventListener("mouseleave", clearHover)

  clearHover()
  generatedChapterHoverSync = null
}

const unbindGeneratedChapterTooltipSync = () => {
  generatedChapterTooltipSync?.observer.disconnect()
  generatedChapterTooltipSync = null
}

const seekVideoToTimestamp = (timestamp: string) => {
  const targetSeconds = parseTimestampToSeconds(timestamp)
  const video = getVideoElement()

  if (targetSeconds === null || !video) {
    return
  }

  video.currentTime = targetSeconds
  void video.play().catch(() => undefined)
}

const setGeneratedChapterPanelVisibility = (isOpen: boolean) => {
  generatedChapterPanelOpen = isOpen

  const host = document.getElementById(CHAPTER_PANEL_HOST_ID)
  const toggle = document.getElementById(CHAPTER_TOGGLE_ID)

  if (host instanceof HTMLElement) {
    host.hidden = !isOpen
  }

  if (toggle instanceof HTMLButtonElement) {
    toggle.setAttribute("aria-expanded", String(isOpen))
  }
}

// The upstream extension wrote the chapter name into YouTube's own tooltip
// nodes. Depending on the player build those nodes are hidden or missing, and
// YouTube rewrites them on its own schedule, so the name flickered and
// vanished once the mouse stopped. Instead we own a label element and keep it
// pinned above YouTube's preview tooltip on every animation frame while the
// seek bar is hovered.
const getHoverLabel = (player: HTMLElement) => {
  let label = document.getElementById(HOVER_LABEL_ID)

  if (!label) {
    label = document.createElement("div")
    label.id = HOVER_LABEL_ID
    label.hidden = true
  }

  if (label.parentElement !== player) {
    player.append(label)
  }

  return label
}

const findVisiblePreviewTooltip = (player: HTMLElement) => {
  for (const tooltip of Array.from(
    player.querySelectorAll<HTMLElement>(".ytp-tooltip")
  )) {
    const style = getComputedStyle(tooltip)

    if (style.display === "none" || style.visibility === "hidden") {
      continue
    }

    // Only the seek preview carries a thumbnail or a timestamp text.
    const anchor =
      tooltip.querySelector<HTMLElement>(".ytp-tooltip-bg") ??
      tooltip.querySelector<HTMLElement>(".ytp-tooltip-text")

    if (anchor && isVisible(anchor)) {
      return tooltip
    }
  }

  return null
}

const clearLiftedPreviewTooltips = () => {
  for (const tooltip of Array.from(
    document.querySelectorAll<HTMLElement>(
      '.ytp-tooltip[data-yac-lifted="true"]'
    )
  )) {
    delete tooltip.dataset.yacLifted
  }
}

const positionHoverLabel = () => {
  hoverLabelFrame = null

  const player = document.getElementById("movie_player")

  if (!player) {
    return
  }

  const label = getHoverLabel(player)

  if (!hoveredChapterTitle) {
    label.hidden = true
    clearLiftedPreviewTooltips()

    return
  }

  const playerRect = player.getBoundingClientRect()
  const tooltip = findVisiblePreviewTooltip(player)

  // Refine against YouTube's own preview when it happens to be showing: it
  // places the chapter title directly under the preview thumbnail and above
  // the timestamp underneath, lifting the thumbnail + hint slightly so
  // nothing overlaps. When the tooltip isn't showing (idle mouse), fall back
  // to the last computed anchor rather than hiding the label.
  if (tooltip) {
    const tooltipRect = tooltip.getBoundingClientRect()
    const thumbnail = tooltip.querySelector<HTMLElement>(".ytp-tooltip-bg")
    const hasThumbnail = Boolean(thumbnail && isVisible(thumbnail))
    const thumbnailRect = hasThumbnail
      ? thumbnail!.getBoundingClientRect()
      : tooltipRect
    const timestampEl = [
      tooltip.querySelector<HTMLElement>(
        ".ytp-tooltip-progress-bar-pill-time-stamp"
      ),
      tooltip.querySelector<HTMLElement>(".ytp-tooltip-text"),
      tooltip.querySelector<HTMLElement>(".ytp-tooltip-text-wrapper")
    ].find((element) => isVisible(element))

    if (hasThumbnail && timestampEl) {
      tooltip.dataset.yacLifted = "true"

      const timestampRect = timestampEl.getBoundingClientRect()

      hoverLabelAnchor = {
        left: thumbnailRect.left + thumbnailRect.width / 2 - playerRect.left,
        // Bottom edge sits 5px above the timestamp; the CSS lift moves the
        // thumbnail + hint up 24px to leave clean breathing room above it.
        top: timestampRect.top - playerRect.top - 5,
        maxWidth: 320
      }
    } else if (hasThumbnail) {
      delete tooltip.dataset.yacLifted
      hoverLabelAnchor = {
        below: true,
        left: thumbnailRect.left + thumbnailRect.width / 2 - playerRect.left,
        top: thumbnailRect.bottom - playerRect.top + 6,
        maxWidth: 320
      }
    } else {
      delete tooltip.dataset.yacLifted
      hoverLabelAnchor = {
        left: tooltipRect.left + tooltipRect.width / 2 - playerRect.left,
        top: tooltipRect.top - playerRect.top - 6,
        maxWidth: 320
      }
    }
  }

  if (!hoverLabelAnchor) {
    hoverLabelFrame = window.requestAnimationFrame(positionHoverLabel)

    return
  }

  if (label.textContent !== hoveredChapterTitle) {
    label.textContent = hoveredChapterTitle
  }

  label.style.maxWidth = hoverLabelAnchor.maxWidth
    ? `${hoverLabelAnchor.maxWidth}px`
    : ""
  label.style.transform = hoverLabelAnchor.below
    ? "translate(-50%, 0)"
    : "translate(-50%, -100%)"
  label.hidden = false

  // Needs the label's real size, which only exists once it's shown with its
  // text and width limit applied.
  const labelWidth = label.offsetWidth
  const labelHeight = label.offsetHeight
  const halfWidth = labelWidth / 2

  label.style.left = `${Math.min(
    Math.max(hoverLabelAnchor.left, halfWidth + 4),
    Math.max(halfWidth + 4, playerRect.width - halfWidth - 4)
  )}px`
  label.style.top = `${
    hoverLabelAnchor.below
      ? hoverLabelAnchor.top
      : Math.max(labelHeight + 4, hoverLabelAnchor.top)
  }px`

  // Keep following the mouse/tooltip until the hover ends.
  hoverLabelFrame = window.requestAnimationFrame(positionHoverLabel)
}

const setGeneratedTimelineTooltipTitle = (title: string) => {
  hoveredChapterTitle = title || null

  if (hoveredChapterTitle && hoverLabelFrame === null) {
    hoverLabelFrame = window.requestAnimationFrame(positionHoverLabel)
  }

  if (!hoveredChapterTitle) {
    if (hoverLabelFrame !== null) {
      window.cancelAnimationFrame(hoverLabelFrame)
      hoverLabelFrame = null
    }

    hoverLabelAnchor = null
    clearLiftedPreviewTooltips()

    const label = document.getElementById(HOVER_LABEL_ID)

    if (label) {
      label.hidden = true
    }
  }
}

const setGeneratedTimelineHoverPreview = (hoveredSeconds: number | null) => {
  let hoveredChapterTitle = ""

  for (const segment of Array.from(
    document.querySelectorAll<HTMLElement>(".plasmo-ai-chapter-segment")
  )) {
    const hoverProgress = segment.querySelector<HTMLElement>(
      ".ytp-hover-progress"
    )
    const startSeconds = Number(segment.dataset.startSeconds ?? "0")
    const endSeconds = Number(segment.dataset.endSeconds ?? startSeconds)
    const durationSeconds = Math.max(1, endSeconds - startSeconds)
    const isHovered =
      hoveredSeconds !== null &&
      hoveredSeconds >= startSeconds &&
      hoveredSeconds < endSeconds

    if (hoverProgress) {
      hoverProgress.style.display = isHovered ? "block" : "none"
      hoverProgress.style.transform = isHovered
        ? `scaleX(${Math.min(
            1,
            Math.max(0, (hoveredSeconds - startSeconds) / durationSeconds)
          )})`
        : "scaleX(0)"
    }

    if (isHovered) {
      hoveredChapterTitle = segment.dataset.chapterTitle ?? ""
    }
  }

  setGeneratedTimelineTooltipTitle(hoveredChapterTitle)
}

const syncGeneratedTimelineTooltipFromTimestamp = (
  chapters: ResolvedGeminiChapter[]
) => {
  // Only refine while the mouse is on the seek bar. The tooltip time is more
  // precise than the mouse position in YouTube's "pull up for precise
  // seeking" mode. A missing or unreadable time never clears the label; the
  // mouseleave handler owns that.
  if (!isHoveringProgressBar) {
    return
  }

  const player = document.getElementById("movie_player")
  const previewTooltip = player ? findVisiblePreviewTooltip(player) : null
  const tooltipTimestamp = (
    document
      .querySelector<HTMLElement>(".ytp-tooltip-progress-bar-pill-time-stamp")
      ?.textContent?.trim() ||
    previewTooltip
      ?.querySelector<HTMLElement>(".ytp-tooltip-text")
      ?.textContent?.trim() ||
    ""
  ).split(/\s/)[0]

  const hoveredSeconds = tooltipTimestamp
    ? parseTimestampToSeconds(tooltipTimestamp)
    : null

  if (hoveredSeconds === null) {
    return
  }

  const durationSeconds = getVideoDurationSeconds()

  if (durationSeconds !== null) {
    setGeneratedTimelineHoverPreview(Math.min(hoveredSeconds, durationSeconds))

    return
  }

  setGeneratedTimelineTooltipTitle(
    getCurrentResolvedChapter(chapters, hoveredSeconds).title
  )
}

const updateGeneratedChapterUiState = (chapters: ResolvedGeminiChapter[]) => {
  const video = getVideoElement()
  const toggle = document.getElementById(CHAPTER_TOGGLE_ID)
  const activeChapter = getCurrentResolvedChapter(
    chapters,
    video?.currentTime ?? 0
  )
  const currentTime = video?.currentTime ?? 0
  const bufferedEnd =
    video && video.buffered.length > 0
      ? video.buffered.end(video.buffered.length - 1)
      : currentTime

  if (toggle instanceof HTMLButtonElement && activeChapter) {
    const content = toggle.querySelector<HTMLElement>(
      ".ytp-chapter-title-content"
    )

    if (content) {
      content.textContent = activeChapter.title
    } else {
      toggle.textContent = activeChapter.title
    }

    toggle.title = activeChapter.title
  }

  for (const item of Array.from(
    document.querySelectorAll<HTMLElement>(".plasmo-ai-native-chapter-item")
  )) {
    item.dataset.active = String(
      item.dataset.startSeconds === String(activeChapter?.startSeconds)
    )
  }

  for (const item of Array.from(
    document.querySelectorAll<HTMLElement>(".yac-overlay-item")
  )) {
    const isActive =
      item.dataset.startSeconds === String(activeChapter?.startSeconds)

    // Follow playback in the sidebar, but only when the chapter changes so a
    // user scrolling the list is not yanked back every timeupdate.
    if (isActive && item.dataset.active !== "true" && overlayOpen) {
      scrollOverlayListTo(item)
    }

    item.dataset.active = String(isActive)
  }

  for (const segment of Array.from(
    document.querySelectorAll<HTMLElement>(".plasmo-ai-chapter-segment")
  )) {
    const startSeconds = Number(segment.dataset.startSeconds ?? "0")
    const endSeconds = Number(segment.dataset.endSeconds ?? startSeconds)
    const durationSeconds = Math.max(1, endSeconds - startSeconds)
    const playedRatio = Math.min(
      1,
      Math.max(0, (currentTime - startSeconds) / durationSeconds)
    )
    const bufferedRatio = Math.min(
      1,
      Math.max(0, (bufferedEnd - startSeconds) / durationSeconds)
    )
    const playProgress =
      segment.querySelector<HTMLElement>(".ytp-play-progress")
    const loadProgress =
      segment.querySelector<HTMLElement>(".ytp-load-progress")

    segment.dataset.active = String(
      segment.dataset.startSeconds === String(activeChapter?.startSeconds)
    )

    if (playProgress) {
      playProgress.style.transform = `scaleX(${playedRatio})`
      playProgress.style.backgroundSize = "100% 100%"
      playProgress.style.backgroundPositionX = "0px"
    }

    if (loadProgress) {
      loadProgress.style.transform = `scaleX(${bufferedRatio})`
    }
  }
}

const bindGeneratedChapterSync = (chapters: ResolvedGeminiChapter[]) => {
  const video = getVideoElement()

  if (!video) {
    unbindGeneratedChapterSync()

    return
  }

  // mountGeneratedChapterPanel runs on every unrelated DOM mutation nearby
  // (YouTube's own tooltip updates while scrubbing, for one), which is far
  // more often than the video element or the chapters actually change. Skip
  // the pointless remove-and-reattach when it's already the right video,
  // just keep the callback's chapters current (Regenerate replaces them).
  if (generatedChapterSync?.video === video) {
    generatedChapterSync.chapters = chapters
    generatedChapterSync.callback()

    return
  }

  unbindGeneratedChapterSync()

  // sync IS generatedChapterSync (not a copy): mutating
  // generatedChapterSync.chapters above must be visible to this callback's
  // closure, since the callback stays registered across remounts.
  const sync: {
    callback: () => void
    chapters: ResolvedGeminiChapter[]
    video: HTMLVideoElement
  } = {
    callback: () => undefined,
    chapters,
    video
  }

  sync.callback = () => {
    updateGeneratedChapterUiState(sync.chapters)
  }

  video.addEventListener("timeupdate", sync.callback)
  video.addEventListener("seeking", sync.callback)
  video.addEventListener("loadedmetadata", sync.callback)
  video.addEventListener("durationchange", sync.callback)

  generatedChapterSync = sync
  sync.callback()
}

const bindGeneratedChapterHoverSync = (chapters: ResolvedGeminiChapter[]) => {
  const progressBar = document.querySelector<HTMLElement>(".ytp-progress-bar")
  const hoverActivationTopInset = 18
  const hoverActivationBottomInset = 6

  if (!progressBar) {
    unbindGeneratedChapterHoverSync()

    return
  }

  // This is the actual fix for the hover label vanishing: mountGeneratedChapterPanel
  // re-runs on every unrelated DOM mutation nearby (YouTube's own tooltip
  // updates while scrubbing produce a constant stream of these), and used to
  // unconditionally tear down and rebuild the hover listeners every time.
  // Tearing down called clearHover() as part of cleanup, which wiped out the
  // in-progress hover the instant the mouse stopped moving: movement kept
  // re-triggering mutations that re-showed the label fast enough to look
  // fine, but the moment the mouse went still, nothing re-triggered it after
  // the next teardown, so it stayed cleared. Skip entirely when this is
  // already bound to the same progress bar element.
  if (generatedChapterHoverSync?.progressBar === progressBar) {
    return
  }

  unbindGeneratedChapterHoverSync()

  const clearHover = () => {
    isHoveringProgressBar = false
    setGeneratedTimelineHoverPreview(null)
  }

  const updateFromClientPosition = (clientX: number) => {
    const durationSeconds = getVideoDurationSeconds()
    const rect = progressBar.getBoundingClientRect()

    if (!durationSeconds || rect.width <= 0) {
      clearHover()

      return
    }

    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))

    isHoveringProgressBar = true

    // A position derived straight from the mouse, so the label has somewhere
    // to draw itself even before (or after) YouTube's own preview tooltip is
    // available. positionHoverLabel prefers the tooltip's own position when
    // it can find one.
    const player = document.getElementById("movie_player")

    if (player) {
      const playerRect = player.getBoundingClientRect()

      // The label's bottom edge, just above the bar. Only used until
      // YouTube's own preview appears, at which point it moves onto the
      // preview thumbnail instead.
      hoverLabelAnchor = {
        left: clientX - playerRect.left,
        top: rect.top - playerRect.top - 12
      }
    }

    setGeneratedTimelineHoverPreview(ratio * durationSeconds)
  }

  const handleMove = (event: MouseEvent) => {
    updateFromClientPosition(event.clientX)
  }

  const handleDocumentMove = (event: MouseEvent) => {
    const rect = progressBar.getBoundingClientRect()
    const isInsideProgressBar =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top - hoverActivationTopInset &&
      event.clientY <= rect.bottom + hoverActivationBottomInset

    if (!isInsideProgressBar) {
      // Entering through the activation zone above the bar never fires the
      // bar's mouseleave, so leaving the zone has to clear the hover here.
      if (isHoveringProgressBar && !(event.buttons & 1)) {
        clearHover()
      }

      return
    }

    updateFromClientPosition(event.clientX)
  }

  document.addEventListener("mousemove", handleDocumentMove, true)
  progressBar.addEventListener("mouseenter", handleMove)
  progressBar.addEventListener("mousemove", handleMove)
  progressBar.addEventListener("mouseleave", clearHover)
  progressBar.dataset.plasmoHoverSync = "true"

  generatedChapterHoverSync = {
    clearHover,
    handleDocumentMove,
    handleMove,
    progressBar
  }
}

const sameTooltipSet = (a: HTMLElement[], b: HTMLElement[]) =>
  a.length === b.length && a.every((element, index) => element === b[index])

const bindGeneratedChapterTooltipSync = (chapters: ResolvedGeminiChapter[]) => {
  const tooltips = Array.from(
    document.querySelectorAll<HTMLElement>("#movie_player .ytp-tooltip")
  )

  if (tooltips.length === 0) {
    unbindGeneratedChapterTooltipSync()

    return
  }

  // mountGeneratedChapterPanel re-runs on every unrelated DOM mutation
  // nearby, which a busy player (another extension updating its own overlay,
  // for one) can produce very often. Observing the same elements again on
  // every run would still work, but re-creating the MutationObserver that
  // often is wasteful; skip it when nothing actually changed.
  if (
    generatedChapterTooltipSync &&
    sameTooltipSet(generatedChapterTooltipSync.tooltips, tooltips)
  ) {
    generatedChapterTooltipSync.chapters = chapters
    syncGeneratedTimelineTooltipFromTimestamp(chapters)

    return
  }

  unbindGeneratedChapterTooltipSync()

  // sync IS generatedChapterTooltipSync (assigned below, before the observer
  // can possibly fire): see bindGeneratedChapterSync for why the callback
  // needs to read chapters off this shared object rather than close over the
  // parameter directly.
  let sync!: {
    chapters: ResolvedGeminiChapter[]
    observer: MutationObserver
    tooltips: HTMLElement[]
  }

  sync = {
    chapters,
    observer: new MutationObserver(() => {
      syncGeneratedTimelineTooltipFromTimestamp(sync.chapters)
    }),
    tooltips
  }

  for (const tooltip of tooltips) {
    sync.observer.observe(tooltip, {
      characterData: true,
      childList: true,
      subtree: true
    })
  }

  generatedChapterTooltipSync = sync
  syncGeneratedTimelineTooltipFromTimestamp(sync.chapters)
}

const createChapterButton = (chapter: ResolvedGeminiChapter) => {
  const button = document.createElement("button")
  const time = document.createElement("span")
  const label = document.createElement("span")

  button.type = "button"
  button.className = "plasmo-ai-native-chapter-item"
  time.className = "plasmo-ai-native-chapter-time"
  label.className = "plasmo-ai-native-chapter-title"
  button.dataset.startSeconds = String(chapter.startSeconds)

  time.textContent = chapter.end
    ? `${chapter.start} - ${chapter.end}`
    : chapter.start

  const copy = document.createElement("span")

  copy.className = "plasmo-ai-native-chapter-copy"
  label.textContent = chapter.title

  button.addEventListener("click", () => {
    seekVideoToTimestamp(chapter.start)
  })

  copy.append(label)
  button.append(time, copy)

  return button
}

const createGeneratedChapterPanel = (
  chapters: ResolvedGeminiChapter[],
  summary: string
) => {
  const panel = document.createElement("div")
  const header = document.createElement("div")
  const headerText = document.createElement("div")
  const title = document.createElement("h2")
  const closeButton = document.createElement("button")
  const list = document.createElement("div")

  panel.id = CHAPTER_PANEL_ID
  panel.className = "plasmo-ai-native-panel-shell"
  panel.setAttribute("role", "dialog")
  panel.setAttribute("aria-label", "Generated chapters")
  header.className = "plasmo-ai-native-panel-header"
  title.className = "plasmo-ai-native-panel-title"
  closeButton.className = "plasmo-ai-native-panel-close"
  list.className = "plasmo-ai-native-panel-list"

  panel.dataset.plasmoGenerated = "true"
  title.textContent = "Chapters"
  closeButton.type = "button"
  closeButton.textContent = "Close"
  closeButton.addEventListener("click", () => {
    setGeneratedChapterPanelVisibility(false)
  })

  headerText.append(title)
  header.append(headerText, closeButton)
  panel.append(header)

  if (summary) {
    const summaryElement = document.createElement("p")

    summaryElement.className = "plasmo-ai-native-panel-summary"
    summaryElement.textContent = summary
    panel.append(summaryElement)
  }

  for (const chapter of chapters) {
    list.append(createChapterButton(chapter))
  }

  panel.append(list)

  return panel
}

const syncGeneratedChapterToggleHost = (
  existingHost: HTMLElement | null,
  chapters: ResolvedGeminiChapter[]
) => {
  if (!existingHost) {
    return createGeneratedChapterToggle(chapters)
  }

  const button = existingHost.querySelector<HTMLButtonElement>(
    `#${CHAPTER_TOGGLE_ID}`
  )
  const prefix = existingHost.querySelector<HTMLElement>(
    ".ytp-chapter-title-prefix"
  )
  const content = existingHost.querySelector<HTMLElement>(
    ".ytp-chapter-title-content"
  )

  if (!button || !prefix || !content) {
    return createGeneratedChapterToggle(chapters)
  }

  button.setAttribute("aria-expanded", String(generatedChapterPanelOpen))
  prefix.textContent = "\u2022"
  content.textContent = chapters[0]?.title ?? "Chapters"

  return existingHost
}

const syncGeneratedChapterPanelHost = (
  existingHost: HTMLElement | null,
  chapters: ResolvedGeminiChapter[],
  summary: string,
  capturedAt: string,
  videoId: string
) => {
  const host = existingHost ?? document.createElement("div")
  const shouldReusePanel =
    host.dataset.capturedAt === capturedAt && host.dataset.videoId === videoId

  host.id = CHAPTER_PANEL_HOST_ID
  host.dataset.capturedAt = capturedAt
  host.dataset.videoId = videoId
  host.hidden = !generatedChapterPanelOpen

  if (!shouldReusePanel) {
    host.replaceChildren(createGeneratedChapterPanel(chapters, summary))
  }

  return host
}

const createGeneratedChapterToggle = (chapters: ResolvedGeminiChapter[]) => {
  const host = document.createElement("div")
  const button = document.createElement("button")
  const prefix = document.createElement("span")
  const content = document.createElement("div")

  host.id = CHAPTER_TOGGLE_HOST_ID
  host.className = "ytp-chapter-container"
  host.dataset.plasmoGenerated = "true"
  button.id = CHAPTER_TOGGLE_ID
  button.type = "button"
  button.className = "ytp-chapter-title ytp-button"
  button.setAttribute("aria-expanded", String(generatedChapterPanelOpen))
  button.setAttribute("aria-haspopup", "dialog")
  prefix.className = "ytp-chapter-title-prefix"
  prefix.setAttribute("aria-hidden", "true")
  prefix.textContent = "\u2022"
  content.className = "ytp-chapter-title-content"
  content.textContent = chapters[0]?.title ?? "Chapters"

  button.addEventListener("click", () => {
    setGeneratedChapterPanelVisibility(!generatedChapterPanelOpen)
  })

  button.append(prefix, content)
  host.append(button)

  return host
}

const createGeneratedChapterTimeline = (
  chapters: ResolvedGeminiChapter[],
  capturedAt: string
) => {
  const timeline = document.createElement("div")

  timeline.id = CHAPTER_TIMELINE_ID
  timeline.dataset.plasmoGenerated = "true"
  timeline.dataset.capturedAt = capturedAt

  for (const [index, chapter] of chapters.entries()) {
    const segment = document.createElement("div")
    const padding = document.createElement("div")
    const progressList = document.createElement("div")
    const playProgress = document.createElement("div")
    const liveBuffer = document.createElement("div")
    const loadProgress = document.createElement("div")
    const hoverProgress = document.createElement("div")
    const adProgress = document.createElement("div")
    const chapterDuration = Math.max(
      1,
      chapter.endSeconds - chapter.startSeconds
    )

    segment.className =
      "ytp-chapter-hover-container ytp-exp-chapter-hover-container plasmo-ai-chapter-segment"
    segment.dataset.chapterTitle = chapter.title
    segment.dataset.startSeconds = String(chapter.startSeconds)
    segment.dataset.endSeconds = String(chapter.endSeconds)
    segment.style.setProperty("--chapter-flex", String(chapterDuration))
    segment.title = `${chapter.title} (${chapter.start})`

    padding.className = "ytp-progress-bar-padding"
    progressList.className = `ytp-progress-list${index === 0 ? " ytp-progress-bar-start" : ""}${index === chapters.length - 1 ? " ytp-progress-bar-end" : ""}`
    playProgress.className = "ytp-play-progress ytp-swatch-background-color"
    liveBuffer.className = "ytp-progress-linear-live-buffer"
    loadProgress.className = "ytp-load-progress"
    hoverProgress.className = "ytp-hover-progress ytp-hover-progress-light"
    adProgress.className = "ytp-ad-progress-list"

    playProgress.style.transform = "scaleX(0)"
    loadProgress.style.transform = "scaleX(0)"
    hoverProgress.style.display = "none"

    progressList.append(
      playProgress,
      liveBuffer,
      loadProgress,
      hoverProgress,
      adProgress
    )
    segment.append(padding, progressList)
    timeline.append(segment)
  }

  return timeline
}

// Stop clicks inside our player UI from reaching YouTube's player, which would
// otherwise treat them as play/pause or fullscreen toggles.
const isolateFromPlayer = (element: HTMLElement) => {
  for (const type of ["click", "dblclick", "mousedown", "mouseup", "keydown"]) {
    element.addEventListener(type, (event) => event.stopPropagation())
  }
}

// Scroll only the sidebar's own scroll area (summary + list together).
// scrollIntoView would also scroll the page when the player is off screen,
// and getBoundingClientRect deltas work regardless of the offsetParent
// chain between the item and the scroll area.
const scrollOverlayListTo = (item: HTMLElement) => {
  const scrollArea = item.closest<HTMLElement>(".yac-overlay-body")

  if (!scrollArea) {
    return
  }

  const itemRect = item.getBoundingClientRect()
  const areaRect = scrollArea.getBoundingClientRect()
  const itemTop = itemRect.top - areaRect.top + scrollArea.scrollTop
  const itemBottom = itemTop + itemRect.height

  if (
    itemTop < scrollArea.scrollTop ||
    itemBottom > scrollArea.scrollTop + scrollArea.clientHeight
  ) {
    scrollArea.scrollTop =
      itemTop - scrollArea.clientHeight / 2 + itemRect.height / 2
  }
}

// Capture phase, so this runs before the overlay's or the toggle button's own
// click handler could stop the event from bubbling: whether a click counts as
// "outside" is decided here by actual containment, not by hoping propagation
// reaches this listener.
const handleOutsideOverlayClick = (event: MouseEvent) => {
  const overlay = document.getElementById(OVERLAY_ID)
  const button = document.getElementById(OVERLAY_BUTTON_ID)
  const target = event.target as Node | null

  if (overlay?.contains(target) || button?.contains(target)) {
    return
  }

  setOverlayVisibility(false)

  const player = document.getElementById("movie_player")

  if (player?.contains(target)) {
    // Consumed only for clicks on the player itself, before the click would
    // otherwise reach YouTube's own click-to-toggle-play handler, so the
    // same click that closes the sidebar doesn't also pause the video.
    // Everything else on the page (the toggle button lives in the actions
    // row now, not over the video, so "outside" often means an ordinary
    // click elsewhere on the page) is left to do whatever it normally would.
    event.stopPropagation()
    event.preventDefault()
  }
}

const setOverlayVisibility = (isOpen: boolean) => {
  overlayOpen = isOpen

  const overlay = document.getElementById(OVERLAY_ID)
  const button = document.getElementById(OVERLAY_BUTTON_ID)

  if (overlay) {
    overlay.hidden = !isOpen

    const active = overlay.querySelector<HTMLElement>(
      '.yac-overlay-item[data-active="true"]'
    )

    if (isOpen && active) {
      scrollOverlayListTo(active)
    }
  }

  button?.setAttribute("aria-pressed", String(isOpen))

  document.removeEventListener("click", handleOutsideOverlayClick, true)

  if (isOpen) {
    document.addEventListener("click", handleOutsideOverlayClick, true)
  }
}

const handleSubtitleFile = async (file: File | undefined) => {
  if (!file) {
    return
  }

  try {
    const cues = parseSubtitles(await file.text())
    const transcript = compactTranscript(cues)

    if (!transcript) {
      updateSummaryButton("No subtitles found in file", "error", false)
      scheduleButtonReset()

      return
    }

    await requestChapters(true, transcript)
  } catch (error) {
    console.error("[yt-auto-chapters] Could not read subtitle file", error)
    updateSummaryButton("Could not read subtitle file", "error", false)
    scheduleButtonReset()
  }
}

const openSubtitleFilePicker = () => {
  const existing = document.getElementById(
    SUBTITLE_INPUT_ID
  ) as HTMLInputElement | null

  if (existing) {
    existing.click()

    return
  }

  const input = document.createElement("input")

  input.type = "file"
  input.accept = ".srt,.vtt,text/vtt,application/x-subrip,text/plain"
  input.addEventListener("change", () => {
    void handleSubtitleFile(input.files?.[0])
  })
  input.click()
}

const requestChapters = async (
  force: boolean,
  subtitleTranscript?: string
) => {
  const videoUrl = window.location.href
  const videoId = extractYoutubeVideoId(videoUrl)

  if (!videoId) {
    updateSummaryButton("Unsupported video", "error", false)
    scheduleButtonReset()

    return
  }

  const durationSeconds = getVideoDurationSeconds()

  // Google's own docs put the ceiling for one request at about 3 hours of
  // video. With an API key, a longer video is processed in sections instead,
  // which works properly, so there's nothing to warn about. Without one, the
  // free web method can only hand Gemini the whole video, and past that
  // length the back half gets thin or missing, so this asks first rather
  // than blocking it or leaving a weak result unexplained. Skipped on
  // Regenerate (already has its own confirmation) and on subtitle uploads
  // (plain text doesn't hit the 3-hour video limit).
  if (
    !force &&
    !subtitleTranscript &&
    durationSeconds !== null &&
    durationSeconds > SAFE_MAX_VIDEO_SECONDS
  ) {
    const storedSettings =
      await getLocalStorageValue<Partial<Settings>>(SETTINGS_KEY)
    const hasApiKey = Boolean(withSettingDefaults(storedSettings).apiKey)

    if (
      !hasApiKey &&
      !window.confirm(
        "This video is over 3 hours long. Without a Gemini API key it goes " +
          "to Gemini in one piece, and Gemini can lose track of the back " +
          "half of very long videos, so chapters near the end may be thin " +
          "or missing. Add an API key in the extension's settings and long " +
          "videos are processed in sections instead. Generate chapters anyway?"
      )
    ) {
      return
    }
  }

  const title =
    document
      .querySelector<HTMLElement>("ytd-watch-metadata h1")
      ?.textContent?.trim() ?? document.title.replace(/ - YouTube$/, "")
  const message: GenerateChaptersMessage = {
    payload: {
      durationSeconds,
      force,
      ...(subtitleTranscript ? { subtitleTranscript } : {}),
      title,
      videoId,
      videoUrl: `https://www.youtube.com/watch?v=${videoId}`
    },
    type: "GENERATE_CHAPTERS"
  }

  updateSummaryButton("Generating chapters...", "busy", true)

  try {
    const response = await withTimeout(
      sendMessage<GenerateChaptersResponse>(message),
      IN_FLIGHT_TTL_MS,
      "No response — the background worker may have been stopped. Try again."
    )

    if (!response.ok) {
      console.error("[yt-auto-chapters]", response.error)
      updateSummaryButton(response.error, "error", false)
      window.setTimeout(() => void syncSummaryButtonState(), 6000)

      return
    }

    if (response.chapterCount === 0) {
      updateSummaryButton("No clear chapters found", "error", false)
      scheduleButtonReset()
    }
  } catch (error) {
    console.error("[yt-auto-chapters] Chapter request failed", error)
    updateSummaryButton("Try again", "error", false)
    scheduleButtonReset()
  }
}

// A fuller line for the sidebar title's hover tooltip: method and model,
// when it was generated, and whether it came from the fallback method.
// Gracefully falls back to the plain label for results cached before
// metadata existed.
const describeChapterResultForTooltip = (
  metadata: ChapterMetadata | undefined,
  legacySource: string
) => {
  const label = describeChapterResult(metadata, legacySource)

  if (!metadata) {
    return label
  }

  return `${label} · generated ${new Date(metadata.generatedAt).toLocaleString()}`
}

const createOverlay = (
  chapters: ResolvedGeminiChapter[],
  summary: string,
  metadata: ChapterMetadata | undefined,
  legacySource: string,
  // "native" chapters are the creator's own, read out of YouTube's own UI —
  // there's nothing to regenerate, so that action doesn't apply.
  kind: "generated" | "native"
) => {
  const source =
    kind === "native"
      ? "Provided in the video's own chapters"
      : describeChapterResultForTooltip(metadata, legacySource)
  const overlay = document.createElement("div")
  const header = document.createElement("div")
  const title = document.createElement("h2")
  const close = document.createElement("button")
  // Summary and the chapter list scroll together as one area, so a long
  // summary doesn't eat most of the panel and leave barely any room to see
  // chapters. Only the header (title, Regenerate, Close) stays pinned.
  const body = document.createElement("div")
  const list = document.createElement("div")

  overlay.id = OVERLAY_ID
  overlay.hidden = !overlayOpen
  overlay.setAttribute("role", "dialog")
  overlay.setAttribute("aria-label", "Chapters")
  header.className = "yac-overlay-header"
  title.className = "yac-overlay-title"
  title.textContent = `Chapters (${chapters.length})`
  title.title = source
  body.className = "yac-overlay-body"
  list.className = "yac-overlay-list"

  close.type = "button"
  close.className = "yac-overlay-action"
  close.textContent = "Close"
  close.addEventListener("click", () => setOverlayVisibility(false))

  if (kind === "generated") {
    const fromSubtitles = document.createElement("button")
    const regenerate = document.createElement("button")

    fromSubtitles.type = "button"
    fromSubtitles.className = "yac-overlay-action"
    fromSubtitles.textContent = "From .srt"
    fromSubtitles.title = "Generate chapters from an .srt or .vtt subtitle file"
    fromSubtitles.addEventListener("click", () => {
      openSubtitleFilePicker()
    })

    regenerate.type = "button"
    regenerate.className = "yac-overlay-action"
    regenerate.textContent = "Regenerate"
    regenerate.title = "Ask the model again for this video"
    regenerate.addEventListener("click", () => {
      if (window.confirm("Generate chapters for this video again?")) {
        void requestChapters(true)
      }
    })
    header.append(title, fromSubtitles, regenerate, close)
  } else {
    header.append(title, close)
  }

  overlay.append(header)

  if (summary) {
    const summaryElement = document.createElement("p")

    summaryElement.className = "yac-overlay-summary"
    summaryElement.textContent = summary
    body.append(summaryElement)
  }

  for (const chapter of chapters) {
    const item = document.createElement("button")
    const time = document.createElement("span")
    const itemTitle = document.createElement("span")

    item.type = "button"
    item.className = "yac-overlay-item"
    item.dataset.startSeconds = String(chapter.startSeconds)
    time.className = "yac-overlay-time"
    time.textContent = chapter.start
    itemTitle.className = "yac-overlay-item-title"
    itemTitle.textContent = chapter.title
    item.addEventListener("click", () => seekVideoToTimestamp(chapter.start))
    item.append(time, itemTitle)
    list.append(item)
  }

  body.append(list)
  overlay.append(body)
  isolateFromPlayer(overlay)

  return overlay
}

const isButtonPosition = (value: unknown): value is ButtonPosition =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as ButtonPosition).x === "number" &&
  typeof (value as ButtonPosition).y === "number"

// Positions by fraction of the room the button has to move in, not by pixel,
// so a spot chosen in a small player is the same relative spot in
// fullscreen. left = margin + x * (container - 2 * margin), then shifted
// back by x of the button's own width so x = 1 puts its right edge at the
// margin instead of pushing it out of the player.
const applyButtonPosition = (button: HTMLElement) => {
  if (!buttonPosition) {
    button.style.left = "10px"
    button.style.top = "10px"
    button.style.transform = ""

    return
  }

  const { x, y } = buttonPosition

  button.style.left = `calc(10px + ${x} * (100% - 20px))`
  button.style.top = `calc(10px + ${y} * (100% - 20px))`
  button.style.transform = `translate(${-x * 100}%, ${-y * 100}%)`
}

// A drag moves the button; a click (no real movement) toggles the sidebar.
// The same pointerup produces a click event either way, so a drag has to
// suppress the one that follows it.
const DRAG_THRESHOLD_PX = 4
// Keeps a dragged button off the player's own control bar, where it would sit
// on top of the seek bar and buttons.
const CONTROL_BAR_CLEARANCE_PX = 64

const makeButtonDraggable = (button: HTMLElement) => {
  let suppressClick = false

  button.addEventListener(
    "click",
    (event) => {
      if (suppressClick) {
        suppressClick = false
        event.stopImmediatePropagation()
      }
    },
    true
  )

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return
    }

    const player = document.getElementById("movie_player")

    if (!player) {
      return
    }

    const startX = event.clientX
    const startY = event.clientY
    const startRect = button.getBoundingClientRect()
    let dragging = false

    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX
      const dy = moveEvent.clientY - startY

      if (!dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
        return
      }

      dragging = true
      button.dataset.dragging = "true"

      const playerRect = player.getBoundingClientRect()
      // The room the button moves in, which is exactly what
      // applyButtonPosition maps 0..1 onto: its edge from 10px in to 10px
      // from the far side.
      const rangeX = playerRect.width - startRect.width - 20
      const rangeY = playerRect.height - startRect.height - 20
      // Lower limit for y so the button stays clear of the control bar.
      const maxY =
        rangeY > 0
          ? Math.min(
              1,
              (playerRect.height -
                CONTROL_BAR_CLEARANCE_PX -
                startRect.height -
                10) /
                rangeY
            )
          : 0
      const left = startRect.left - playerRect.left + dx
      const top = startRect.top - playerRect.top + dy

      buttonPosition = {
        x: rangeX > 0 ? Math.min(1, Math.max(0, (left - 10) / rangeX)) : 0,
        y: rangeY > 0 ? Math.min(maxY, Math.max(0, (top - 10) / rangeY)) : 0
      }
      applyButtonPosition(button)
    }

    const end = () => {
      button.removeEventListener("pointermove", move)
      button.removeEventListener("pointerup", end)
      button.removeEventListener("pointercancel", end)
      delete button.dataset.dragging

      if (dragging && buttonPosition) {
        suppressClick = true
        void setLocalStorageValue(BUTTON_POSITION_KEY, buttonPosition)
      }
    }

    button.setPointerCapture(event.pointerId)
    button.addEventListener("pointermove", move)
    button.addEventListener("pointerup", end)
    button.addEventListener("pointercancel", end)
  })
}

const createOverlayButton = () => {
  const button = document.createElement("button")

  button.id = OVERLAY_BUTTON_ID
  button.type = "button"
  button.title = "Chapters (Shift+C)"
  button.setAttribute("aria-label", "Show YouTube chapters")
  button.setAttribute("aria-pressed", String(overlayOpen))
  // Plain list icon, drawn here rather than borrowed from YouTube.
  button.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h2v2H4zm4 0h12v2H8zM4 11h2v2H4zm4 0h12v2H8zM4 16h2v2H4zm4 0h12v2H8z"/></svg><span>Chapters</span>'
  button.addEventListener("click", (event) => {
    // Sits directly on the player, so stop this click from also reaching
    // YouTube's own click-to-toggle-play handler underneath.
    event.stopPropagation()
    setOverlayVisibility(!overlayOpen)
  })
  isolateFromPlayer(button)
  makeButtonDraggable(button)
  applyButtonPosition(button)

  return button
}

// Floating directly on the player, right where the video already is: no
// scrolling to the actions row under the video needed to find it, on a
// screen where that row doesn't fit above the fold.
const mountOverlayToggleButton = () => {
  const player = document.getElementById("movie_player")

  if (!player) {
    return
  }

  if (!document.getElementById(OVERLAY_BUTTON_ID)) {
    player.append(createOverlayButton())
  }
}

const removeOverlayToggleButton = () => {
  document.getElementById(OVERLAY_BUTTON_ID)?.remove()
}

const mountOverlay = (
  chapters: ResolvedGeminiChapter[],
  summary: string,
  metadata: ChapterMetadata | undefined,
  legacySource: string,
  kind: "generated" | "native",
  capturedAt: string,
  videoId: string
) => {
  const player = document.getElementById("movie_player")

  if (!player) {
    return
  }

  const existing = document.getElementById(OVERLAY_ID)

  if (
    !existing ||
    existing.dataset.capturedAt !== capturedAt ||
    existing.dataset.videoId !== videoId
  ) {
    const overlay = createOverlay(
      chapters,
      summary,
      metadata,
      legacySource,
      kind
    )

    overlay.dataset.capturedAt = capturedAt
    overlay.dataset.videoId = videoId

    if (existing) {
      existing.replaceWith(overlay)
    } else {
      player.append(overlay)
    }
  } else if (existing.parentElement !== player) {
    player.append(existing)
  }

  mountOverlayToggleButton()
}

const removeOverlay = () => {
  document.getElementById(OVERLAY_ID)?.remove()
  removeOverlayToggleButton()
  document.getElementById(HOVER_LABEL_ID)?.remove()
  clearLiftedPreviewTooltips()
  document.removeEventListener("click", handleOutsideOverlayClick, true)
  overlayOpen = false
}

const installKeyboardShortcut = () => {
  if (keyboardShortcutInstalled) {
    return
  }

  keyboardShortcutInstalled = true

  document.addEventListener(
    "keydown",
    (event) => {
      if (
        !event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.key.toLowerCase() !== "c" ||
        !document.getElementById(OVERLAY_ID)
      ) {
        return
      }

      const target = event.target as HTMLElement | null

      if (
        target?.isContentEditable ||
        target?.closest("input, textarea, [contenteditable='true']")
      ) {
        return
      }

      event.preventDefault()
      event.stopPropagation()
      setOverlayVisibility(!overlayOpen)
    },
    true
  )
}

// Draws this extension's own chapter segments on the seek bar, hiding
// YouTube's own single placeholder segment while they're shown.
const mountGeneratedTimeline = (
  resolvedChapters: ResolvedGeminiChapter[],
  capturedAt: string
) => {
  const timelineMountTarget = findChapterTimelineMountTarget()

  if (!timelineMountTarget) {
    return
  }

  const existingTimeline = document.getElementById(CHAPTER_TIMELINE_ID)
  const timeline =
    existingTimeline?.dataset.capturedAt === capturedAt
      ? existingTimeline
      : createGeneratedChapterTimeline(resolvedChapters, capturedAt)
  const timelineHost = timelineMountTarget.matches(".ytp-progress-bar")
    ? (() => {
        const host = document.createElement("div")

        host.className = "ytp-chapters-container"
        host.dataset.plasmoGenerated = "true"

        return host
      })()
    : timelineMountTarget

  if (timelineHost instanceof HTMLElement) {
    timelineHost.style.position = timelineHost.style.position || "relative"

    if (timelineHost.matches(".ytp-chapters-container")) {
      restoreGeneratedTimelineBaseSegments(timelineHost)

      for (const child of Array.from(timelineHost.children)) {
        if (!(child instanceof HTMLElement)) {
          continue
        }

        if (
          child.id === CHAPTER_TIMELINE_ID ||
          child.dataset.plasmoGenerated === "true"
        ) {
          continue
        }

        // Only hide YouTube's own native segment markup here. Some other
        // extension mounting an element into this same container (not
        // something we've observed, but nothing rules it out either) would
        // otherwise get silently blanked out for as long as our chapters
        // are shown, which is indistinguishable from that extension being
        // broken.
        if (!child.classList.contains("ytp-chapter-hover-container")) {
          continue
        }

        child.dataset.plasmoOriginalDisplay = child.style.display
        child.style.display = "none"
        child.setAttribute(GENERATED_TIMELINE_HIDDEN_ATTR, "true")
      }
    }
  }

  if (existingTimeline && existingTimeline !== timeline) {
    existingTimeline.replaceWith(timeline)
  } else if (
    timelineMountTarget.matches(".ytp-progress-bar") &&
    timeline.parentElement !== timelineHost
  ) {
    timelineHost.append(timeline)
    timelineMountTarget.prepend(timelineHost)
  } else if (
    !timelineMountTarget.matches(".ytp-progress-bar") &&
    timeline.parentElement !== timelineMountTarget
  ) {
    timelineMountTarget.append(timeline)
  }
}

// How many chapter segments YouTube itself drew on its own seek bar (not
// counting ours, which live inside CHAPTER_TIMELINE_ID rather than as direct
// children of the container). One means no dividers at all.
const countNativeSeekBarSegments = () =>
  document.querySelectorAll(
    ".ytp-chapters-container > .ytp-chapter-hover-container"
  ).length

// Videos that already have real chapters: the Generate Chapters button stays
// hidden (there's nothing to generate) and the panel under the video is left
// alone. The sidebar always mounts, reading the creator's own chapters
// straight out of the page instead of storage.
//
// The seek bar depends on what YouTube itself did with those chapters. Some
// videos have chapters only in YouTube's chapter panel, and YouTube still
// draws a single undivided segment on its own seek bar for them (found on a
// real video with 8 chapters in the panel and one plain segment on the bar).
// When that's the case this draws its own segments from the same chapters,
// with the hover label, exactly as for generated chapters. When YouTube's
// own bar is already divided, it's left alone — a second set would only
// duplicate or fight it.
const mountNativeChapterSidebar = (videoId: string) => {
  document.getElementById(CHAPTER_PANEL_HOST_ID)?.remove()
  document.getElementById(CHAPTER_TOGGLE_HOST_ID)?.remove()

  const nativeChapters = extractNativeChapters()
  const resolvedChapters = resolveGeminiChapters(
    nativeChapters,
    getVideoDurationSeconds()
  )

  if (resolvedChapters.length === 0) {
    // hasNativeYoutubeChapters said yes but extraction came up empty (an
    // unrecognized markup shape, most likely) — nothing to show, so don't
    // leave a stale sidebar or seek bar segments from a previous video.
    document.getElementById(CHAPTER_TIMELINE_ID)?.remove()
    restoreGeneratedTimelineBaseSegments()
    removeOverlay()
    unbindGeneratedChapterSync()
    unbindGeneratedChapterHoverSync()
    unbindGeneratedChapterTooltipSync()

    return
  }

  injectButtonStyles()

  // Stable across remounts of the same video with the same chapters, so
  // nothing is rebuilt from scratch on every unrelated DOM mutation nearby.
  const capturedAt = `native:${videoId}:${resolvedChapters.length}:${resolvedChapters[0]?.start ?? ""}`

  if (countNativeSeekBarSegments() < 2) {
    mountGeneratedTimeline(resolvedChapters, capturedAt)
    bindGeneratedChapterHoverSync(resolvedChapters)
    bindGeneratedChapterTooltipSync(resolvedChapters)
  } else {
    // YouTube's own bar already shows these chapters, and its own hover
    // preview names them; a second set would only compete with it.
    document.getElementById(CHAPTER_TIMELINE_ID)?.remove()
    restoreGeneratedTimelineBaseSegments()
    unbindGeneratedChapterHoverSync()
    unbindGeneratedChapterTooltipSync()
  }

  mountOverlay(
    resolvedChapters,
    "",
    undefined,
    "",
    "native",
    capturedAt,
    videoId
  )
  bindGeneratedChapterSync(resolvedChapters)
}

const mountGeneratedChapterPanel = async () => {
  const mountSequence = ++generatedChapterMountSequence

  if (!isYoutubeWatchPage()) {
    generatedChapterPanelOpen = false
    removeGeneratedChapterUi()
    unbindGeneratedChapterSync()
    unbindGeneratedChapterHoverSync()
    unbindGeneratedChapterTooltipSync()

    return
  }

  const videoId = getCurrentYoutubeVideoId()

  if (!videoId) {
    generatedChapterPanelOpen = false
    removeGeneratedChapterUi()
    unbindGeneratedChapterSync()
    unbindGeneratedChapterHoverSync()
    unbindGeneratedChapterTooltipSync()

    return
  }

  if (hasNativeYoutubeChapters()) {
    mountNativeChapterSidebar(videoId)

    return
  }

  const storedResults =
    (await getLocalStorageValue<StoredGeminiChapterResults>(
      VIDEO_CHAPTERS_KEY
    )) ?? {}

  if (
    mountSequence !== generatedChapterMountSequence ||
    !isYoutubeWatchPage()
  ) {
    return
  }

  const chapterResult = storedResults[videoId]

  if (!chapterResult || chapterResult.chapters.length === 0) {
    generatedChapterPanelOpen = false
    removeGeneratedChapterUi()
    unbindGeneratedChapterSync()
    unbindGeneratedChapterHoverSync()
    unbindGeneratedChapterTooltipSync()

    return
  }

  const resolvedChapters = resolveGeminiChapters(
    chapterResult.chapters,
    getVideoDurationSeconds()
  )

  if (resolvedChapters.length === 0) {
    generatedChapterPanelOpen = false
    removeGeneratedChapterUi()
    unbindGeneratedChapterSync()
    unbindGeneratedChapterHoverSync()
    unbindGeneratedChapterTooltipSync()

    return
  }

  injectButtonStyles()

  const existingHost = document.getElementById(CHAPTER_PANEL_HOST_ID)
  const capturedAt = String(chapterResult.capturedAt)
  const toggleMountTarget = findChapterToggleMountTarget()
  const timelineMountTarget = findChapterTimelineMountTarget()
  const panelMountTarget = findChapterPanelMountTarget()

  if (existingHost?.dataset.capturedAt !== capturedAt) {
    generatedChapterPanelOpen = false
  }

  if (toggleMountTarget) {
    const existingToggleHost = document.getElementById(CHAPTER_TOGGLE_HOST_ID)
    const toggleHost = syncGeneratedChapterToggleHost(
      existingToggleHost,
      resolvedChapters
    )

    if (toggleMountTarget.matches(".ytp-time-display")) {
      if (
        toggleHost.parentElement !== toggleMountTarget.parentElement ||
        toggleMountTarget.nextElementSibling !== toggleHost
      ) {
        toggleMountTarget.insertAdjacentElement("afterend", toggleHost)
      }
    } else if (toggleMountTarget.matches(".ytp-left-controls")) {
      const timeDisplay =
        toggleMountTarget.querySelector<HTMLElement>(".ytp-time-display")

      if (timeDisplay) {
        if (
          toggleHost.parentElement !== timeDisplay.parentElement ||
          timeDisplay.nextElementSibling !== toggleHost
        ) {
          timeDisplay.insertAdjacentElement("afterend", toggleHost)
        }
      } else if (toggleHost.parentElement !== toggleMountTarget) {
        toggleMountTarget.append(toggleHost)
      }
    } else if (toggleHost.parentElement !== toggleMountTarget) {
      toggleMountTarget.append(toggleHost)
    }
  }

  mountGeneratedTimeline(resolvedChapters, capturedAt)

  if (panelMountTarget) {
    const host = syncGeneratedChapterPanelHost(
      existingHost,
      resolvedChapters,
      chapterResult.summary,
      capturedAt,
      videoId
    )

    if (
      panelMountTarget.id === "meta-contents" ||
      panelMountTarget.id === "above-the-fold" ||
      panelMountTarget.tagName === "YTD-WATCH-METADATA"
    ) {
      if (
        host.parentElement !== panelMountTarget.parentElement ||
        panelMountTarget.nextElementSibling !== host
      ) {
        panelMountTarget.insertAdjacentElement("afterend", host)
      }
    } else if (host.parentElement !== panelMountTarget) {
      panelMountTarget.prepend(host)
    }
  }

  mountOverlay(
    resolvedChapters,
    chapterResult.summary,
    chapterResult.metadata,
    chapterResult.source ?? "",
    "generated",
    capturedAt,
    videoId
  )

  bindGeneratedChapterSync(resolvedChapters)
  bindGeneratedChapterHoverSync(resolvedChapters)
  bindGeneratedChapterTooltipSync(resolvedChapters)
  setGeneratedChapterPanelVisibility(generatedChapterPanelOpen)
}

const scheduleYoutubeRefresh = () => {
  if (youtubeRefreshScheduled) {
    return
  }

  youtubeRefreshScheduled = true

  window.setTimeout(() => {
    youtubeRefreshScheduled = false
    mountYoutubeSummaryButton()
    void mountGeneratedChapterPanel()
  }, 150)
}

const createSummaryButtonHost = () => {
  const host = document.createElement("div")
  const button = document.createElement("button")
  const subtitleButton = document.createElement("button")
  const subtitleInput = document.createElement("input")

  host.id = SUMMARY_BUTTON_HOST_ID
  button.id = SUMMARY_BUTTON_ID
  button.type = "button"
  button.textContent = "Generate Chapters"
  button.setAttribute("aria-label", "Generate chapters for this video")
  button.dataset.state = "idle"

  button.addEventListener("click", () => {
    if (button.dataset.state === "success") {
      setGeneratedChapterPanelVisibility(!generatedChapterPanelOpen)
      void syncSummaryButtonState()

      return
    }

    void requestChapters(false)
  })

  subtitleButton.id = SUBTITLE_BUTTON_ID
  subtitleButton.type = "button"
  subtitleButton.textContent = "From .srt/.vtt"
  subtitleButton.title =
    "Generate chapters from a downloaded .srt or .vtt subtitle file"
  subtitleButton.setAttribute(
    "aria-label",
    "Generate chapters from an SRT or VTT subtitle file"
  )
  subtitleButton.addEventListener("click", () => {
    subtitleInput.click()
  })

  subtitleInput.id = SUBTITLE_INPUT_ID
  subtitleInput.type = "file"
  subtitleInput.accept = ".srt,.vtt,text/vtt,application/x-subrip,text/plain"
  subtitleInput.addEventListener("change", () => {
    const file = subtitleInput.files?.[0]

    subtitleInput.value = ""
    void handleSubtitleFile(file)
  })

  host.append(button, subtitleButton, subtitleInput)

  return host
}

const mountYoutubeSummaryButton = () => {
  const existingHost = document.getElementById(SUMMARY_BUTTON_HOST_ID)

  if (!isYoutubeWatchPage()) {
    existingHost?.remove()

    return
  }

  if (hasNativeYoutubeChapters()) {
    existingHost?.remove()

    return
  }

  const actionRow = findYoutubeActionRow()

  if (!actionRow) {
    return
  }

  injectButtonStyles()

  const host = existingHost ?? createSummaryButtonHost()
  const firstChild = actionRow.firstElementChild

  if (host.parentElement !== actionRow) {
    actionRow.insertBefore(host, firstChild)
  } else if (firstChild !== host) {
    actionRow.insertBefore(host, firstChild)
  }

  void syncSummaryButtonState()
}

const installHistoryListeners = () => {
  if (historyListenersInstalled) {
    return
  }

  historyListenersInstalled = true

  const dispatchUrlChange = () => {
    window.dispatchEvent(new Event(URL_CHANGE_EVENT))
  }

  const originalPushState = history.pushState
  const originalReplaceState = history.replaceState

  history.pushState = function (...args) {
    const result = originalPushState.apply(this, args)

    dispatchUrlChange()

    return result
  }

  history.replaceState = function (...args) {
    const result = originalReplaceState.apply(this, args)

    dispatchUrlChange()

    return result
  }

  window.addEventListener("popstate", dispatchUrlChange)
  window.addEventListener(URL_CHANGE_EVENT, scheduleYoutubeRefresh)
  document.addEventListener("yt-navigate-finish", scheduleYoutubeRefresh)
}

const installMutationObserver = () => {
  if (mutationObserverInstalled || !document.body) {
    return
  }

  mutationObserverInstalled = true

  const observer = new MutationObserver((mutations) => {
    if (mutations.every(shouldIgnoreMutation)) {
      return
    }

    scheduleYoutubeRefresh()
  })

  observer.observe(document.body, {
    childList: true,
    subtree: true
  })
}

// A busy button only otherwise re-checks its own state when a DOM mutation
// or a storage change happens to trigger it. On an idle page — nothing else
// changing, background worker gone quiet or dead — neither ever fires, and
// nothing re-evaluates whether the in-flight flag it's waiting on is even
// still valid, so it can just sit on "Generating chapters..." indefinitely.
// This periodic check is the backstop for that; harmless and cheap the rest
// of the time, since it only reads storage.
const installBusyButtonWatchdog = () => {
  window.setInterval(() => {
    const button = document.getElementById(
      SUMMARY_BUTTON_ID
    ) as HTMLButtonElement | null

    if (button?.dataset.state === "busy") {
      void syncSummaryButtonState()
    }
  }, 30 * 1000)
}

const bootstrap = () => {
  installHistoryListeners()
  installKeyboardShortcut()
  installBusyButtonWatchdog()

  if (document.readyState === "loading") {
    window.addEventListener(
      "DOMContentLoaded",
      () => {
        installMutationObserver()
        scheduleYoutubeRefresh()
      },
      { once: true }
    )

    return
  }

  installMutationObserver()
  scheduleYoutubeRefresh()
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return
  }

  if (
    Object.prototype.hasOwnProperty.call(changes, VIDEO_CHAPTERS_KEY) ||
    Object.prototype.hasOwnProperty.call(changes, IN_FLIGHT_REQUESTS_KEY)
  ) {
    scheduleYoutubeRefresh()
  }

  if (Object.prototype.hasOwnProperty.call(changes, BUTTON_POSITION_KEY)) {
    const next = changes[BUTTON_POSITION_KEY].newValue

    buttonPosition = isButtonPosition(next) ? next : null

    const button = document.getElementById(OVERLAY_BUTTON_ID)

    if (button) {
      applyButtonPosition(button)
    }
  }
})

void getLocalStorageValue<unknown>(BUTTON_POSITION_KEY).then((stored) => {
  buttonPosition = isButtonPosition(stored) ? stored : null

  const button = document.getElementById(OVERLAY_BUTTON_ID)

  if (button) {
    applyButtonPosition(button)
  }
})

bootstrap()

const Content = () => null

export default Content
