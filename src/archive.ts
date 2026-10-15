// Saved chapters leave the browser through here (export, the automatic
// backup file) and come back through here (import). Kept free of any
// chrome.* calls so it can be tested on its own.

import {
  MAX_STORED_RESULTS,
  normalizeGeminiChapters,
  type ChapterMetadata,
  type GeminiVideoChapterResult,
  type StoredGeminiChapterResults
} from "./chapters"

export const ARCHIVE_FORMAT = "yt-auto-chapters-archive"
export const ARCHIVE_VERSION = 1

export type ChapterArchive = {
  count: number
  exportedAt: number
  extensionVersion: string
  format: typeof ARCHIVE_FORMAT
  results: StoredGeminiChapterResults
  version: typeof ARCHIVE_VERSION
}

export const buildArchive = (
  results: StoredGeminiChapterResults,
  extensionVersion: string
): ChapterArchive => ({
  count: Object.keys(results).length,
  exportedAt: Date.now(),
  extensionVersion,
  format: ARCHIVE_FORMAT,
  results,
  version: ARCHIVE_VERSION
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const VIDEO_ID_PATTERN = /^[\w-]{11}$/

// Accepts an archive file written by this extension, a plain map of
// videoId to result, or a plain list of { videoId, chapters, ... } rows (the
// shape produced when rebuilding from Gemini chat history). Anything that
// isn't a usable row is counted and skipped rather than failing the whole
// file, so one bad entry can't make the rest unrecoverable.
export const parseArchive = (text: string) => {
  let data: unknown

  try {
    data = JSON.parse(text)
  } catch {
    throw new Error("That file isn't valid JSON")
  }

  let rows: unknown[] = []

  if (Array.isArray(data)) {
    rows = data
  } else if (isRecord(data) && data.format === ARCHIVE_FORMAT) {
    rows = Array.isArray(data.results)
      ? data.results
      : isRecord(data.results)
        ? Object.values(data.results)
        : []
  } else if (isRecord(data)) {
    rows = Object.values(data)
  }

  const results: StoredGeminiChapterResults = {}
  let skipped = 0

  for (const row of rows) {
    if (!isRecord(row)) {
      skipped += 1

      continue
    }

    const videoId = typeof row.videoId === "string" ? row.videoId : ""
    const chapters = normalizeGeminiChapters(row.chapters)

    if (!VIDEO_ID_PATTERN.test(videoId) || chapters.length === 0) {
      skipped += 1

      continue
    }

    const metadata =
      isRecord(row.metadata) && typeof row.metadata.method === "string"
        ? (row.metadata as unknown as ChapterMetadata)
        : undefined

    const result: GeminiVideoChapterResult = {
      capturedAt:
        typeof row.capturedAt === "number" ? row.capturedAt : Date.now(),
      chapters,
      requestId:
        typeof row.requestId === "string" ? row.requestId : crypto.randomUUID(),
      source:
        typeof row.source === "string" && row.source
          ? row.source
          : "Imported from a backup",
      summary: typeof row.summary === "string" ? row.summary : "",
      videoId,
      videoUrl: `https://www.youtube.com/watch?v=${videoId}`
    }

    if (metadata) {
      result.metadata = metadata
    }

    results[videoId] = result
  }

  return { results, skipped }
}

// Importing must never replace chapters you already have with older ones from
// a file: a video that already has chapters is left alone, and only videos
// that are missing (or were saved empty) are filled in.
export const mergeResults = (
  existing: StoredGeminiChapterResults,
  incoming: StoredGeminiChapterResults
) => {
  const merged = { ...existing }
  let added = 0
  let kept = 0

  for (const [videoId, result] of Object.entries(incoming)) {
    const current = merged[videoId]

    if (current && current.chapters.length > 0) {
      kept += 1

      continue
    }

    merged[videoId] = result
    added += 1
  }

  return { added, kept, merged: trimResults(merged) }
}

// Keeps the cache bounded: oldest results go first.
export const trimResults = (results: StoredGeminiChapterResults) => {
  const ids = Object.keys(results)

  if (ids.length <= MAX_STORED_RESULTS) {
    return results
  }

  const trimmed = { ...results }

  ids
    .sort((a, b) => trimmed[a].capturedAt - trimmed[b].capturedAt)
    .slice(0, ids.length - MAX_STORED_RESULTS)
    .forEach((id) => delete trimmed[id])

  return trimmed
}
