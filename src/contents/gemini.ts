// Runs on gemini.google.com. Drives the free "web" method: types the chapter
// prompt into Gemini, waits for the answer, parses it and hands it to the
// background worker. The chat stays in the user's Gemini history, which is
// the archive.
//
// Composer and send button lookups are adapted from the upstream
// Auto Chapters for YouTube extension (MIT).

import type { PlasmoCSConfig } from "plasmo"

import {
  parseWebAnswer,
  WEB_JOB_KEY,
  type WebJob,
  type WebJobResultMessage
} from "~chapters"

export const config: PlasmoCSConfig = {
  matches: ["https://gemini.google.com/*"],
  run_at: "document_idle"
}

// The background worker opens Gemini at /app#yac-<requestId>. Remember the
// tag at load time; Gemini's router may drop the hash later. Tabs without the
// tag (the user's own Gemini tabs) are never touched.
const TAG_PREFIX = "#yac-"
const taggedRequestId = window.location.hash.startsWith(TAG_PREFIX)
  ? window.location.hash.slice(TAG_PREFIX.length)
  : null

// Give the composer this long to appear before reporting failure.
const COMPOSER_TIMEOUT_MS = 30 * 1000

// Gemini can respond with a plain-text refusal or error instead of chapters
// ("I seem to be encountering an error. Can I try something else for you?"
// is a real one it gives). That never matches parseWebAnswer, so without
// some way to tell it's done, the job just sits until the background
// worker's own multi-minute timeout gives up.
//
// The way to tell is Gemini's own Stop button, which is on screen for
// exactly as long as it's generating. An earlier version used "the page text
// stopped changing for 5 seconds" instead, and that was wrong: while Gemini
// watches a video it can sit for 20+ seconds with the Stop button up and not
// a single character of page text changing, so a healthy run got reported as
// failed after about 5 seconds, the window closed, and no chapters ever
// appeared (observed on a real video: text static from second 1 to second
// 21, JSON at 21, Stop gone at 22).
//
// So: while the Stop button is up, keep waiting no matter what the text
// does. Once it has been seen and then gone, generation is over, and a short
// settle period later, still no valid answer means it isn't coming.
const SETTLE_AFTER_GENERATING_MS = 2000
// If the Stop button is never seen at all (Gemini relabeled or restyled it,
// so the check above can't work), fall back to plain text quiescence, but
// with a period long enough to outlast the silent stretch above rather than
// the 5 seconds that broke it.
const QUIET_PERIOD_NO_INDICATOR_MS = 90 * 1000

const loadedAt = Date.now()
let submitting = false
let finished = false
let scanScheduled = false
let lastObservedText = ""
let lastObservedChangeAt = 0
let sawGenerating = false

const isVisible = (element: Element | null): element is HTMLElement => {
  if (!(element instanceof HTMLElement)) {
    return false
  }

  const rect = element.getBoundingClientRect()

  return rect.width > 0 && rect.height > 0
}

const findComposer = () => {
  const selectors = [
    'div[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"][aria-label]',
    "rich-textarea div[contenteditable='true']",
    "textarea"
  ]

  for (const selector of selectors) {
    for (const match of Array.from(document.querySelectorAll(selector))) {
      if (isVisible(match)) {
        return match
      }
    }
  }

  return null
}

const isGenerating = () =>
  Array.from(document.querySelectorAll("button")).some((button) =>
    /stop/i.test(
      `${button.getAttribute("aria-label") ?? ""} ${button.getAttribute("mattooltip") ?? ""} ${button.title}`
    )
  )

const findSendButton = () => {
  const selectors = [
    'button[aria-label*="Send" i]',
    'button[aria-label*="Submit" i]',
    'button[data-testid*="send" i]',
    'button[mattooltip*="Send" i]',
    'button[title*="Send" i]'
  ]

  for (const selector of selectors) {
    for (const match of Array.from(document.querySelectorAll(selector))) {
      if (isVisible(match) && !(match as HTMLButtonElement).disabled) {
        return match as HTMLButtonElement
      }
    }
  }

  return null
}

const setComposerValue = (composer: HTMLElement, prompt: string) => {
  composer.focus()

  if (composer instanceof HTMLTextAreaElement) {
    composer.value = prompt
    composer.dispatchEvent(new Event("input", { bubbles: true }))

    return
  }

  document.execCommand("selectAll", false)

  if (!document.execCommand("insertText", false, prompt)) {
    composer.textContent = prompt
  }

  composer.dispatchEvent(
    new InputEvent("input", {
      bubbles: true,
      data: prompt,
      inputType: "insertText"
    })
  )
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms))

const getJob = async () => {
  const stored = await chrome.storage.local.get(WEB_JOB_KEY)
  const job = stored[WEB_JOB_KEY] as WebJob | undefined

  if (!job || job.requestId !== taggedRequestId) {
    return null
  }

  // Each job carries its own timeout, scaled by the background worker from
  // the video's length, so a long video isn't given up on here just because
  // it needs more time than a short one would.
  if (Date.now() - job.createdAt > job.timeoutMs) {
    return null
  }

  return job
}

const report = async (payload: WebJobResultMessage["payload"]) => {
  finished = true

  const message: WebJobResultMessage = { payload, type: "WEB_JOB_RESULT" }

  await chrome.runtime.sendMessage(message)
}

const looksSignedOut = () =>
  Array.from(document.querySelectorAll("a, button")).some(
    (element) =>
      isVisible(element) &&
      /^\s*sign in\s*$/i.test(element.textContent ?? "") &&
      !findComposer()
  )

const submitPrompt = async (job: WebJob) => {
  const composer = findComposer()

  if (!composer) {
    if (looksSignedOut()) {
      await report({
        error: "Not signed in to Gemini",
        keepWindowOpen: true,
        ok: false,
        requestId: job.requestId
      })
    } else if (Date.now() - loadedAt > COMPOSER_TIMEOUT_MS) {
      await report({
        error: "Gemini page did not show a message box",
        keepWindowOpen: true,
        ok: false,
        requestId: job.requestId
      })
    }

    return
  }

  submitting = true

  try {
    setComposerValue(composer, job.prompt)

    for (let attempt = 0; attempt < 15; attempt += 1) {
      await wait(200)

      const sendButton = findSendButton()

      if (!sendButton) {
        continue
      }

      sendButton.click()
      // Mark it so a reload of this tab does not send the prompt twice.
      await chrome.storage.local.set({
        [WEB_JOB_KEY]: { ...job, submittedAt: Date.now() }
      })

      return
    }

    await report({
      error: "Could not find Gemini's send button",
      keepWindowOpen: true,
      ok: false,
      requestId: job.requestId
    })
  } finally {
    submitting = false
  }
}

// A few phrasings Gemini is known to use when it can't do this ("I seem to
// be encountering an error. Can I try something else for you?" is a real,
// observed one). Only used to pull a short, readable excerpt for the error
// message when one of these is found — never to decide pass/fail on its own,
// since the quiescence check in scan() already covers any response that
// finishes without valid JSON, worded like this or not.
const ERROR_HINT_PATTERN =
  /[^.!?\n]*(encountering an error|something went wrong|unable to (process|watch|access)|can.?t (watch|access|process)|try (something|again)|I.?m unable)[^.!?\n]*[.!?]?/i

const extractResponseExcerpt = (text: string) => {
  const match = text.match(ERROR_HINT_PATTERN)

  return match?.[0]?.trim().slice(0, 200) || null
}

// Gemini streams its answer; a partial JSON block fails to parse, so the
// first successful parse is the complete answer.
const captureAnswer = async (job: WebJob) => {
  for (const block of Array.from(document.querySelectorAll("pre, code"))) {
    const parsed = parseWebAnswer(block.textContent ?? "", job.requestId)

    if (parsed) {
      await report({ ...parsed, ok: true, requestId: job.requestId })

      return
    }
  }

  const bodyText = document.body?.innerText ?? ""
  const parsed = parseWebAnswer(bodyText, job.requestId)

  if (parsed) {
    await report({ ...parsed, ok: true, requestId: job.requestId })

    return
  }

  if (isGenerating()) {
    sawGenerating = true
    lastObservedText = bodyText
    lastObservedChangeAt = Date.now()

    return
  }

  if (bodyText !== lastObservedText) {
    lastObservedText = bodyText
    lastObservedChangeAt = Date.now()

    return
  }

  const quietFor = Date.now() - lastObservedChangeAt
  const quietNeeded = sawGenerating
    ? SETTLE_AFTER_GENERATING_MS
    : QUIET_PERIOD_NO_INDICATOR_MS

  if (bodyText.trim().length === 0 || quietFor < quietNeeded) {
    return
  }

  const excerpt = extractResponseExcerpt(bodyText)

  await report({
    error: excerpt
      ? `Gemini did not return chapters: "${excerpt}"`
      : "Gemini finished responding without returning chapters",
    ok: false,
    requestId: job.requestId
  })
}

const scan = async () => {
  if (finished || submitting) {
    return
  }

  const job = await getJob()

  if (!job) {
    return
  }

  if (!job.submittedAt) {
    await submitPrompt(job)

    return
  }

  await captureAnswer(job)
}

const scheduleScan = () => {
  if (scanScheduled || finished) {
    return
  }

  scanScheduled = true

  window.setTimeout(() => {
    scanScheduled = false
    void scan().catch((error) =>
      console.error("[yt-auto-chapters] Gemini page step failed", error)
    )
  }, 300)
}

if (taggedRequestId) {
  new MutationObserver(scheduleScan).observe(document.documentElement, {
    characterData: true,
    childList: true,
    subtree: true
  })
  // Also poll, in case the page settles without further mutations (for
  // example a sign-in wall or a composer that never appears).
  const poll = window.setInterval(() => {
    if (finished) {
      window.clearInterval(poll)

      return
    }

    scheduleScan()
  }, 2000)

  scheduleScan()
}
