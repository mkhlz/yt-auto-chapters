// Parses .srt and .vtt subtitle files into a compact, timestamped transcript
// that Gemini can chapter as plain text — useful when YouTube has no captions
// on a video and Gemini web can't watch it directly.

import { formatTimestamp } from "~chapters"

export type SubtitleCue = {
  endSeconds: number
  startSeconds: number
  text: string
}

const TIMING_LINE =
  /^(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{1,3}/

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&apos;": "'",
  "&gt;": ">",
  "&lt;": "<",
  "&nbsp;": " ",
  "&quot;": '"',
  "&#39;": "'"
}

export const parseSubtitleTimestampToSeconds = (value: string) => {
  const match = value
    .trim()
    .match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.,]\d{1,3})?$/)

  if (!match) {
    return null
  }

  const hours = match[1] ? Number(match[1]) : 0
  const minutes = Number(match[2])
  const seconds = Number(match[3])

  if (
    Number.isNaN(hours) ||
    Number.isNaN(minutes) ||
    Number.isNaN(seconds) ||
    minutes >= 60 ||
    seconds >= 60
  ) {
    return null
  }

  return hours * 3600 + minutes * 60 + seconds
}

const cleanCueText = (lines: string[]) =>
  lines
    .join(" ")
    // Strip VTT/HTML tags (<c>, <v Name>, <00:01:02.000>, <i>, <font ...>, etc.)
    .replace(/<[^>]+>/g, "")
    // Strip ASS/SSA override blocks like {\an8} or {\i1}
    .replace(/\{\\[^}]*\}/g, "")
    .replace(
      /&(?:amp|apos|gt|lt|nbsp|quot|#39);/gi,
      (entity) => HTML_ENTITIES[entity.toLowerCase()] ?? entity
    )
    .replace(/\s+/g, " ")
    .trim()

export const parseSubtitles = (raw: string): SubtitleCue[] => {
  const normalized = raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
  const blocks = normalized.split(/\n{2,}/)
  const cues: SubtitleCue[] = []

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)

    if (lines.length === 0) {
      continue
    }

    const first = lines[0]

    if (
      /^WEBVTT\b/i.test(first) ||
      /^NOTE\b/i.test(first) ||
      /^STYLE\b/i.test(first) ||
      /^REGION\b/i.test(first)
    ) {
      continue
    }

    const timingIndex = lines.findIndex((line) => TIMING_LINE.test(line))

    if (timingIndex === -1) {
      continue
    }

    const [rawStart, rawEndWithSettings] = lines[timingIndex].split("-->")
    const rawEnd = rawEndWithSettings?.trim().split(/\s+/)[0] ?? ""
    const startSeconds = parseSubtitleTimestampToSeconds(rawStart)
    const endSeconds = parseSubtitleTimestampToSeconds(rawEnd)

    if (startSeconds === null) {
      continue
    }

    const text = cleanCueText(lines.slice(timingIndex + 1))

    if (!text) {
      continue
    }

    const previous = cues[cues.length - 1]

    // Auto-generated VTT files often repeat the same line across rolling cues.
    if (previous && previous.text === text) {
      previous.endSeconds = Math.max(
        previous.endSeconds,
        endSeconds ?? startSeconds
      )
      continue
    }

    cues.push({
      endSeconds: Math.max(startSeconds, endSeconds ?? startSeconds),
      startSeconds,
      text
    })
  }

  return cues.sort((left, right) => left.startSeconds - right.startSeconds)
}

export const DEFAULT_TRANSCRIPT_BUCKET_SECONDS = 20
export const MAX_TRANSCRIPT_CHARS = 100_000

// Groups consecutive cues into short timestamped windows so a 2-hour movie's
// subtitles fit cleanly in one prompt without losing chapter-level timing.
export const compactTranscript = (
  cues: SubtitleCue[],
  options: { bucketSeconds?: number; maxChars?: number } = {}
) => {
  if (cues.length === 0) {
    return ""
  }

  const bucketSeconds = Math.max(
    1,
    options.bucketSeconds ?? DEFAULT_TRANSCRIPT_BUCKET_SECONDS
  )
  const maxChars = options.maxChars ?? MAX_TRANSCRIPT_CHARS
  const lines: string[] = []
  let windowStart = cues[0].startSeconds
  let buffer: string[] = []

  const flush = () => {
    if (buffer.length === 0) {
      return
    }

    lines.push(`[${formatTimestamp(windowStart)}] ${buffer.join(" ")}`)
    buffer = []
  }

  for (const cue of cues) {
    if (
      buffer.length > 0 &&
      cue.startSeconds - windowStart >= bucketSeconds
    ) {
      flush()
      windowStart = cue.startSeconds
    } else if (buffer.length === 0) {
      windowStart = cue.startSeconds
    }

    buffer.push(cue.text)
  }

  flush()

  const joined = lines.join("\n")

  if (joined.length <= maxChars) {
    return joined
  }

  // If a transcript is unusually dense/long, keep the start, the end, and an
  // even spread of lines in between rather than cutting off the ending.
  if (lines.length <= 2) {
    return joined.slice(0, maxChars)
  }

  const first = lines[0]
  const last = lines[lines.length - 1]
  const middle = lines.slice(1, -1)
  const middleBudget = maxChars - first.length - last.length - 2

  if (middleBudget <= 0) {
    return `${first}\n${last}`.slice(0, maxChars)
  }

  const middleTotalChars =
    middle.reduce((sum, line) => sum + line.length, 0) +
    Math.max(0, middle.length - 1)
  const keepRatio = Math.min(1, middleBudget / Math.max(1, middleTotalChars))
  const keptMiddle: string[] = []
  let usedChars = 0

  for (let index = 0; index < middle.length; index += 1) {
    const expectedCount = Math.floor((index + 1) * keepRatio)

    if (keptMiddle.length >= expectedCount) {
      continue
    }

    const line = middle[index]
    const extra = line.length + (keptMiddle.length > 0 ? 1 : 0)

    if (usedChars + extra > middleBudget) {
      break
    }

    keptMiddle.push(line)
    usedChars += extra
  }

  return [first, ...keptMiddle, last].join("\n")
}
