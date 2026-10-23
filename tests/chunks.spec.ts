import { expect, test } from "@playwright/test"

import {
  buildChunkPrompt,
  chooseMethods,
  CHUNK_SECONDS,
  DEFAULT_SETTINGS,
  mergeChunkChapters,
  planChunks,
  SAFE_MAX_VIDEO_SECONDS,
  type Settings
} from "../src/chapters"

// Videos too long for one request are processed as sections of the video and
// joined afterwards. Pure logic, no browser.

const hours = (h: number) => Math.round(h * 3600)

test("a video that fits in one request stays one request", () => {
  expect(planChunks(hours(1))).toEqual([{ endSeconds: 3600, startSeconds: 0 }])
  expect(planChunks(SAFE_MAX_VIDEO_SECONDS)).toHaveLength(1)
})

test("a long video is cut into sections that cover it exactly, with no gaps or overlap", () => {
  for (const h of [3.01, 3.5, 4, 5.25, 7.9]) {
    const total = hours(h)
    const chunks = planChunks(total)

    expect(chunks[0].startSeconds).toBe(0)
    expect(chunks[chunks.length - 1].endSeconds).toBe(total)

    chunks.forEach((chunk, i) => {
      expect(chunk.endSeconds).toBeGreaterThan(chunk.startSeconds)

      if (i > 0) {
        expect(chunk.startSeconds).toBe(chunks[i - 1].endSeconds)
      }
    })
  }
})

test("no section is much longer than planned, and none is a tiny scrap", () => {
  for (const h of [3.01, 3.2, 4.05, 6.1]) {
    const chunks = planChunks(hours(h))

    for (const chunk of chunks) {
      const length = chunk.endSeconds - chunk.startSeconds

      expect(length).toBeLessThanOrEqual(CHUNK_SECONDS + 10 * 60)
      expect(length).toBeGreaterThanOrEqual(10 * 60)
    }
  }
})

test("the prompt tells the model it sees one section and to time from its start", () => {
  const prompt = buildChunkPrompt({
    chunk: { endSeconds: 10800, startSeconds: 5400 },
    part: 2,
    parts: 3,
    title: "A long podcast"
  })

  expect(prompt).toContain("section 2 of 3")
  expect(prompt).toContain("1:30:00 to 3:00:00")
  expect(prompt).toContain("from the start of THIS section")
  expect(prompt).toContain("Video length: 1:30:00")
  expect(prompt).toContain("A long podcast")
})

test("sections join into one timeline, shifting each by where it starts", () => {
  const merged = mergeChunkChapters([
    {
      chapters: [
        { start: "0:00", title: "Intro" },
        { start: "45:00", title: "Topic A" }
      ],
      chunk: { endSeconds: 5400, startSeconds: 0 }
    },
    {
      chapters: [
        { start: "0:00", title: "Topic B" },
        { start: "10:30", title: "Topic C" }
      ],
      chunk: { endSeconds: 10800, startSeconds: 5400 }
    }
  ])

  expect(merged).toEqual([
    { start: "0:00", title: "Intro" },
    { start: "45:00", title: "Topic A" },
    { start: "1:30:00", title: "Topic B" },
    { start: "1:40:30", title: "Topic C" }
  ])
})

test("a chapter continuing across a cut is not repeated", () => {
  const merged = mergeChunkChapters([
    {
      chapters: [
        { start: "0:00", title: "Intro" },
        { start: "80:00", title: "The Economy" }
      ],
      chunk: { endSeconds: 5400, startSeconds: 0 }
    },
    {
      chapters: [
        { start: "0:00", title: "The economy!" },
        { start: "20:00", title: "Politics" }
      ],
      chunk: { endSeconds: 10800, startSeconds: 5400 }
    }
  ])

  expect(merged.map((c) => c.title)).toEqual([
    "Intro",
    "The Economy",
    "Politics"
  ])
})

test("whole-video timestamps are used as they are instead of being shifted twice", () => {
  const merged = mergeChunkChapters([
    {
      chapters: [{ start: "0:00", title: "Intro" }],
      chunk: { endSeconds: 5400, startSeconds: 0 }
    },
    {
      // 1:45:00 is past this section's own 1:30:00 length but inside its
      // real span, so it's already on the whole video's timeline.
      chapters: [
        { start: "1:35:00", title: "Late" },
        { start: "2:10:00", title: "Later" }
      ],
      chunk: { endSeconds: 10800, startSeconds: 5400 }
    }
  ])

  expect(merged.map((c) => c.start)).toEqual(["0:00", "1:35:00", "2:10:00"])
})

test("chapters are kept inside their section and out of order input is sorted", () => {
  const merged = mergeChunkChapters([
    {
      chapters: [
        { start: "50:00", title: "Second" },
        { start: "0:00", title: "First" },
        { start: "not a time", title: "Junk" },
        { start: "10:00", title: "" }
      ],
      chunk: { endSeconds: 5400, startSeconds: 0 }
    }
  ])

  expect(merged.map((c) => c.title)).toEqual(["First", "Second"])
})

// Which methods run for a video, so a paid key can't be spent on a video that
// the free method handles fine.
const withSettings = (overrides: Partial<Settings>): Settings => ({
  ...DEFAULT_SETTINGS,
  apiKey: "paid-key",
  ...overrides
})
const SHORT = hours(1)
const LONG = hours(4)

test("keeping the key for long videos is on by default", () => {
  expect(DEFAULT_SETTINGS.apiOnlyForLong).toBe(true)
})

test("with the key kept for long videos, a short video never reaches it", () => {
  // Whatever the main method says, and whether or not fallback is on.
  for (const primary of ["web", "api"] as const) {
    for (const fallback of [true, false]) {
      expect(chooseMethods(withSettings({ fallback, primary }), SHORT)).toEqual(
        ["web"]
      )
    }
  }

  // An unknown length is treated as short, not as a reason to spend the key.
  expect(chooseMethods(withSettings({}), null)).toEqual(["web"])
  expect(chooseMethods(withSettings({}), SAFE_MAX_VIDEO_SECONDS)).toEqual([
    "web"
  ])
})

test("with the key kept for long videos, a long video uses it, with the free website as backup", () => {
  expect(chooseMethods(withSettings({ fallback: true }), LONG)).toEqual([
    "api",
    "web"
  ])
  expect(chooseMethods(withSettings({ fallback: false }), LONG)).toEqual([
    "api"
  ])
})

test("with no key, a long video goes to the free website", () => {
  expect(chooseMethods(withSettings({ apiKey: "" }), LONG)).toEqual(["web"])
})

test("with the option off, the old behavior: main method, fallback, and the key first for long videos", () => {
  const off = { apiOnlyForLong: false }

  expect(
    chooseMethods(withSettings({ ...off, primary: "web" }), SHORT)
  ).toEqual(["web", "api"])
  expect(
    chooseMethods(withSettings({ ...off, primary: "api" }), SHORT)
  ).toEqual(["api", "web"])
  expect(
    chooseMethods(
      withSettings({ ...off, fallback: false, primary: "web" }),
      SHORT
    )
  ).toEqual(["web"])
  expect(chooseMethods(withSettings({ ...off, primary: "web" }), LONG)).toEqual(
    ["api", "web"]
  )
})
