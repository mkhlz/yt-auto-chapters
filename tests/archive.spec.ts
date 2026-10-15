import { expect, test } from "@playwright/test"

import {
  buildArchive,
  mergeResults,
  parseArchive,
  trimResults
} from "../src/archive"
import {
  MAX_STORED_RESULTS,
  type StoredGeminiChapterResults
} from "../src/chapters"

// Pure logic, no browser: how saved chapters leave the extension and come
// back after it has been removed and re-added.

const result = (videoId: string, titles: string[], capturedAt = 1000) => ({
  capturedAt,
  chapters: titles.map((title, index) => ({ start: `${index}:00`, title })),
  requestId: `req-${videoId}`,
  source: "Gemini web",
  summary: "A summary.",
  videoId,
  videoUrl: `https://www.youtube.com/watch?v=${videoId}`
})

test("an archive round-trips through JSON unchanged", () => {
  const results: StoredGeminiChapterResults = {
    aaaaaaaaaaa: result("aaaaaaaaaaa", ["Intro", "Main"]),
    bbbbbbbbbbb: result("bbbbbbbbbbb", ["Only"])
  }
  const archive = buildArchive(results, "0.1.0")

  expect(archive.count).toBe(2)

  const parsed = parseArchive(JSON.stringify(archive))

  expect(parsed.skipped).toBe(0)
  expect(parsed.results).toEqual(results)
})

test("accepts a plain list of rows, as rebuilt from Gemini chat history", () => {
  const parsed = parseArchive(
    JSON.stringify([
      {
        chapters: [
          { start: "0:00", title: "Intro" },
          { start: "3:35", title: "Next" }
        ],
        summary: "S",
        title: "Some video",
        videoId: "ccccccccccc"
      }
    ])
  )

  expect(Object.keys(parsed.results)).toEqual(["ccccccccccc"])
  expect(parsed.results.ccccccccccc.chapters).toHaveLength(2)
  expect(parsed.results.ccccccccccc.videoUrl).toBe(
    "https://www.youtube.com/watch?v=ccccccccccc"
  )
  expect(parsed.results.ccccccccccc.source).toBe("Imported from a backup")
})

test("skips unusable rows instead of failing the whole file", () => {
  const parsed = parseArchive(
    JSON.stringify([
      { chapters: [{ start: "0:00", title: "ok" }], videoId: "ddddddddddd" },
      { chapters: [], videoId: "eeeeeeeeeee" },
      { chapters: [{ start: "0:00", title: "x" }], videoId: "short" },
      "nonsense",
      { videoId: "fffffffffff" }
    ])
  )

  expect(Object.keys(parsed.results)).toEqual(["ddddddddddd"])
  expect(parsed.skipped).toBe(4)
})

test("rejects text that isn't JSON", () => {
  expect(() => parseArchive("not json at all")).toThrow("valid JSON")
})

test("import never replaces chapters you already have", () => {
  const existing: StoredGeminiChapterResults = {
    aaaaaaaaaaa: result("aaaaaaaaaaa", ["Mine, newer"], 5000),
    bbbbbbbbbbb: { ...result("bbbbbbbbbbb", []), chapters: [] }
  }
  const incoming: StoredGeminiChapterResults = {
    aaaaaaaaaaa: result("aaaaaaaaaaa", ["From the file"], 9999),
    bbbbbbbbbbb: result("bbbbbbbbbbb", ["Fills the empty one"]),
    ccccccccccc: result("ccccccccccc", ["Brand new"])
  }
  const { added, kept, merged } = mergeResults(existing, incoming)

  expect(kept).toBe(1)
  expect(added).toBe(2)
  expect(merged.aaaaaaaaaaa.chapters[0].title).toBe("Mine, newer")
  expect(merged.bbbbbbbbbbb.chapters[0].title).toBe("Fills the empty one")
  expect(merged.ccccccccccc.chapters[0].title).toBe("Brand new")
})

test("the cache stays bounded, dropping the oldest first", () => {
  const many: StoredGeminiChapterResults = {}

  for (let i = 0; i < MAX_STORED_RESULTS + 5; i += 1) {
    const id = `v${String(i).padStart(10, "0")}`

    many[id] = result(id, ["x"], i)
  }

  const trimmed = trimResults(many)

  expect(Object.keys(trimmed)).toHaveLength(MAX_STORED_RESULTS)
  expect(trimmed["v0000000000"]).toBeUndefined()
  expect(
    trimmed[`v${String(MAX_STORED_RESULTS + 4).padStart(10, "0")}`]
  ).toBeDefined()
})
