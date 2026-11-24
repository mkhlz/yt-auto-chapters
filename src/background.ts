// Background service worker. Runs chapter generation with the configured
// primary method (free Gemini web tab, or Gemini API with the user's key) and
// falls back to the other method when the primary one fails.

import { buildArchive, trimResults } from "~archive"
import {
  API_TIMEOUT_CEILING_MS,
  API_TIMEOUT_FLOOR_MS,
  ARCHIVE_FILE,
  buildChapterPrompt,
  buildChunkPrompt,
  buildSubtitleChapterPrompt,
  buildSubtitleWebPrompt,
  buildWebPrompt,
  CHAPTER_RESPONSE_SCHEMA,
  chooseMethods,
  computeProcessingTimeoutMs,
  describeChapterResult,
  GEMINI_APP_URL,
  IN_FLIGHT_REQUESTS_KEY,
  IN_FLIGHT_TTL_MS,
  mergeChunkChapters,
  normalizeGeminiChapters,
  planChunks,
  PROMPT_VERSION,
  SAFE_MAX_VIDEO_SECONDS,
  SETTINGS_KEY,
  VIDEO_CHAPTERS_KEY,
  WEB_JOB_KEY,
  WEB_JOB_TIMEOUT_CEILING_MS,
  WEB_JOB_TIMEOUT_FLOOR_MS,
  withSettingDefaults,
  type BackupNowMessage,
  type BackupNowResponse,
  type ChapterMetadata,
  type ChapterSource,
  type GeminiChapter,
  type GenerateChaptersMessage,
  type GenerateChaptersResponse,
  type InFlightRequests,
  type ListModelsMessage,
  type ListModelsResponse,
  type Settings,
  type StoredGeminiChapterResults,
  type VideoChunk,
  type WebJob,
  type WebJobResultMessage
} from "~chapters"

const API_BASE = "https://generativelanguage.googleapis.com/v1beta"

type GenerationOutcome = {
  chapters: GeminiChapter[]
  // Set when a long video was processed in sections.
  chunks?: number
  method: ChapterSource
  // Only set for method "api".
  model?: string
  summary: string
}

class NeedsKeyError extends Error {}

const getSettings = async (): Promise<Settings> => {
  const stored = await chrome.storage.local.get(SETTINGS_KEY)

  return withSettingDefaults(stored[SETTINGS_KEY])
}

// MV3 workers are stopped after ~30s without extension events, which would
// kill a long video request mid-flight. Any extension API call resets that
// timer.
const keepAlive = () => {
  const timer = setInterval(() => {
    void chrome.runtime.getPlatformInfo()
  }, 20 * 1000)

  return () => clearInterval(timer)
}

const setInFlight = async (videoId: string, active: boolean) => {
  const stored = await chrome.storage.local.get(IN_FLIGHT_REQUESTS_KEY)
  const inFlight: InFlightRequests = stored[IN_FLIGHT_REQUESTS_KEY] ?? {}

  if (active) {
    inFlight[videoId] = Date.now()
  } else {
    delete inFlight[videoId]
  }

  await chrome.storage.local.set({ [IN_FLIGHT_REQUESTS_KEY]: inFlight })
}

const isInFlight = async (videoId: string) => {
  const stored = await chrome.storage.local.get(IN_FLIGHT_REQUESTS_KEY)
  const startedAt = (stored[IN_FLIGHT_REQUESTS_KEY] as InFlightRequests)?.[
    videoId
  ]

  return (
    typeof startedAt === "number" && Date.now() - startedAt < IN_FLIGHT_TTL_MS
  )
}

const getStoredResults = async () => {
  const stored = await chrome.storage.local.get(VIDEO_CHAPTERS_KEY)

  return (stored[VIDEO_CHAPTERS_KEY] ?? {}) as StoredGeminiChapterResults
}

// Every generation reads the whole cache, adds its video, and writes the
// whole cache back. Two finishing at the same moment (a second tab, a
// regenerate while another video completes) would each read the same
// starting cache and the later write would silently drop the other's
// result, so writes are strictly one at a time.
let storeChain: Promise<unknown> = Promise.resolve()

const storeResult = (
  payload: GenerateChaptersMessage["payload"],
  outcome: GenerationOutcome,
  usedFallback: boolean
) => {
  const run = storeChain.then(() =>
    storeResultNow(payload, outcome, usedFallback)
  )

  storeChain = run.catch(() => undefined)

  return run
}

const storeResultNow = async (
  payload: GenerateChaptersMessage["payload"],
  outcome: GenerationOutcome,
  usedFallback: boolean
) => {
  const { videoId, videoUrl } = payload
  const results = await getStoredResults()
  const generatedAt = Date.now()
  const metadata: ChapterMetadata = {
    chunks: outcome.chunks,
    extensionVersion: chrome.runtime.getManifest().version,
    ...(payload.subtitleTranscript ? { fromSubtitles: true } : {}),
    generatedAt,
    method: outcome.method,
    model: outcome.model,
    promptVersion: PROMPT_VERSION,
    usedFallback,
    videoDurationSeconds: payload.durationSeconds,
    videoTitle: payload.title
  }

  results[videoId] = {
    capturedAt: generatedAt,
    chapters: outcome.chapters,
    metadata,
    requestId: crypto.randomUUID(),
    source: describeChapterResult(metadata),
    summary: outcome.summary,
    videoId,
    videoUrl
  }

  await chrome.storage.local.set({
    [VIDEO_CHAPTERS_KEY]: trimResults(results)
  })
}

// ------------------------------------------------------------ Backup file

// Extension storage is deleted when the extension is removed, and so is
// everything cached in it. The backup is a plain file in Downloads, outside
// the browser's own data, so removing and re-adding the extension (or
// clearing browser data) doesn't lose the chapters: import it from the
// settings page and they're back.
const backupDownloadIds = new Set<number>()

const toBase64 = (text: string) => {
  const bytes = new TextEncoder().encode(text)
  let binary = ""

  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }

  return btoa(binary)
}

const writeArchiveBackup = async (): Promise<BackupNowResponse> => {
  const results = await getStoredResults()
  const count = Object.keys(results).length

  if (count === 0) {
    return { error: "Nothing saved yet", ok: false }
  }

  const archive = buildArchive(results, chrome.runtime.getManifest().version)

  try {
    const id = await chrome.downloads.download({
      conflictAction: "overwrite",
      filename: ARCHIVE_FILE,
      saveAs: false,
      url: `data:application/json;base64,${toBase64(JSON.stringify(archive, null, 2))}`
    })

    backupDownloadIds.add(id)

    return { count, ok: true, path: ARCHIVE_FILE }
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : String(error),
      ok: false
    }
  }
}

// Each backup would otherwise add a line to the browser's download list, and
// it runs after every generation. The file stays; only the list entry goes.
chrome.downloads.onChanged.addListener((delta) => {
  if (
    backupDownloadIds.has(delta.id) &&
    (delta.state?.current === "complete" ||
      delta.state?.current === "interrupted")
  ) {
    backupDownloadIds.delete(delta.id)

    if (delta.state.current === "complete") {
      void chrome.downloads.erase({ id: delta.id })
    }
  }
})

// ---------------------------------------------------------------- API method

const describeApiError = (status: number, message: string) => {
  if (status === 400 && /api key/i.test(message)) {
    return "API key rejected"
  }

  if (status === 403) {
    return "API key not allowed to use this model"
  }

  if (status === 429) {
    return "API quota reached"
  }

  return message || `API error ${status}`
}

type GeminiPart = Record<string, unknown>

// One generateContent call. With a schema the answer is forced to that JSON
// shape; without one it's plain text. Returns the answer's text.
const requestGemini = async (
  settings: Settings,
  parts: GeminiPart[],
  timeoutMs: number,
  options: { longVideo: boolean; schema?: object }
): Promise<string> => {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(
      `${API_BASE}/models/${encodeURIComponent(settings.model)}:generateContent`,
      {
        body: JSON.stringify({
          contents: [{ parts, role: "user" }],
          generationConfig: options.schema
            ? {
                responseMimeType: "application/json",
                responseSchema: options.schema,
                temperature: 0.2
              }
            : { temperature: 0.2 }
        }),
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": settings.apiKey
        },
        method: "POST",
        signal: controller.signal
      }
    )
    const data = await response.json().catch(() => ({}))

    if (!response.ok) {
      throw new Error(
        describeApiError(response.status, data?.error?.message ?? "")
      )
    }

    const text = (data?.candidates?.[0]?.content?.parts ?? [])
      .map((part: { text?: string }) => part.text ?? "")
      .join("")

    if (!text) {
      const reason =
        data?.promptFeedback?.blockReason ?? data?.candidates?.[0]?.finishReason
      throw new Error(`API returned no answer${reason ? ` (${reason})` : ""}`)
    }

    return text
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(
        `API request timed out after ${Math.round(timeoutMs / 60000)} min` +
          (options.longVideo && timeoutMs >= API_TIMEOUT_CEILING_MS
            ? " (this is a long video; very long films can exceed what a single request can process)"
            : "")
      )
    }

    throw error
  } finally {
    clearTimeout(timeout)
  }
}

const parseChapterAnswer = (text: string) => {
  const parsed = JSON.parse(text) as { chapters?: unknown; summary?: unknown }

  return {
    chapters: normalizeGeminiChapters(parsed.chapters),
    summary: typeof parsed.summary === "string" ? parsed.summary : ""
  }
}

const runApi = async (
  payload: GenerateChaptersMessage["payload"],
  settings: Settings
): Promise<GenerationOutcome> => {
  if (!settings.apiKey) {
    throw new NeedsKeyError("No API key set")
  }

  if (payload.subtitleTranscript) {
    const text = await requestGemini(
      settings,
      [
        {
          text: buildSubtitleChapterPrompt({
            durationSeconds: payload.durationSeconds,
            title: payload.title,
            transcript: payload.subtitleTranscript
          })
        }
      ],
      API_TIMEOUT_FLOOR_MS,
      {
        longVideo: false,
        schema: CHAPTER_RESPONSE_SCHEMA
      }
    )

    return {
      ...parseChapterAnswer(text),
      method: "api",
      model: settings.model
    }
  }

  if (
    payload.durationSeconds !== null &&
    payload.durationSeconds > SAFE_MAX_VIDEO_SECONDS
  ) {
    return runApiInSections(payload, settings, payload.durationSeconds)
  }

  const text = await requestGemini(
    settings,
    [
      // Gemini reads public YouTube videos straight from the URL.
      { fileData: { fileUri: payload.videoUrl } },
      { text: buildChapterPrompt(payload) }
    ],
    computeProcessingTimeoutMs(
      payload.durationSeconds,
      API_TIMEOUT_FLOOR_MS,
      API_TIMEOUT_CEILING_MS
    ),
    {
      longVideo: Boolean(
        payload.durationSeconds && payload.durationSeconds > 60 * 60
      ),
      schema: CHAPTER_RESPONSE_SCHEMA
    }
  )

  return { ...parseChapterAnswer(text), method: "api", model: settings.model }
}

// Past what one request can take in (about 3 hours), the video goes in as a
// series of time ranges, one request each, run one after another so they
// don't trip rate limits together, and the chapters are joined afterwards.
// A failing section is retried once, unless the failure is one a retry can't
// fix (a bad key, an exhausted quota). Whatever a section reports is shifted
// onto the whole video's timeline by mergeChunkChapters.
const runApiInSections = async (
  payload: GenerateChaptersMessage["payload"],
  settings: Settings,
  durationSeconds: number
): Promise<GenerationOutcome> => {
  const chunks = planChunks(durationSeconds)
  const sections: { chapters: GeminiChapter[]; chunk: VideoChunk }[] = []
  const summaries: string[] = []

  for (const [index, chunk] of chunks.entries()) {
    const parts: GeminiPart[] = [
      {
        fileData: { fileUri: payload.videoUrl },
        videoMetadata: {
          endOffset: `${chunk.endSeconds}s`,
          startOffset: `${chunk.startSeconds}s`
        }
      },
      {
        text: buildChunkPrompt({
          chunk,
          part: index + 1,
          parts: chunks.length,
          title: payload.title
        })
      }
    ]
    const timeoutMs = computeProcessingTimeoutMs(
      chunk.endSeconds - chunk.startSeconds,
      API_TIMEOUT_FLOOR_MS,
      API_TIMEOUT_CEILING_MS
    )
    let answer: ReturnType<typeof parseChapterAnswer> | null = null
    let lastError: unknown = null

    for (let attempt = 0; attempt < 2 && !answer; attempt += 1) {
      try {
        answer = parseChapterAnswer(
          await requestGemini(settings, parts, timeoutMs, {
            longVideo: true,
            schema: CHAPTER_RESPONSE_SCHEMA
          })
        )
      } catch (error) {
        lastError = error

        if (/key|quota|not allowed/i.test(String(lastError))) {
          break
        }
      }
    }

    if (!answer) {
      throw new Error(
        `part ${index + 1} of ${chunks.length} failed: ${
          lastError instanceof Error ? lastError.message : String(lastError)
        }`
      )
    }

    sections.push({ chapters: answer.chapters, chunk })

    if (answer.summary) {
      summaries.push(answer.summary)
    }
  }

  return {
    chapters: mergeChunkChapters(sections),
    chunks: chunks.length,
    method: "api",
    model: settings.model,
    summary: await combineSummaries(settings, payload.title, summaries)
  }
}

// One short text-only request to turn the per-section summaries into one
// summary of the whole video. If it fails, the section summaries are joined
// instead; a worse summary isn't worth failing chapters that took several
// requests to produce.
const combineSummaries = async (
  settings: Settings,
  title: string,
  summaries: string[]
) => {
  if (summaries.length <= 1) {
    return summaries[0] ?? ""
  }

  try {
    const text = await requestGemini(
      settings,
      [
        {
          text: [
            `These are summaries of consecutive sections of one long video${title ? ` titled "${title}"` : ""}.`,
            "Write a single summary of the whole video in 2 to 3 plain English sentences.",
            "Answer with the summary only.",
            ...summaries.map(
              (summary, index) => `Section ${index + 1}: ${summary}`
            )
          ].join("\n")
        }
      ],
      API_TIMEOUT_FLOOR_MS,
      { longVideo: false }
    )

    return text.trim() || summaries.join(" ")
  } catch {
    return summaries.join(" ")
  }
}

// ---------------------------------------------------------------- Web method

type WebWaiter = {
  reject: (error: Error) => void
  resolve: (value: WebJobResultMessage["payload"]) => void
  tabId: number | null
}

const webWaiters = new Map<string, WebWaiter>()
// One Gemini tab job at a time; they share WEB_JOB_KEY.
let webQueue: Promise<unknown> = Promise.resolve()

const runWebNow = async (
  payload: GenerateChaptersMessage["payload"],
  settings: Settings
): Promise<GenerationOutcome> => {
  const requestId = crypto.randomUUID()
  const timeoutMs = payload.subtitleTranscript
    ? WEB_JOB_TIMEOUT_FLOOR_MS
    : computeProcessingTimeoutMs(
        payload.durationSeconds,
        WEB_JOB_TIMEOUT_FLOOR_MS,
        WEB_JOB_TIMEOUT_CEILING_MS
      )
  const prompt = payload.subtitleTranscript
    ? buildSubtitleWebPrompt({
        durationSeconds: payload.durationSeconds,
        requestId,
        title: payload.title,
        transcript: payload.subtitleTranscript
      })
    : buildWebPrompt({ ...payload, requestId })
  const job: WebJob = {
    createdAt: Date.now(),
    prompt,
    requestId,
    timeoutMs,
    videoId: payload.videoId,
    videoUrl: payload.videoUrl
  }

  await chrome.storage.local.set({ [WEB_JOB_KEY]: job })

  let tabId: number | null = null
  let windowId: number | null = null
  let timeout: ReturnType<typeof setTimeout> | undefined
  // Defaults to true: covers every failure that never produced a structured
  // result at all (window creation itself failing, this function's own
  // timeout firing, the window being closed from outside) — there's nothing
  // else to go on for those except showing whatever state the page is
  // actually in. A structured result overrides this explicitly, one way or
  // the other, before it's ever thrown further.
  let restoreWindowOnExit = true

  try {
    const result = await new Promise<WebJobResultMessage["payload"]>(
      (resolve, reject) => {
        const waiter: WebWaiter = { reject, resolve, tabId: null }

        webWaiters.set(requestId, waiter)
        timeout = setTimeout(
          () =>
            reject(
              new Error(
                `Gemini did not answer within ${Math.round(timeoutMs / 60000)} min`
              )
            ),
          timeoutMs
        )

        // The #yac- tag tells the Gemini content script this tab is ours.
        // A separate, minimized window instead of a tab in the current one:
        // Gemini never appears in the tab strip or steals focus while it
        // works. (Chrome briefly touches the taskbar creating any new
        // window, minimized or not; there is no way around that from an
        // extension.)
        chrome.windows
          .create({
            focused: false,
            state: "minimized",
            url: `${GEMINI_APP_URL}#yac-${requestId}`
          })
          .then((win) => {
            windowId = win.id ?? null
            tabId = win.tabs?.[0]?.id ?? null
            waiter.tabId = tabId
          })
          .catch((error) =>
            reject(new Error(`Could not open Gemini: ${error}`))
          )
      }
    )

    if (!result.ok) {
      // Explicit either way: Gemini answering but refusing or erroring is
      // fully explained by the error text already reported, so that case
      // leaves this false and the window closes like any other run. Only a
      // failure the user could actually act on by looking at the page (not
      // signed in, an unrecognized layout) keeps it open.
      restoreWindowOnExit = Boolean(result.keepWindowOpen)

      throw new Error(result.error)
    }

    // Success: the chat is saved in the Gemini account, so the window can go.
    restoreWindowOnExit = false

    if (settings.closeWebTab && windowId !== null) {
      await chrome.windows.remove(windowId).catch(() => undefined)
    }

    return {
      chapters: result.chapters,
      method: "web",
      summary: result.summary
    }
  } catch (error) {
    if (windowId !== null) {
      if (restoreWindowOnExit) {
        // So the user can see what went wrong (a sign-in page, for one)
        // instead of it staying minimized with no explanation.
        await chrome.windows
          .update(windowId, { focused: true, state: "normal" })
          .catch(() => undefined)
      } else {
        await chrome.windows.remove(windowId).catch(() => undefined)
      }
    }

    throw error
  } finally {
    clearTimeout(timeout)
    webWaiters.delete(requestId)

    const stored = await chrome.storage.local.get(WEB_JOB_KEY)

    if ((stored[WEB_JOB_KEY] as WebJob | undefined)?.requestId === requestId) {
      await chrome.storage.local.remove(WEB_JOB_KEY)
    }
  }
}

const runWeb = (
  payload: GenerateChaptersMessage["payload"],
  settings: Settings
) => {
  const run = webQueue.then(() => runWebNow(payload, settings))

  webQueue = run.catch(() => undefined)

  return run
}

chrome.tabs.onRemoved.addListener((closedTabId) => {
  for (const waiter of webWaiters.values()) {
    if (waiter.tabId === closedTabId) {
      waiter.reject(new Error("Gemini tab was closed before it answered"))
    }
  }
})

// ------------------------------------------------------------ Orchestration

const METHOD_LABEL: Record<ChapterSource, string> = {
  api: "API",
  web: "Gemini web"
}

const generate = async (
  payload: GenerateChaptersMessage["payload"]
): Promise<GenerateChaptersResponse> => {
  const { videoId, videoUrl } = payload

  if (!payload.force) {
    const existing = (await getStoredResults())[videoId]

    if (existing && existing.chapters.length > 0) {
      return { chapterCount: existing.chapters.length, ok: true }
    }
  }

  if (await isInFlight(videoId)) {
    return { error: "Already generating", ok: false }
  }

  const settings = await getSettings()
  // A subtitle transcript is plain text, so even a 3+ hour movie fits in one
  // free web request without needing API video chunking.
  const methods = chooseMethods(
    settings,
    payload.subtitleTranscript ? null : payload.durationSeconds
  )
  const primary = methods[0]
  const errors: string[] = []
  const stopKeepAlive = keepAlive()

  await setInFlight(videoId, true)

  try {
    for (const method of methods) {
      // An unconfigured API is not worth reporting when it is only the backup.
      if (method === "api" && !settings.apiKey && method !== primary) {
        continue
      }

      try {
        const outcome =
          method === "api"
            ? await runApi(payload, settings)
            : await runWeb(payload, settings)

        // A "successful" answer with no chapters used to be saved as if it
        // were a result. That meant Regenerate could replace good chapters
        // with an empty list, and the empty entry read as "not done", so the
        // same video was queried again and again. It's a failure instead,
        // which also lets the other method have a go.
        if (outcome.chapters.length === 0) {
          throw new Error(
            "it answered, but found no chapters it was confident about"
          )
        }

        await storeResult(payload, outcome, method !== primary)

        if (settings.autoBackup) {
          await writeArchiveBackup()
        }

        return { chapterCount: outcome.chapters.length, ok: true }
      } catch (error) {
        if (error instanceof NeedsKeyError && !settings.fallback) {
          void chrome.runtime.openOptionsPage()

          return {
            error: "Add a Gemini API key in the extension options",
            needsKey: true,
            ok: false
          }
        }

        const message = error instanceof Error ? error.message : String(error)

        console.warn(`[yt-auto-chapters] ${method} failed:`, message)
        errors.push(`${METHOD_LABEL[method]}: ${message}`)
      }
    }

    return { error: errors.join(" | ") || "Nothing to try", ok: false }
  } finally {
    stopKeepAlive()
    await setInFlight(videoId, false)
  }
}

const listModels = async (apiKey: string): Promise<ListModelsResponse> => {
  try {
    const response = await fetch(`${API_BASE}/models?pageSize=1000`, {
      headers: { "x-goog-api-key": apiKey }
    })
    const data = await response.json().catch(() => ({}))

    if (!response.ok) {
      return {
        error: describeApiError(response.status, data?.error?.message ?? ""),
        ok: false
      }
    }

    const models = (data.models ?? [])
      .filter(
        (model: { name: string; supportedGenerationMethods?: string[] }) =>
          model.name.includes("gemini") &&
          model.supportedGenerationMethods?.includes("generateContent")
      )
      .map((model: { displayName?: string; name: string }) => ({
        displayName: model.displayName ?? model.name,
        name: model.name.replace(/^models\//, "")
      }))

    return { models, ok: true }
  } catch (error) {
    return { error: String(error), ok: false }
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message?.type) {
    case "GENERATE_CHAPTERS":
      void generate((message as GenerateChaptersMessage).payload).then(
        sendResponse
      )

      return true

    case "BACKUP_NOW":
      void writeArchiveBackup().then(sendResponse)

      return true

    case "LIST_MODELS":
      void listModels((message as ListModelsMessage).payload.apiKey).then(
        sendResponse
      )

      return true

    case "WEB_JOB_RESULT": {
      const { payload } = message as WebJobResultMessage

      webWaiters.get(payload.requestId)?.resolve(payload)

      return false
    }

    default:
      return false
  }
})

export {}
