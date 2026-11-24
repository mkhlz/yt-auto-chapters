import { expect, test } from "@playwright/test"

import { SETTINGS_KEY, VIDEO_CHAPTERS_KEY } from "../src/chapters"

// Runs the real background worker against a stubbed browser and a fake
// Gemini API, and checks what it actually sends and stores for long videos.
// No browser needed.

type FetchCall = { body: any; url: string }

const storage: Record<string, unknown> = {}
const fetchCalls: FetchCall[] = []
const downloads: any[] = []
let listener: (
  message: any,
  sender: unknown,
  sendResponse: (response: any) => void
) => boolean | void
// Set per test: decides what the fake API answers for one request.
let answer: (call: FetchCall, index: number) => { body: any; status?: number }

const installStubs = () => {
  ;(globalThis as any).chrome = {
    downloads: {
      download: async (options: any) => {
        downloads.push(options)

        return downloads.length
      },
      erase: async () => undefined,
      onChanged: { addListener: () => undefined }
    },
    runtime: {
      getManifest: () => ({ version: "0.1.0" }),
      getPlatformInfo: async () => ({}),
      onMessage: { addListener: (fn: typeof listener) => (listener = fn) },
      openOptionsPage: async () => undefined
    },
    storage: {
      local: {
        get: async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys]

          return Object.fromEntries(
            list
              .filter((key) => key in storage)
              .map((key) => [key, storage[key]])
          )
        },
        remove: async (key: string) => {
          delete storage[key]
        },
        set: async (values: Record<string, unknown>) => {
          Object.assign(storage, values)
        }
      }
    },
    tabs: { onRemoved: { addListener: () => undefined } },
    windows: { create: async () => ({}) }
  }
  ;(globalThis as any).fetch = async (url: string, init: any) => {
    const call = { body: JSON.parse(init.body), url }

    fetchCalls.push(call)

    const reply = answer(call, fetchCalls.length - 1)

    return {
      json: async () => reply.body,
      ok: (reply.status ?? 200) < 400,
      status: reply.status ?? 200
    }
  }
}

const generate = (payload: Record<string, unknown>) =>
  new Promise<any>((resolve) => {
    listener({ payload, type: "GENERATE_CHAPTERS" }, {}, resolve)
  })

const reply = (
  chapters: { start: string; title: string }[],
  summary: string
) => ({
  body: {
    candidates: [
      { content: { parts: [{ text: JSON.stringify({ chapters, summary }) }] } }
    ]
  }
})

const textReply = (text: string) => ({
  body: { candidates: [{ content: { parts: [{ text }] } }] }
})

const base = (videoId: string, durationSeconds: number) => ({
  durationSeconds,
  force: false,
  title: "A very long podcast",
  videoId,
  videoUrl: `https://www.youtube.com/watch?v=${videoId}`
})

test.beforeAll(() => {
  installStubs()
  require("../src/background")
})

test.beforeEach(() => {
  for (const key of Object.keys(storage)) {
    delete storage[key]
  }

  fetchCalls.length = 0
  downloads.length = 0
  storage[SETTINGS_KEY] = {
    apiKey: "test-key",
    // These tests exercise the API path directly; the option that keeps the
    // key for long videos has its own tests below.
    apiOnlyForLong: false,
    fallback: false,
    model: "gemini-2.5-flash",
    primary: "api"
  }
})

const sectionAnswer = (call: FetchCall) => {
  const part = call.body.contents[0].parts[0]
  const start = parseInt(part.videoMetadata?.startOffset ?? "0", 10)

  if (!part.videoMetadata) {
    return textReply("A summary of the whole video.")
  }

  return reply(
    [
      { start: "0:00", title: `Section starting ${start}` },
      { start: "10:00", title: `Middle of ${start}` }
    ],
    `Summary from ${start}.`
  )
}

test("a long video is sent in time-range sections, API first even when web is the main method", async () => {
  // The free method as the main one: a long video must still go to the API.
  ;(storage[SETTINGS_KEY] as any).primary = "web"
  answer = sectionAnswer

  const response = await generate(base("LONGVIDEO01", 4 * 3600))

  expect(response.ok).toBe(true)

  const ranges = fetchCalls
    .map((call) => call.body.contents[0].parts[0].videoMetadata)
    .filter(Boolean)

  expect(ranges).toEqual([
    { endOffset: "5400s", startOffset: "0s" },
    { endOffset: "10800s", startOffset: "5400s" },
    { endOffset: "14400s", startOffset: "10800s" }
  ])

  // Every section request points at the same video and says which section it is.
  for (const call of fetchCalls.slice(0, 3)) {
    expect(call.body.contents[0].parts[0].fileData.fileUri).toBe(
      "https://www.youtube.com/watch?v=LONGVIDEO01"
    )
    expect(call.body.contents[0].parts[1].text).toContain("of 3")
  }

  // Plus one text-only request to combine the section summaries.
  expect(fetchCalls).toHaveLength(4)
  expect(fetchCalls[3].body.contents[0].parts[0].fileData).toBeUndefined()

  const stored = (storage[VIDEO_CHAPTERS_KEY] as any).LONGVIDEO01

  expect(stored.chapters.map((c: any) => [c.start, c.title])).toEqual([
    ["0:00", "Section starting 0"],
    ["10:00", "Middle of 0"],
    ["1:30:00", "Section starting 5400"],
    ["1:40:00", "Middle of 5400"],
    ["3:00:00", "Section starting 10800"],
    ["3:10:00", "Middle of 10800"]
  ])
  expect(stored.summary).toBe("A summary of the whole video.")
  expect(stored.metadata.method).toBe("api")
  expect(stored.metadata.chunks).toBe(3)
  expect(stored.metadata.usedFallback).toBe(false)
})

test("a section that fails once is retried, and the rest carry on", async () => {
  let failedOnce = false

  answer = (call) => {
    const start = call.body.contents[0].parts[0].videoMetadata?.startOffset

    if (start === "5400s" && !failedOnce) {
      failedOnce = true

      return { body: { error: { message: "backend hiccup" } }, status: 500 }
    }

    return sectionAnswer(call)
  }

  const response = await generate(base("LONGVIDEO02", 4 * 3600))

  expect(response.ok).toBe(true)
  // 3 sections + 1 retry + 1 summary
  expect(fetchCalls).toHaveLength(5)
})

test("an exhausted quota stops at once: no retry, and nothing is saved", async () => {
  answer = () => ({ body: { error: { message: "quota" } }, status: 429 })

  const response = await generate(base("LONGVIDEO03", 4 * 3600))

  expect(response.ok).toBe(false)
  expect(response.error).toContain("part 1 of 3 failed")
  expect(fetchCalls).toHaveLength(1)
  expect((storage[VIDEO_CHAPTERS_KEY] as any)?.LONGVIDEO03).toBeUndefined()
})

test("a video under the limit is still one plain request, with no time range", async () => {
  answer = () => reply([{ start: "0:00", title: "Whole thing" }], "Short.")

  const response = await generate(base("SHORTVIDEO1", 3600))

  expect(response.ok).toBe(true)
  expect(fetchCalls).toHaveLength(1)
  expect(fetchCalls[0].body.contents[0].parts[0].videoMetadata).toBeUndefined()
  expect(
    (storage[VIDEO_CHAPTERS_KEY] as any).SHORTVIDEO1.metadata.chunks
  ).toBeUndefined()
})

test("an answer with no chapters is a failure and saves nothing", async () => {
  answer = () => reply([], "Couldn't follow it.")

  const response = await generate(base("EMPTYVIDEO1", 1800))

  expect(response.ok).toBe(false)
  expect(response.error).toContain("no chapters")
  expect((storage[VIDEO_CHAPTERS_KEY] as any)?.EMPTYVIDEO1).toBeUndefined()
})

test("an empty answer on Regenerate cannot overwrite chapters you already have", async () => {
  answer = () => reply([{ start: "0:00", title: "Good" }], "Good.")
  await generate(base("KEEPVIDEO01", 1800))

  answer = () => reply([], "Nothing.")

  const response = await generate({ ...base("KEEPVIDEO01", 1800), force: true })

  expect(response.ok).toBe(false)
  expect(
    (storage[VIDEO_CHAPTERS_KEY] as any).KEEPVIDEO01.chapters[0].title
  ).toBe("Good")
})

test("a video that's already saved is not sent to Gemini again", async () => {
  answer = () => reply([{ start: "0:00", title: "Once" }], "Once.")

  await generate(base("CACHEDVIDE1", 1800))

  const callsAfterFirst = fetchCalls.length
  const second = await generate(base("CACHEDVIDE1", 1800))

  expect(second.ok).toBe(true)
  expect(fetchCalls).toHaveLength(callsAfterFirst)
})

test("a finished generation writes the backup file, overwriting the previous one", async () => {
  answer = () => reply([{ start: "0:00", title: "Backed up" }], "S.")

  await generate(base("BACKUPVIDE1", 1800))

  expect(downloads).toHaveLength(1)
  expect(downloads[0].filename).toBe("YT Auto Chapters/archive.json")
  expect(downloads[0].conflictAction).toBe("overwrite")
  expect(downloads[0].saveAs).toBe(false)

  const body = Buffer.from(
    downloads[0].url.replace("data:application/json;base64,", ""),
    "base64"
  ).toString("utf8")

  expect(JSON.parse(body).results.BACKUPVIDE1.chapters[0].title).toBe(
    "Backed up"
  )
})

test("with the key kept for long videos, a long video is still sectioned through the API", async () => {
  ;(storage[SETTINGS_KEY] as any).apiOnlyForLong = true
  ;(storage[SETTINGS_KEY] as any).primary = "web"
  answer = sectionAnswer

  const response = await generate(base("ONLYLONG001", 4 * 3600))

  expect(response.ok).toBe(true)
  expect(fetchCalls.length).toBeGreaterThan(0)
  expect((storage[VIDEO_CHAPTERS_KEY] as any).ONLYLONG001.metadata.chunks).toBe(
    3
  )
})

test("with the key kept for long videos, a short video never calls the API", async () => {
  ;(storage[SETTINGS_KEY] as any).apiOnlyForLong = true
  ;(storage[SETTINGS_KEY] as any).primary = "api"
  answer = () => {
    throw new Error("the API must not be called for a short video")
  }

  // Routed to the free website, which this stub never answers; what matters
  // is that no request reached the API while it waited.
  const pending = generate(base("ONLYLONG002", 1800))

  await new Promise((resolve) => setTimeout(resolve, 300))

  expect(fetchCalls).toHaveLength(0)
  void pending
})

test("a subtitle transcript goes as one text-only request without fileData and records fromSubtitles", async () => {
  ;(storage[SETTINGS_KEY] as any).apiOnlyForLong = false
  ;(storage[SETTINGS_KEY] as any).primary = "api"
  answer = () =>
    reply(
      [
        { start: "0:00", title: "Moving into the house" },
        { start: "12:30", title: "The stray cat" }
      ],
      "A family moves into a haunted house."
    )

  const response = await generate({
    ...base("SUBTITLE001", 4 * 3600),
    subtitleTranscript: "[0:00] Welcome to the new house.\n[12:30] Look, a cat!"
  })

  expect(response).toEqual({ chapterCount: 2, ok: true })
  expect(fetchCalls).toHaveLength(1)

  const parts = fetchCalls[0].body.contents[0].parts

  expect(parts).toHaveLength(1)
  expect(parts[0].fileData).toBeUndefined()
  expect(parts[0].text).toContain("Welcome to the new house.")

  const saved = (storage[VIDEO_CHAPTERS_KEY] as any).SUBTITLE001

  expect(saved.metadata.fromSubtitles).toBe(true)
  expect(saved.source).toContain("from subtitles")
})
