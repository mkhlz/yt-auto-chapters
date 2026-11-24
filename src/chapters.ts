// Shared between the background worker, the YouTube content script and the
// popup: storage keys, settings, the prompt and timestamp normalization.

export const VIDEO_CHAPTERS_KEY = "gemini-video-chapters"
export const IN_FLIGHT_REQUESTS_KEY = "in-flight-chapter-requests"
// The job the Gemini web tab should run next. Written by the background
// worker, consumed by the gemini.google.com content script.
export const WEB_JOB_KEY = "gemini-web-job"
export const SETTINGS_KEY = "settings"
// Where the user dragged the floating Chapters button to, as a fraction of
// the room it has to move in on each axis (0 = top/left, 1 = bottom/right),
// so it lands in the same relative spot at any player size, fullscreen
// included.
export const BUTTON_POSITION_KEY = "chapters-button-position"

export type ButtonPosition = { x: number; y: number }

// Relative to the browser's Downloads folder. One fixed name, overwritten each
// time, so it's always the current full copy rather than a pile of files.
export const ARCHIVE_FILE = "YT Auto Chapters/archive.json"

export const GEMINI_APP_URL = "https://gemini.google.com/app"
export const DEFAULT_MODEL = "gemini-2.5-flash"
// Keep storage bounded; oldest results are dropped past this.
export const MAX_STORED_RESULTS = 500

// Google's own video-understanding docs: "Models with a 1M context window
// can process videos up to 3 hours long by default (at low media
// resolution)" — which is what an unspecified resolution already resolves to
// for video, so this is the ceiling for a normal request, not something
// reachable only with extra configuration. Past this, coverage of the back
// half of the video gets less reliable rather than failing outright, so this
// is used to warn before generating, not to block it.
export const SAFE_MAX_VIDEO_SECONDS = 3 * 60 * 60

// Processing time is roughly proportional to how much video there is to look
// at, not to the video's own wall-clock length, but a multi-hour film still
// deserves more slack than a short clip so a slow-but-working request isn't
// cut off by our own timeout rather than Gemini's. Floor covers fixed
// overhead (opening a window, submitting a prompt) that doesn't scale with
// video length; ceiling keeps a stuck request from hanging indefinitely.
export const computeProcessingTimeoutMs = (
  durationSeconds: number | null,
  floorMs: number,
  ceilingMs: number
) => {
  if (!durationSeconds || durationSeconds <= 0) {
    return floorMs
  }

  const minutes = durationSeconds / 60

  return Math.min(ceilingMs, floorMs + minutes * 5000)
}

export const API_TIMEOUT_FLOOR_MS = 5 * 60 * 1000
export const API_TIMEOUT_CEILING_MS = 20 * 60 * 1000

// Floor and ceiling for the web tab's own version of the same scaling: how
// long it gets to open, submit the prompt, and read back an answer.
export const WEB_JOB_TIMEOUT_FLOOR_MS = 4 * 60 * 1000
export const WEB_JOB_TIMEOUT_CEILING_MS = 20 * 60 * 1000

// Bump whenever chapterRules/buildChapterPrompt/buildWebPrompt changes in a
// way that would affect existing output (a new rule, a language change, a
// different response shape). Stored with every result, so a stale-looking
// cached video can be told apart from "this is just what the current prompt
// produces" without having to remember dates.
//   1 - original prompt, chapter language matched the video's own language
//   2 - chapters and summary always in English, regardless of video language
export const PROMPT_VERSION = 2

// A request older than this is treated as dead (worker killed, tab closed).
// Must exceed the longest a legitimate request can actually take: both
// methods run in sequence when fallback is on, each up to its own ceiling,
// plus room for the overhead of opening a window and waiting on it. Too
// short here and a still-working request on a long video gets treated as
// dead and started a second time; that duplicate run is the real cost of
// getting this wrong, not how quickly a genuinely dead one is noticed (the
// button itself no longer waits on this — see requestChapters).
export const IN_FLIGHT_TTL_MS =
  API_TIMEOUT_CEILING_MS + WEB_JOB_TIMEOUT_CEILING_MS + 2 * 60 * 1000

export type GeminiChapter = {
  end?: string
  start: string
  title: string
}

export type ChapterSource = "api" | "web"

// Everything about how a result was produced, kept alongside it so a cached
// result from weeks ago can be told apart from what generating it again
// today would actually produce (a different model, a fixed prompt bug, the
// fallback method kicking in, and so on). Optional throughout: results
// cached before this existed have none of it, and every reader has to cope
// with that rather than assume it's always present.
export type ChapterMetadata = {
  // The extension's own version (manifest "version"), e.g. "0.1.0".
  extensionVersion: string
  // True when generated from a user-supplied .srt/.vtt transcript instead of
  // having Gemini watch the video directly.
  fromSubtitles?: boolean
  generatedAt: number
  // "api" or "web", whichever actually produced this result.
  method: ChapterSource
  // Set only for method "api". The web method's effective model is whatever
  // Gemini's own web app had selected at the time, which isn't observable.
  model?: string
  promptVersion: number
  // Set when a video too long for one request was processed in sections.
  chunks?: number
  // True when this came from the fallback method because the configured
  // primary failed for this request.
  usedFallback: boolean
  videoDurationSeconds: number | null
  videoTitle: string
}

export type GeminiVideoChapterResult = {
  capturedAt: number
  chapters: GeminiChapter[]
  metadata?: ChapterMetadata
  requestId: string
  // Short human-readable label derived from metadata, e.g.
  // "Gemini API (gemini-2.5-flash)". Kept even though metadata now carries
  // the same information structured, since this is what's already shown in
  // the sidebar and popup.
  source?: string
  summary: string
  videoId: string
  videoUrl: string
}

// A one-line description of a result, from its metadata when present
// (results cached before metadata existed have none, so this also takes the
// old free-text `source` string as a fallback for those).
export const describeChapterResult = (
  metadata: ChapterMetadata | undefined,
  legacySource?: string
) => {
  if (!metadata) {
    return legacySource ?? "Unknown source"
  }

  const parts = [
    metadata.method === "api"
      ? `Gemini API${metadata.model ? ` (${metadata.model})` : ""}`
      : "Gemini web"
  ]

  if (metadata.fromSubtitles) {
    parts.push("from subtitles")
  }

  if (metadata.usedFallback) {
    parts.push("fallback")
  }

  return parts.join(", ")
}

export type StoredGeminiChapterResults = Record<
  string,
  GeminiVideoChapterResult
>

// videoId -> timestamp the request started
export type InFlightRequests = Record<string, number>

export type Settings = {
  apiKey: string
  // After each successful generation, write the whole saved-chapters cache to
  // a file in Downloads (ARCHIVE_FILE), so it survives removing the extension
  // or clearing the browser's data, both of which wipe extension storage.
  autoBackup: boolean
  // Spend the API key only on videos too long for one free request (see
  // SAFE_MAX_VIDEO_SECONDS), which is the one case the free method can't do
  // properly. Every shorter video uses the free Gemini website, whatever the
  // main method says and even when the website fails, so a paid key can
  // never be charged for something that didn't need it.
  apiOnlyForLong: boolean
  // Try the other method when the primary one fails.
  fallback: boolean
  // Close the Gemini tab after its answer is read. The chat stays in the
  // Gemini account history either way.
  closeWebTab: boolean
  model: string
  primary: ChapterSource
}

export const DEFAULT_SETTINGS: Settings = {
  apiKey: "",
  apiOnlyForLong: true,
  autoBackup: true,
  closeWebTab: true,
  fallback: true,
  model: DEFAULT_MODEL,
  primary: "web"
}

export const withSettingDefaults = (value: Partial<Settings> | undefined) => ({
  ...DEFAULT_SETTINGS,
  ...(value ?? {})
})

export type WebJob = {
  createdAt: number
  prompt: string
  requestId: string
  // Set by the content script once the prompt is sent.
  submittedAt?: number
  // How long this specific job gets before it's treated as dead, scaled by
  // the background worker from the video's length (computeProcessingTimeoutMs).
  timeoutMs: number
  videoId: string
  videoUrl: string
}

// Sent by the gemini.google.com content script.
export type WebJobResultMessage = {
  payload:
    | {
        chapters: GeminiChapter[]
        ok: true
        requestId: string
        summary: string
      }
    | {
        error: string
        // True only for failures the user can do something about by
        // looking at the actual page (not signed in, an unrecognized
        // layout). Gemini answering but refusing/erroring is fully
        // explained by the error text already, so that case leaves this
        // unset and the window just closes like a normal run.
        keepWindowOpen?: boolean
        ok: false
        requestId: string
      }
  type: "WEB_JOB_RESULT"
}

export type GenerateChaptersMessage = {
  payload: {
    durationSeconds: number | null
    // Ignore a stored result and ask again.
    force: boolean
    // Optional compacted transcript parsed from a user-supplied .srt/.vtt file.
    subtitleTranscript?: string
    title: string
    videoId: string
    videoUrl: string
  }
  type: "GENERATE_CHAPTERS"
}

export type BackupNowMessage = { type: "BACKUP_NOW" }

export type BackupNowResponse =
  | { count: number; ok: true; path: string }
  | { error: string; ok: false }

export type ListModelsMessage = {
  payload: { apiKey: string }
  type: "LIST_MODELS"
}

export type GenerateChaptersResponse =
  | { chapterCount: number; ok: true }
  | { error: string; needsKey?: boolean; ok: false }

export type ListModelsResponse =
  | { models: { displayName: string; name: string }[]; ok: true }
  | { error: string; ok: false }

export const extractYoutubeVideoId = (videoUrl: string) => {
  try {
    const url = new URL(videoUrl)

    if (url.hostname !== "www.youtube.com" || url.pathname !== "/watch") {
      return null
    }

    return url.searchParams.get("v")
  } catch {
    return null
  }
}

const chapterRules = (options: {
  durationSeconds: number | null
  title: string
}) => {
  const duration =
    options.durationSeconds && options.durationSeconds > 0
      ? formatTimestamp(Math.floor(options.durationSeconds))
      : null

  return [
    options.title ? `Video title: ${options.title}` : "",
    duration
      ? `Video length: ${duration}. Every timestamp must be before this.`
      : "",
    "Rules:",
    "- The first chapter starts at 0:00.",
    "- Start a new chapter where the topic actually changes. Use the speech and what is on screen, and put each start time at the moment the new topic begins.",
    "- Aim for one chapter every 2 to 6 minutes, fewer for short videos. Never pad with filler chapters.",
    "- Titles are short (2 to 8 words) and specific to what is discussed. No numbering, no emojis.",
    "- Write titles and the summary in English, always, even when the video is in another language. Translate the meaning; do not transliterate.",
    "- Timestamps use M:SS, or H:MM:SS once past one hour.",
    "- summary is 2 to 3 plain sentences about the whole video, in English.",
    "- If you cannot follow the video well enough to place chapters, return an empty chapters array instead of guessing."
  ].filter(Boolean)
}

// Prompt for the API, where the video is attached and structured output
// enforces the JSON shape.
export const buildChapterPrompt = (options: {
  durationSeconds: number | null
  title: string
}) =>
  [
    "Create navigation chapters for the attached YouTube video, like the chapters a careful creator would add to the description.",
    ...chapterRules(options)
  ].join("\n")

// Prompt for the Gemini web app, which only gets the URL and answers in
// free text. The requestId ties the answer back to this request.
export const buildWebPrompt = (options: {
  durationSeconds: number | null
  requestId: string
  title: string
  videoUrl: string
}) =>
  [
    `Watch this YouTube video and create navigation chapters for it, like the chapters a careful creator would add to the description: ${options.videoUrl}`,
    ...chapterRules(options),
    // No literal backticks or sample JSON with the real requestId here: this
    // prompt is visible on the page next to the answer and must never parse
    // as one.
    "Answer with a single JSON code block and nothing else. The JSON object has the keys requestId (string), summary (string) and chapters (array of objects with start and title strings).",
    `Set requestId to ${options.requestId}`
  ].join("\n")

// Prompt for generating chapters from a user-supplied .srt/.vtt transcript
// via the API (text-only, structured JSON output).
export const buildSubtitleChapterPrompt = (options: {
  durationSeconds: number | null
  title: string
  transcript: string
}) =>
  [
    "Create navigation chapters for this YouTube video from its timestamped subtitle transcript below, like the chapters a careful creator would add to the description.",
    ...chapterRules(options),
    "Transcript:",
    options.transcript
  ].join("\n")

// Same subtitle prompt for the Gemini web app (free, text-only, no YouTube
// captions needed).
export const buildSubtitleWebPrompt = (options: {
  durationSeconds: number | null
  requestId: string
  title: string
  transcript: string
}) =>
  [
    "Create navigation chapters for this YouTube video from its timestamped subtitle transcript below, like the chapters a careful creator would add to the description.",
    ...chapterRules(options),
    "Answer with a single JSON code block and nothing else. The JSON object has the keys requestId (string), summary (string) and chapters (array of objects with start and title strings).",
    `Set requestId to ${options.requestId}`,
    "Transcript:",
    options.transcript
  ].join("\n")

// Finds a ```json block (or bare object) carrying our requestId in text
// scraped from the Gemini web page.
export const parseWebAnswer = (text: string, requestId: string) => {
  const candidates: string[] = []
  const trimmed = text.trim()

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    candidates.push(trimmed)
  }

  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) {
      candidates.push(match[1].trim())
    }
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as {
        chapters?: unknown
        requestId?: unknown
        summary?: unknown
      }

      if (parsed.requestId !== requestId) {
        continue
      }

      return {
        chapters: normalizeGeminiChapters(parsed.chapters),
        summary: typeof parsed.summary === "string" ? parsed.summary : ""
      }
    } catch {
      continue
    }
  }

  return null
}

// JSON schema for Gemini structured output (OpenAPI subset).
export const CHAPTER_RESPONSE_SCHEMA = {
  properties: {
    chapters: {
      items: {
        properties: {
          start: { type: "STRING" },
          title: { type: "STRING" }
        },
        propertyOrdering: ["start", "title"],
        required: ["start", "title"],
        type: "OBJECT"
      },
      type: "ARRAY"
    },
    summary: { type: "STRING" }
  },
  propertyOrdering: ["summary", "chapters"],
  required: ["summary", "chapters"],
  type: "OBJECT"
}

export const parseTimestampToSeconds = (value: string) => {
  const parts = value
    .trim()
    .split(":")
    .map((part) => Number(part))

  if (
    parts.length < 2 ||
    parts.length > 3 ||
    parts.some((part) => Number.isNaN(part) || part < 0)
  ) {
    return null
  }

  if (parts.length === 2) {
    const [minutes, seconds] = parts

    if (seconds >= 60) {
      return null
    }

    return minutes * 60 + seconds
  }

  const [hours, minutes, seconds] = parts

  if (minutes >= 60 || seconds >= 60) {
    return null
  }

  return hours * 3600 + minutes * 60 + seconds
}

export const formatTimestamp = (totalSeconds: number) => {
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60

  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
  }

  return `${minutes}:${String(seconds).padStart(2, "0")}`
}

export const normalizeTimestamp = (value: string) => {
  const totalSeconds = parseTimestampToSeconds(value)

  if (totalSeconds === null) {
    return null
  }

  return formatTimestamp(totalSeconds)
}

export const normalizeGeminiChapters = (value: unknown): GeminiChapter[] => {
  if (!Array.isArray(value)) {
    return []
  }

  const chaptersByStart = new Map<number, GeminiChapter>()

  for (const entry of value) {
    if (!entry || typeof entry !== "object") {
      continue
    }

    const rawChapter = entry as {
      end?: unknown
      start?: unknown
      title?: unknown
    }
    const title =
      typeof rawChapter.title === "string" ? rawChapter.title.trim() : ""
    const start =
      typeof rawChapter.start === "string"
        ? normalizeTimestamp(rawChapter.start)
        : null

    if (!title || !start) {
      continue
    }

    const startSeconds = parseTimestampToSeconds(start)

    if (startSeconds === null) {
      continue
    }

    const normalizedChapter: GeminiChapter = { start, title }

    if (typeof rawChapter.end === "string") {
      const end = normalizeTimestamp(rawChapter.end)
      const endSeconds = end ? parseTimestampToSeconds(end) : null

      if (end && endSeconds !== null && endSeconds > startSeconds) {
        normalizedChapter.end = end
      }
    }

    chaptersByStart.set(startSeconds, normalizedChapter)
  }

  return Array.from(chaptersByStart.entries())
    .sort(([leftSeconds], [rightSeconds]) => leftSeconds - rightSeconds)
    .map(([, chapter]) => chapter)
}

// ----------------------------------------------------------- Long videos

// A video past SAFE_MAX_VIDEO_SECONDS doesn't fit in one request, but the API
// can be pointed at a time range of it (videoMetadata startOffset/endOffset
// on the video part), so a long video is processed as a series of sections
// that each fit comfortably, and the chapters are joined afterwards.
// 90 minutes is about 540k tokens at the default video resolution, well
// inside a 1M window with room for the prompt and the answer.
export const CHUNK_SECONDS = 90 * 60
// A short leftover is folded into the section before it rather than making a
// section of its own: a 5-minute tail has too little context to chapter.
export const MIN_LAST_CHUNK_SECONDS = 10 * 60

export type VideoChunk = { endSeconds: number; startSeconds: number }

export const planChunks = (durationSeconds: number): VideoChunk[] => {
  const total = Math.floor(durationSeconds)

  if (total <= SAFE_MAX_VIDEO_SECONDS) {
    return [{ endSeconds: total, startSeconds: 0 }]
  }

  let count = Math.ceil(total / CHUNK_SECONDS)

  if (
    count > 1 &&
    total - (count - 1) * CHUNK_SECONDS < MIN_LAST_CHUNK_SECONDS
  ) {
    count -= 1
  }

  const chunks: VideoChunk[] = []

  for (let i = 0; i < count; i += 1) {
    chunks.push({
      endSeconds: i === count - 1 ? total : (i + 1) * CHUNK_SECONDS,
      startSeconds: i * CHUNK_SECONDS
    })
  }

  return chunks
}

// Same rules as a whole-video request, plus what this section is and how to
// time things, since the model sees only a slice of the video.
export const buildChunkPrompt = (options: {
  chunk: VideoChunk
  part: number
  parts: number
  title: string
}) => {
  const length = options.chunk.endSeconds - options.chunk.startSeconds

  return [
    `Create navigation chapters for the attached YouTube video, like the chapters a careful creator would add to the description. The attached video is only section ${options.part} of ${options.parts} of a longer video (it runs from ${formatTimestamp(options.chunk.startSeconds)} to ${formatTimestamp(options.chunk.endSeconds)} of the whole), so chapter only what is in this section.`,
    `Time every chapter from the start of THIS section, which is 0:00. Do not add any offset for where the section sits in the whole video.`,
    ...chapterRules({ durationSeconds: length, title: options.title }).filter(
      // The whole-video rule about starting at 0:00 still holds for the
      // section, and the length is the section's, not the video's.
      Boolean
    ),
    `summary covers only this section.`
  ].join("\n")
}

const normalizeTitle = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

// Joins per-section chapters into one list on the whole video's timeline.
//
// The model is told to time from the start of its section, but if it returns
// whole-video timestamps instead (a timestamp past the section's own length,
// that is still inside the section's real span), they're used as they are
// rather than shifted a second time. Chapters are clamped into their
// section, sorted, and de-duplicated: two at the same second keep the first,
// and a section opening with the same chapter title its predecessor ended on
// is the same chapter continuing across the cut, not a new one.
export const mergeChunkChapters = (
  sections: { chapters: GeminiChapter[]; chunk: VideoChunk }[]
): GeminiChapter[] => {
  const merged: { seconds: number; title: string }[] = []

  for (const { chapters, chunk } of sections) {
    const length = chunk.endSeconds - chunk.startSeconds
    const absolute: { seconds: number; title: string }[] = []

    for (const chapter of chapters) {
      const reported = parseTimestampToSeconds(chapter.start)

      if (reported === null || !chapter.title.trim()) {
        continue
      }

      const alreadyWholeVideo =
        chunk.startSeconds > 0 &&
        reported > length + 30 &&
        reported >= chunk.startSeconds &&
        reported <= chunk.endSeconds + 30
      const seconds = alreadyWholeVideo
        ? reported
        : chunk.startSeconds + reported

      absolute.push({
        seconds: Math.min(
          chunk.endSeconds,
          Math.max(chunk.startSeconds, seconds)
        ),
        title: chapter.title.trim()
      })
    }

    absolute.sort((a, b) => a.seconds - b.seconds)

    absolute.forEach((entry, index) => {
      const previous = merged[merged.length - 1]

      if (previous && previous.seconds === entry.seconds) {
        return
      }

      if (
        index === 0 &&
        previous &&
        normalizeTitle(previous.title) === normalizeTitle(entry.title)
      ) {
        return
      }

      merged.push(entry)
    })
  }

  return merged.map(({ seconds, title }) => ({
    start: formatTimestamp(seconds),
    title
  }))
}

// Which methods to try for a video, in order. Pure so every combination of
// settings and length can be tested without a browser.
export const chooseMethods = (
  settings: Settings,
  durationSeconds: number | null
): ChapterSource[] => {
  const isLong =
    durationSeconds !== null && durationSeconds > SAFE_MAX_VIDEO_SECONDS
  const useKey = isLong && Boolean(settings.apiKey)

  // The key is for long videos and nothing else: no main method, no
  // fallback after the free method fails, nothing reaches it for a video
  // that fits in one free request.
  if (settings.apiOnlyForLong) {
    if (!useKey) {
      return ["web"]
    }

    return settings.fallback ? ["api", "web"] : ["api"]
  }

  // Otherwise a long video still goes to the API first when there's a key,
  // because only the API can be given a time range, with the configured main
  // method for everything else.
  const primary: ChapterSource = useKey ? "api" : settings.primary
  const other: ChapterSource = primary === "api" ? "web" : "api"

  return settings.fallback ? [primary, other] : [primary]
}
