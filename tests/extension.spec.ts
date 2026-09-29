import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  test as base,
  chromium,
  expect,
  type BrowserContext,
  type Page,
  type Worker
} from "@playwright/test"

import {
  BUTTON_POSITION_KEY,
  IN_FLIGHT_REQUESTS_KEY,
  VIDEO_CHAPTERS_KEY,
  type InFlightRequests,
  type StoredGeminiChapterResults
} from "../src/chapters"

// Harness (fixture markup, extension loader, storage helpers) is adapted
// from the upstream Auto Chapters for YouTube test suite (MIT). The test
// bodies below cover the current architecture: reading generated chapters
// from storage and rendering them, rather than the old in-page Gemini flow.

type RuntimeErrors = {
  consoleErrors: string[]
  pageErrors: string[]
}

const projectRoot = path.resolve(__dirname, "..")
const extensionPath = path.join(projectRoot, "build", "chrome-mv3-prod")

const createYoutubeHtml = (options: {
  adOnlySecondaryRail?: boolean
  // Native chapters as plain description timestamp links (each on its own
  // line, as a real creator would write them).
  nativeTimestamps?: boolean
  // Native chapters as YouTube's own chapter panel markup, matching what a
  // real video with proper chapters actually renders.
  nativeMacroMarkers?: boolean
}) => {
  const description = options.nativeTimestamps
    ? `
      <div id="description">0:00 Intro<br>1:00 Getting started<br>2:00 Wrapping up</div>
    `
    : '<div id="description">No native timestamps on this mock video.</div>'

  const macroMarkers = options.nativeMacroMarkers
    ? `
      <ytd-macro-markers-list-renderer>
        <ytd-macro-markers-list-item-renderer>
          <div id="details"><h3>Cold open</h3><div id="time">0:00</div></div>
        </ytd-macro-markers-list-item-renderer>
        <ytd-macro-markers-list-item-renderer>
          <div id="details"><h3>The main event</h3><div id="time">1:15</div></div>
        </ytd-macro-markers-list-item-renderer>
      </ytd-macro-markers-list-renderer>
    `
    : ""

  const secondaryMarkup = options.adOnlySecondaryRail
    ? `
        <div id="secondary">
          <div id="related">
            <div id="player-ads">Sponsored</div>
          </div>
        </div>
      `
    : '<div id="secondary"></div>'

  return `
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>Mock YouTube Watch Page</title>
        <style>
          body {
            font-family: sans-serif;
            margin: 0;
            padding: 24px;
          }

          #above-the-fold,
          #meta-contents,
          #secondary,
          ytd-watch-metadata,
          #top-level-buttons-computed,
          #description {
            display: block;
            width: 860px;
          }

          #top-level-buttons-computed {
            display: flex;
            align-items: center;
            gap: 8px;
            min-height: 40px;
          }

          video {
            display: block;
            width: 640px;
            height: 360px;
            background: black;
          }

          .html5-video-player {
            position: relative;
            width: 640px;
            margin-bottom: 16px;
            background: black;
          }

          .ytp-chrome-bottom {
            position: absolute;
            inset: auto 0 0 0;
            padding: 0 12px 12px;
            box-sizing: border-box;
          }

          .ytp-progress-bar-container {
            position: relative;
            width: 616px;
            height: 12px;
            margin-bottom: 8px;
          }

          .ytp-progress-bar {
            position: absolute;
            inset: 3px 0;
          }

          .ytp-chapters-container,
          .ytp-chapter-hover-container {
            position: relative;
            height: 100%;
          }

          .ytp-progress-list {
            position: relative;
            height: 6px;
            overflow: hidden;
            border-radius: 3px;
            background: rgba(255, 255, 255, 0.22);
          }

          .ytp-chrome-controls,
          .ytp-left-controls,
          .ytp-right-controls {
            display: flex;
            align-items: center;
          }

          .ytp-left-controls {
            gap: 10px;
            color: white;
          }

          .ytp-chapter-container {
            box-sizing: border-box;
            height: 64px;
            padding-top: 8px;
          }

          .ytp-time-display {
            display: block;
            line-height: 40px;
            white-space: nowrap;
          }

          .ytp-time-wrapper {
            display: inline;
          }

          .ytp-button {
            border: 0;
            background: transparent;
            color: inherit;
            cursor: pointer;
          }

          .ytp-progress-bar {
            position: relative;
            width: 600px;
            height: 6px;
          }

          .ytp-chapters-container,
          .ytp-chapter-hover-container,
          .ytp-progress-list {
            height: 100%;
          }

          .ytp-tooltip {
            position: absolute;
            bottom: 56px;
            left: 300px;
          }

          .ytp-tooltip-bg {
            width: 160px;
            height: 90px;
            background: #222;
          }

          #secondary {
            min-height: 24px;
          }

          #player-ads {
            display: block;
            min-height: 180px;
            padding: 16px;
            border-radius: 16px;
            background: rgba(15, 23, 42, 0.08);
            color: #111827;
          }

          #description {
            margin-top: 16px;
            min-height: 24px;
          }
        </style>
      </head>
      <body>
        <div id="movie_player" class="html5-video-player">
          <video></video>
          <div class="ytp-chrome-bottom">
            <div class="ytp-progress-bar-container">
              <div class="ytp-progress-bar" aria-valuemax="300">
                <div class="ytp-chapters-container">
                  <div class="ytp-chapter-hover-container">
                    <div class="ytp-progress-bar-padding"></div>
                    <div class="ytp-progress-list ytp-progress-bar-start ytp-progress-bar-end">
                      <div class="ytp-play-progress ytp-swatch-background-color"></div>
                      <div class="ytp-progress-linear-live-buffer"></div>
                      <div class="ytp-load-progress"></div>
                      <div class="ytp-hover-progress ytp-hover-progress-light"></div>
                      <div class="ytp-ad-progress-list"></div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div class="ytp-chrome-controls">
              <div class="ytp-left-controls">
                <button class="ytp-play-button ytp-button" type="button">Play</button>
                <button class="ytp-mute-button ytp-button" type="button">Mute</button>
                <div class="ytp-time-display notranslate">
                  <div class="ytp-time-wrapper ytp-time-wrapper-delhi">
                    <span class="ytp-time-current">0:00</span>
                    <span>/</span>
                    <span class="ytp-time-duration">5:00</span>
                  </div>
                </div>
              </div>
              <div class="ytp-right-controls">
                <button class="ytp-settings-button ytp-button" type="button">Settings</button>
              </div>
            </div>
          </div>
          <div class="ytp-tooltip ytp-bottom">
            <div class="ytp-tooltip-bg"></div>
            <div class="ytp-tooltip-text-wrapper">
              <div class="ytp-tooltip-title"><span></span><div class="ytp-tooltip-keyboard-shortcut"></div></div>
              <div class="ytp-tooltip-bottom-text"><span class="ytp-tooltip-text"></span><div class="ytp-tooltip-keyboard-shortcut"></div></div>
              <div class="ytp-tooltip-progress-bar-pill"><div class="ytp-tooltip-progress-bar-pill-time-stamp">0:00</div><div class="ytp-tooltip-progress-bar-pill-title"></div></div>
            </div>
          </div>
        </div>
        <div id="above-the-fold">
          <ytd-watch-metadata>
            <h1><span>Mock video title</span></h1>
            <div id="top-level-buttons-computed">
              <button type="button">Like</button>
            </div>
          </ytd-watch-metadata>
        </div>
        <div id="meta-contents"></div>
        ${secondaryMarkup}
        ${description}
        ${macroMarkers}
        <script>
          if (!customElements.get('ytd-engagement-panel-section-list-renderer')) {
            customElements.define(
              'ytd-engagement-panel-section-list-renderer',
              class extends HTMLElement {
                connectedCallback() {
                  if (this.dataset.plasmoGenerated !== 'true') {
                    return
                  }

                  this.replaceChildren(
                    Object.assign(document.createElement('div'), {
                      className: 'style-scope ytd-engagement-panel-section-list-renderer',
                      id: 'header'
                    }),
                    Object.assign(document.createElement('div'), {
                      className: 'style-scope ytd-engagement-panel-section-list-renderer',
                      id: 'content'
                    }),
                    Object.assign(document.createElement('div'), {
                      className: 'style-scope ytd-engagement-panel-section-list-renderer',
                      id: 'footer'
                    })
                  )
                }
              }
            )
          }

          const video = document.querySelector('video')
          const currentTime = document.querySelector('.ytp-time-current')
          const progressBar = document.querySelector('.ytp-progress-bar')
          const tooltip = document.querySelector('.ytp-tooltip')
          const tooltipTimestamp = document.querySelector('.ytp-tooltip-progress-bar-pill-time-stamp')

          Object.defineProperty(video, 'duration', {
            configurable: true,
            get: () => 300
          })

          const updateTimeDisplay = () => {
            const minutes = Math.floor(video.currentTime / 60)
            const seconds = String(Math.floor(video.currentTime % 60)).padStart(2, '0')

            currentTime.textContent = minutes + ':' + seconds
          }

          video.addEventListener('timeupdate', updateTimeDisplay)
          video.addEventListener('seeking', updateTimeDisplay)
          // Real YouTube toggles play/pause on a click anywhere on the
          // player. Track how many times that's happened so a test can
          // confirm a click meant to close the sidebar didn't also reach it.
          document.querySelector('.html5-video-player').addEventListener('click', () => {
            video.dataset.playToggleCount = String(
              Number(video.dataset.playToggleCount || '0') + 1
            )
          })
          progressBar.addEventListener('mousemove', (event) => {
            const rect = progressBar.getBoundingClientRect()
            const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
            const hoveredSeconds = Math.floor(ratio * 300)
            const minutes = Math.floor(hoveredSeconds / 60)
            const seconds = String(hoveredSeconds % 60).padStart(2, '0')

            tooltip.style.display = 'block'
            tooltipTimestamp.textContent = minutes + ':' + seconds
          })
          progressBar.addEventListener('mouseleave', () => {
            // Real YouTube clears the pill text shortly after the mouse
            // stops moving, even while still hovering. That behavior is
            // what caused the upstream hover-name bug.
            tooltipTimestamp.textContent = ''
          })
          updateTimeDisplay()
        </script>
      </body>
    </html>
  `
}

const installMockRoutes = async (context: BrowserContext) => {
  await context.route("https://www.youtube.com/watch**", async (route) => {
    const url = new URL(route.request().url())
    const videoId = url.searchParams.get("v")

    await route.fulfill({
      body: createYoutubeHtml({
        adOnlySecondaryRail: videoId === "ad-rail-video",
        nativeMacroMarkers: videoId === "native-markers-video",
        nativeTimestamps: videoId === "native-video"
      }),
      contentType: "text/html"
    })
  })
}

const triggerUnrelatedYoutubeMutation = async (page: Page) => {
  await page.evaluate(() => {
    const target =
      document.querySelector("#secondary") ??
      document.querySelector(".ytp-left-controls") ??
      document.body

    if (!target) {
      return
    }

    const marker = document.createElement("div")

    marker.textContent = "mutation-pulse"
    target.append(marker)
    marker.remove()
  })
}

const getExtensionWorker = async (context: BrowserContext) => {
  let [serviceWorker] = context.serviceWorkers()

  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent("serviceworker")
  }

  return serviceWorker as Worker
}

const setLocalStorageValue = async <TValue>(
  context: BrowserContext,
  key: string,
  value: TValue
) => {
  const serviceWorker = await getExtensionWorker(context)

  await serviceWorker.evaluate(
    async ({ storageKey, storageValue }) => {
      await new Promise<void>((resolve) => {
        chrome.storage.local.set({ [storageKey]: storageValue }, () => {
          resolve()
        })
      })
    },
    { storageKey: key, storageValue: value }
  )
}

const attachRuntimeErrorCollection = (
  context: BrowserContext,
  runtimeErrors: RuntimeErrors
) => {
  const instrumentPage = (page: Page) => {
    page.on("console", (message) => {
      const locationUrl = message.location().url ?? ""

      if (
        message.type() === "error" &&
        (locationUrl.startsWith("chrome-extension://") ||
          message.text().includes("chrome-extension://"))
      ) {
        runtimeErrors.consoleErrors.push(message.text())
      }
    })

    page.on("pageerror", (error) => {
      if ((error.stack ?? error.message).includes("chrome-extension://")) {
        runtimeErrors.pageErrors.push(error.message)
      }
    })
  }

  context.pages().forEach(instrumentPage)
  context.on("page", instrumentPage)
}

const assertNoRuntimeErrors = (runtimeErrors: RuntimeErrors) => {
  expect(
    runtimeErrors.consoleErrors,
    `Unexpected console errors: ${runtimeErrors.consoleErrors.join("\n")}`
  ).toEqual([])

  expect(
    runtimeErrors.pageErrors,
    `Unexpected page errors: ${runtimeErrors.pageErrors.join("\n")}`
  ).toEqual([])
}

const test = base.extend<{
  context: BrowserContext
  runtimeErrors: RuntimeErrors
}>({
  context: async ({}, use) => {
    const userDataDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "yt-auto-chapters-")
    )
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: "chromium",
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`
      ],
      headless: true
    })

    let [serviceWorker] = context.serviceWorkers()

    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent("serviceworker")
    }

    await use(context)
    await context.close()
    await fs.rm(userDataDir, { force: true, recursive: true })
  },
  runtimeErrors: async ({ context }, use) => {
    const runtimeErrors: RuntimeErrors = {
      consoleErrors: [],
      pageErrors: []
    }

    attachRuntimeErrorCollection(context, runtimeErrors)

    await use(runtimeErrors)
  }
})

const sampleChapters: StoredGeminiChapterResults = {
  "fallback-video": {
    capturedAt: Date.now(),
    chapters: [
      { start: "0:00", title: "Opening" },
      { end: "2:10", start: "1:15", title: "Deep dive" }
    ],
    requestId: "fallback-request",
    source: "Gemini web (saved in your Gemini chats)",
    summary: "Mock overview for fallback chapters.",
    videoId: "fallback-video",
    videoUrl: "https://www.youtube.com/watch?v=fallback-video"
  }
}

test("shows the Generate Chapters button only when native chapters are absent", async ({
  context,
  runtimeErrors
}) => {
  await installMockRoutes(context)

  const fallbackPage = await context.newPage()

  await fallbackPage.goto("https://www.youtube.com/watch?v=fallback-video")

  await expect(
    fallbackPage.locator("#plasmo-summarize-youtube-button")
  ).toBeVisible()

  const nativePage = await context.newPage()

  await nativePage.goto("https://www.youtube.com/watch?v=native-video")

  await expect(
    nativePage.locator("#plasmo-summarize-youtube-button")
  ).toHaveCount(0)

  await setLocalStorageValue<StoredGeminiChapterResults>(
    context,
    VIDEO_CHAPTERS_KEY,
    {
      "native-video": {
        capturedAt: Date.now(),
        chapters: [{ start: "0:00", title: "Should stay hidden" }],
        requestId: "native-request",
        summary: "Native chapters should suppress fallback UI.",
        videoId: "native-video",
        videoUrl: "https://www.youtube.com/watch?v=native-video"
      }
    }
  )

  await expect(
    nativePage.locator("#plasmo-summarize-youtube-chapter-toggle")
  ).toHaveCount(0)

  assertNoRuntimeErrors(runtimeErrors)
})

test("reads the creator's own chapters into the sidebar on videos that already have them", async ({
  context,
  runtimeErrors
}) => {
  await installMockRoutes(context)

  const page = await context.newPage()

  await page.goto("https://www.youtube.com/watch?v=native-markers-video")

  // No AI button and no panel of ours: nothing to generate, and YouTube's
  // own panel is already there.
  await expect(page.locator("#plasmo-summarize-youtube-button")).toHaveCount(0)
  await expect(
    page.locator("#plasmo-summarize-youtube-chapters-host")
  ).toHaveCount(0)

  // But this fixture's own seek bar is a single undivided segment, like a
  // real video whose chapters exist only in YouTube's chapter panel. In that
  // case our segments are drawn from the creator's chapters, since YouTube
  // didn't draw any.
  await expect(
    page.locator(
      "#plasmo-summarize-youtube-chapter-timeline .plasmo-ai-chapter-segment"
    )
  ).toHaveCount(2, { timeout: 15_000 })

  // The sidebar is the one thing that's genuinely additive here.
  const overlayButton = page.locator("#yac-overlay-button")

  await expect(overlayButton).toBeVisible({ timeout: 15_000 })
  await overlayButton.click()

  const overlay = page.locator("#yac-overlay")

  await expect(overlay).toBeVisible()
  await expect(overlay.locator(".yac-overlay-item")).toHaveCount(2)
  await expect(overlay.locator(".yac-overlay-item").first()).toContainText(
    "Cold open"
  )
  await expect(overlay.locator(".yac-overlay-item").nth(1)).toContainText(
    "The main event"
  )

  // Nothing to regenerate for the creator's own chapters.
  await expect(
    overlay.locator(".yac-overlay-action", { hasText: "Regenerate" })
  ).toHaveCount(0)

  await overlay.locator(".yac-overlay-item").nth(1).click()

  await expect
    .poll(async () => {
      return page.locator("video").evaluate((element) => {
        return Math.round((element as HTMLVideoElement).currentTime)
      })
    })
    .toBe(75)

  assertNoRuntimeErrors(runtimeErrors)
})

test("marks a video busy while its request is in flight", async ({
  context,
  runtimeErrors
}) => {
  await installMockRoutes(context)

  const page = await context.newPage()

  await page.goto("https://www.youtube.com/watch?v=in-flight-video")
  await expect(page.locator("#plasmo-summarize-youtube-button")).toBeVisible()

  await setLocalStorageValue<InFlightRequests>(
    context,
    IN_FLIGHT_REQUESTS_KEY,
    {
      "in-flight-video": Date.now()
    }
  )

  await expect(page.locator("#plasmo-summarize-youtube-button")).toHaveText(
    "Generating chapters..."
  )
  await expect(page.locator("#plasmo-summarize-youtube-button")).toBeDisabled()

  assertNoRuntimeErrors(runtimeErrors)
})

test("renders stored chapters as a native-style toggle, timeline and sidebar overlay", async ({
  context,
  runtimeErrors
}) => {
  await installMockRoutes(context)

  const youtubePage = await context.newPage()

  await youtubePage.goto("https://www.youtube.com/watch?v=fallback-video")
  await setLocalStorageValue(context, VIDEO_CHAPTERS_KEY, sampleChapters)

  const summaryButton = youtubePage.locator("#plasmo-summarize-youtube-button")

  await expect(summaryButton).toHaveText("Show chapters", { timeout: 15_000 })
  await expect(summaryButton).toBeEnabled()

  const chapterToggle = youtubePage.locator(
    "#plasmo-summarize-youtube-chapter-toggle"
  )

  await expect(chapterToggle).toBeVisible()
  await expect(
    youtubePage.locator(
      "#plasmo-summarize-youtube-chapter-timeline .plasmo-ai-chapter-segment"
    )
  ).toHaveCount(2)
  await expect(
    youtubePage.locator(
      ".ytp-chapters-container > .ytp-chapter-hover-container:not(#plasmo-summarize-youtube-chapter-timeline)"
    )
  ).toBeHidden()

  // Bottom-of-player panel, opened from the toggle.
  await chapterToggle.click()

  await expect(
    youtubePage.locator("#plasmo-summarize-youtube-engagement-panel")
  ).toBeVisible()
  await expect(
    youtubePage.locator(".plasmo-ai-native-chapter-item")
  ).toHaveCount(2)
  await expect(
    youtubePage.locator(".plasmo-ai-native-panel-summary")
  ).toContainText("Mock overview for fallback chapters.")

  await youtubePage.locator(".plasmo-ai-native-chapter-item").nth(1).click()

  await expect
    .poll(async () => {
      return youtubePage.locator("video").evaluate((element) => {
        return Math.round((element as HTMLVideoElement).currentTime)
      })
    })
    .toBe(75)

  // In-player sidebar overlay, opened from its own button and from Shift+C.
  const overlayButton = youtubePage.locator("#yac-overlay-button")

  await expect(overlayButton).toBeVisible()
  await overlayButton.click()

  const overlay = youtubePage.locator("#yac-overlay")

  await expect(overlay).toBeVisible()
  await expect(overlay.locator(".yac-overlay-item")).toHaveCount(2)
  await expect(overlay.locator(".yac-overlay-title")).toContainText("2")

  // An unrelated DOM change elsewhere on the page (YouTube re-renders often)
  // must not tear down and rebuild the overlay we already built.
  await overlay.evaluate((element) => {
    ;(element as HTMLElement & { __identity?: string }).__identity = "overlay"
  })
  await triggerUnrelatedYoutubeMutation(youtubePage)
  await expect
    .poll(() =>
      youtubePage.evaluate(
        () =>
          (
            document.getElementById("yac-overlay") as
              | (HTMLElement & { __identity?: string })
              | null
          )?.__identity
      )
    )
    .toBe("overlay")

  await overlay.locator(".yac-overlay-item").first().click()

  await expect
    .poll(async () => {
      return youtubePage.locator("video").evaluate((element) => {
        return Math.round((element as HTMLVideoElement).currentTime)
      })
    })
    .toBe(0)

  await overlay.locator(".yac-overlay-action", { hasText: "Close" }).click()
  await expect(overlay).toBeHidden()

  await youtubePage.keyboard.press("Shift+C")
  await expect(overlay).toBeVisible()

  // Clicking outside the sidebar closes it; clicking inside it must not.
  await overlay.locator(".yac-overlay-summary").click()
  await expect(overlay).toBeVisible()

  // Click on the video itself: inside the player, outside the sidebar. This
  // is the exact case that used to also toggle play/pause underneath, since
  // the same click reached YouTube's own player click handler.
  const video = youtubePage.locator("video")
  const readToggleCount = () =>
    video.evaluate(
      (element) => (element as HTMLElement).dataset.playToggleCount ?? "0"
    )
  const toggleCountBefore = await readToggleCount()

  await video.click({ position: { x: 5, y: 5 } })
  await expect(overlay).toBeHidden()
  expect(await readToggleCount()).toBe(toggleCountBefore)

  assertNoRuntimeErrors(runtimeErrors)
})

test("the Chapters button can be dragged out of the way and stays there", async ({
  context,
  runtimeErrors
}) => {
  await installMockRoutes(context)

  const page = await context.newPage()

  await page.goto("https://www.youtube.com/watch?v=fallback-video")
  await setLocalStorageValue(context, VIDEO_CHAPTERS_KEY, sampleChapters)

  const button = page.locator("#yac-overlay-button")

  await expect(button).toBeVisible({ timeout: 15_000 })

  // Below YouTube's own overlay layer (59), so whatever YouTube shows in the
  // same spot isn't covered by it or robbed of its clicks.
  expect(
    await button.evaluate((element) => getComputedStyle(element).zIndex)
  ).toBe("58")

  const before = await button.boundingBox()

  if (!before) {
    throw new Error("button has no box")
  }

  await page.mouse.move(
    before.x + before.width / 2,
    before.y + before.height / 2
  )
  await page.mouse.down()
  await page.mouse.move(before.x + 200, before.y + 80, { steps: 8 })
  await page.mouse.up()

  const after = await button.boundingBox()

  expect(after?.x ?? 0).toBeGreaterThan(before.x + 100)
  expect(after?.y ?? 0).toBeGreaterThan(before.y + 40)

  // A drag is not a click: the sidebar stays closed.
  await expect(page.locator("#yac-overlay")).toBeHidden()

  const worker = await getExtensionWorker(context)
  const stored = await worker.evaluate(async (key) => {
    const result = await chrome.storage.local.get(key)

    return result[key]
  }, BUTTON_POSITION_KEY)

  expect(stored).toEqual({
    x: expect.any(Number),
    y: expect.any(Number)
  })

  // A plain click still opens it.
  await button.click()
  await expect(page.locator("#yac-overlay")).toBeVisible()

  assertNoRuntimeErrors(runtimeErrors)
})

test("keeps the hovered chapter name visible after YouTube clears its own tooltip text", async ({
  context,
  runtimeErrors
}) => {
  await installMockRoutes(context)

  const youtubePage = await context.newPage()

  await youtubePage.goto("https://www.youtube.com/watch?v=fallback-video")
  await setLocalStorageValue(context, VIDEO_CHAPTERS_KEY, sampleChapters)
  await expect(
    youtubePage.locator("#plasmo-summarize-youtube-chapter-timeline")
  ).toBeVisible({ timeout: 15_000 })

  const progressBar = youtubePage.locator(".ytp-progress-bar")
  const box = await progressBar.boundingBox()

  if (!box) {
    throw new Error("progress bar not found")
  }

  // Hover into the second chapter (starts at 1:15 of 5:00).
  await youtubePage.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2)
  await youtubePage.mouse.move(
    box.x + box.width * 0.5 + 1,
    box.y + box.height / 2
  )

  const hoverLabel = youtubePage.locator("#yac-hover-label")

  await expect(hoverLabel).toBeVisible()
  await expect(hoverLabel).toHaveText("Deep dive")

  // This is what real YouTube does a moment after the mouse stops moving,
  // and is what made the upstream extension's chapter name disappear.
  await youtubePage
    .locator(".ytp-tooltip-progress-bar-pill-time-stamp")
    .evaluate((element) => {
      element.textContent = ""
    })

  await youtubePage.waitForTimeout(200)
  await expect(hoverLabel).toBeVisible()
  await expect(hoverLabel).toHaveText("Deep dive")

  // The actual bug, once the tooltip-text fix above stopped masking it:
  // mountGeneratedChapterPanel re-runs on any unrelated DOM change nearby
  // (which real YouTube produces constantly while scrubbing, from its own
  // tooltip), and used to unconditionally tear down and rebuild the hover
  // listeners on every run, clearing the hover as a side effect. That was
  // invisible while the mouse kept moving (a fresh mousemove re-showed the
  // label before anyone would notice) and only showed up once it stopped.
  // Fire a burst of unrelated mutations with the mouse held still and make
  // sure the label is untouched.
  for (let i = 0; i < 5; i += 1) {
    await triggerUnrelatedYoutubeMutation(youtubePage)
  }

  await youtubePage.waitForTimeout(300)
  await expect(hoverLabel).toBeVisible()
  await expect(hoverLabel).toHaveText("Deep dive")

  await progressBar.dispatchEvent("mouseleave")
  await expect(hoverLabel).toBeHidden()

  assertNoRuntimeErrors(runtimeErrors)
})

test("falls back to metadata when only an ad-only secondary rail is available", async ({
  context,
  runtimeErrors
}) => {
  await installMockRoutes(context)

  const youtubePage = await context.newPage()

  await youtubePage.goto("https://www.youtube.com/watch?v=ad-rail-video")

  await setLocalStorageValue<StoredGeminiChapterResults>(
    context,
    VIDEO_CHAPTERS_KEY,
    {
      "ad-rail-video": {
        capturedAt: Date.now(),
        chapters: [
          { start: "0:00", title: "Opening" },
          { end: "2:10", start: "1:15", title: "Deep dive" }
        ],
        requestId: "ad-rail-request",
        summary: "Mock overview for the ad rail fallback case.",
        videoId: "ad-rail-video",
        videoUrl: "https://www.youtube.com/watch?v=ad-rail-video"
      }
    }
  )

  await expect(
    youtubePage.locator("#plasmo-summarize-youtube-chapter-toggle")
  ).toBeVisible({ timeout: 15_000 })

  await youtubePage.locator("#plasmo-summarize-youtube-chapter-toggle").click()

  await expect(
    youtubePage.locator("#plasmo-summarize-youtube-chapters-host")
  ).toBeVisible()
  await expect(
    youtubePage.locator("#plasmo-summarize-youtube-engagement-panel")
  ).toBeVisible()
  await expect(
    youtubePage.locator("#secondary > #plasmo-summarize-youtube-chapters-host")
  ).toHaveCount(0)
  await expect(
    youtubePage.locator("#related > #plasmo-summarize-youtube-chapters-host")
  ).toHaveCount(0)

  assertNoRuntimeErrors(runtimeErrors)
})

test("restores the native timeline during SPA navigation after generated chapters were shown", async ({
  context,
  runtimeErrors
}) => {
  await installMockRoutes(context)

  const youtubePage = await context.newPage()

  await youtubePage.goto("https://www.youtube.com/watch?v=fallback-video")
  await setLocalStorageValue(context, VIDEO_CHAPTERS_KEY, sampleChapters)

  await expect(
    youtubePage.locator(
      ".ytp-chapters-container #plasmo-summarize-youtube-chapter-timeline"
    )
  ).toBeVisible({ timeout: 15_000 })
  await expect(
    youtubePage.locator(
      ".ytp-chapters-container > .ytp-chapter-hover-container:not(#plasmo-summarize-youtube-chapter-timeline)"
    )
  ).toBeHidden()

  await youtubePage.evaluate(() => {
    history.pushState({}, "", "/watch?v=next-video")

    const hiddenNativeSegment = document.querySelector<HTMLElement>(
      '.ytp-chapter-hover-container[data-plasmo-generated-base-hidden="true"]'
    )

    if (!hiddenNativeSegment || !hiddenNativeSegment.parentElement) {
      return
    }

    const wrapper = document.createElement("div")

    wrapper.className = "ytp-progress-reuse-wrapper"
    hiddenNativeSegment.parentElement.append(wrapper)
    wrapper.append(hiddenNativeSegment)
  })

  await expect(
    youtubePage.locator("#plasmo-summarize-youtube-chapter-timeline")
  ).toHaveCount(0)
  await expect(youtubePage.locator("#yac-overlay")).toHaveCount(0)
  await expect
    .poll(async () => {
      return youtubePage.evaluate(() => {
        const nativeSegment = document.querySelector<HTMLElement>(
          ".ytp-progress-reuse-wrapper .ytp-chapter-hover-container"
        )

        if (!nativeSegment) {
          return null
        }

        return {
          computedDisplay: getComputedStyle(nativeSegment).display,
          hiddenAttr: nativeSegment.getAttribute(
            "data-plasmo-generated-base-hidden"
          ),
          inlineDisplay: nativeSegment.style.display
        }
      })
    })
    .toEqual({
      computedDisplay: "block",
      hiddenAttr: null,
      inlineDisplay: ""
    })

  assertNoRuntimeErrors(runtimeErrors)
})
