import { expect, test } from "@playwright/test"

import {
  buildSubtitleChapterPrompt,
  buildSubtitleWebPrompt,
  describeChapterResult
} from "../src/chapters"
import {
  compactTranscript,
  parseSubtitles,
  parseSubtitleTimestampToSeconds
} from "../src/subtitles"

test("parses SRT and VTT timestamps into seconds", () => {
  expect(parseSubtitleTimestampToSeconds("00:00:05,250")).toBe(5)
  expect(parseSubtitleTimestampToSeconds("01:02:03.900")).toBe(3723)
  expect(parseSubtitleTimestampToSeconds("12:34.500")).toBe(754)
  expect(parseSubtitleTimestampToSeconds("not a time")).toBeNull()
})

test("parses standard SRT with BOM, CRLF, tags, and entities", () => {
  const srt = [
    "\uFEFF1",
    "00:00:02,000 --> 00:00:05,500",
    "<i>Welcome</i> to the",
    "new house &amp; garden.",
    "",
    "2",
    "01:05:10,100 --> 01:05:14,000",
    "{\\an8}<font color=\"#fff\">Who&#39;s there?</font>"
  ].join("\r\n")

  expect(parseSubtitles(srt)).toEqual([
    {
      endSeconds: 5,
      startSeconds: 2,
      text: "Welcome to the new house & garden."
    },
    {
      endSeconds: 3914,
      startSeconds: 3910,
      text: "Who's there?"
    }
  ])
})

test("parses VTT headers, ignores NOTE/STYLE blocks, and deduplicates rolling cues", () => {
  const vtt = [
    "WEBVTT",
    "Kind: captions",
    "Language: en",
    "",
    "NOTE this comment should be skipped",
    "",
    "STYLE",
    "::cue { color: white; }",
    "",
    "00:05.000 --> 00:08.000 align:start position:0%",
    "<v Speaker>First line</v>",
    "",
    "00:08.000 --> 00:11.000",
    "First line",
    "",
    "00:25.000 --> 00:29.000",
    "Second <c.color>line</c>"
  ].join("\n")

  expect(parseSubtitles(vtt)).toEqual([
    { endSeconds: 11, startSeconds: 5, text: "First line" },
    { endSeconds: 29, startSeconds: 25, text: "Second line" }
  ])
})

test("compacts cues into timestamped windows and preserves ending when capped", () => {
  const cues = [
    { endSeconds: 4, startSeconds: 1, text: "Hello." },
    { endSeconds: 10, startSeconds: 6, text: "How are you?" },
    { endSeconds: 30, startSeconds: 25, text: "Next scene." },
    { endSeconds: 3705, startSeconds: 3700, text: "Final scene." }
  ]

  expect(compactTranscript(cues, { bucketSeconds: 20 })).toBe(
    ["[0:01] Hello. How are you?", "[0:25] Next scene.", "[1:01:40] Final scene."].join(
      "\n"
    )
  )

  // Very tight cap still keeps lines spread across the transcript rather than
  // keeping only the start.
  const many = Array.from({ length: 100 }, (_, i) => ({
    endSeconds: i * 30 + 10,
    startSeconds: i * 30,
    text: `Dialogue line number ${i} with some extra words.`
  }))
  const capped = compactTranscript(many, { bucketSeconds: 20, maxChars: 600 })

  expect(capped.length).toBeLessThanOrEqual(600)
  expect(capped).toContain("[0:00]")
  expect(capped).toContain("Dialogue line number 99")
})

test("subtitle prompts include transcript, rules, and requestId for web", () => {
  const apiPrompt = buildSubtitleChapterPrompt({
    durationSeconds: 7579,
    title: "Raat (1992)",
    transcript: "[0:00] Intro dialogue"
  })

  expect(apiPrompt).toContain("Raat (1992)")
  expect(apiPrompt).toContain("2:06:19")
  expect(apiPrompt).toContain("[0:00] Intro dialogue")

  const webPrompt = buildSubtitleWebPrompt({
    durationSeconds: 7579,
    requestId: "req-123",
    title: "Raat (1992)",
    transcript: "[0:00] Intro dialogue"
  })

  expect(webPrompt).toContain("Set requestId to req-123")
  expect(webPrompt).toContain("[0:00] Intro dialogue")
})

test("describeChapterResult labels subtitle-generated chapters", () => {
  expect(
    describeChapterResult({
      extensionVersion: "0.1.0",
      fromSubtitles: true,
      generatedAt: 1,
      method: "web",
      promptVersion: 2,
      usedFallback: false,
      videoDurationSeconds: 7579,
      videoTitle: "Raat (1992)"
    })
  ).toBe("Gemini web, from subtitles")
})
