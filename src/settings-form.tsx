import { useEffect, useState } from "react"

import { buildArchive, mergeResults, parseArchive } from "~archive"
import {
  ARCHIVE_FILE,
  DEFAULT_MODEL,
  SETTINGS_KEY,
  VIDEO_CHAPTERS_KEY,
  withSettingDefaults,
  type BackupNowResponse,
  type ListModelsResponse,
  type Settings,
  type StoredGeminiChapterResults
} from "~chapters"

import "./style.css"

const label =
  "plasmo-block plasmo-text-xs plasmo-font-semibold plasmo-uppercase plasmo-tracking-wide plasmo-text-[#606060]"
const input =
  "plasmo-mt-1 plasmo-w-full plasmo-rounded-lg plasmo-border plasmo-border-[#d0d0d0] plasmo-bg-white plasmo-px-3 plasmo-py-2 plasmo-text-sm plasmo-text-[#0f0f0f]"
const button =
  "plasmo-rounded-full plasmo-px-4 plasmo-py-2 plasmo-text-sm plasmo-font-medium disabled:plasmo-opacity-50"

// Shown before the key has ever been checked, so there's a real dropdown to
// pick from immediately. "Test key and list models" replaces this with
// whatever the key can actually use, which is the authoritative list — model
// names move on faster than this list will be kept in sync, so treat this
// one as a reasonable starting point rather than the current truth.
const CURATED_MODELS: { displayName: string; name: string }[] = [
  {
    displayName: "Gemini 3.8 Flash — newest, most capable Flash",
    name: "gemini-3.8-flash"
  },
  {
    displayName: "Gemini 2.5 Pro — most capable overall, slower and pricier",
    name: "gemini-2.5-pro"
  },
  {
    displayName: "Gemini 2.5 Flash — default here, fast and cheap",
    name: "gemini-2.5-flash"
  },
  {
    displayName: "Gemini 2.5 Flash-Lite — fastest, cheapest",
    name: "gemini-2.5-flash-lite"
  }
]

const CUSTOM_MODEL_VALUE = "__custom__"

// Importing needs a file picker, and the toolbar popup closes the moment the
// picker takes focus, taking the file chosen with it. So the popup only
// offers export, and points to the full settings page for import.
export const SettingsForm = ({
  standalone = false
}: {
  standalone?: boolean
}) => {
  const [settings, setSettings] = useState<Settings>(withSettingDefaults({}))
  const [models, setModels] = useState<{ displayName: string; name: string }[]>(
    []
  )
  // Whether the model field shows the free-text box instead of the dropdown.
  // Not derived from settings.model on every render: picking "Custom" from
  // the dropdown must stick even if that value happens to equal one of the
  // listed models (a controlled <select> would otherwise snap back).
  const [customModel, setCustomModel] = useState(false)
  const [status, setStatus] = useState("")
  const [cachedCount, setCachedCount] = useState(0)

  useEffect(() => {
    void chrome.storage.local
      .get([SETTINGS_KEY, VIDEO_CHAPTERS_KEY])
      .then((stored) => {
        const loaded = withSettingDefaults(stored[SETTINGS_KEY])

        setSettings(loaded)
        setCachedCount(Object.keys(stored[VIDEO_CHAPTERS_KEY] ?? {}).length)
        setCustomModel(
          !CURATED_MODELS.some((model) => model.name === loaded.model)
        )
      })
  }, [])

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setSettings((current) => ({ ...current, [key]: value }))

  const save = async () => {
    await chrome.storage.local.set({
      [SETTINGS_KEY]: { ...settings, apiKey: settings.apiKey.trim() }
    })
    setStatus("Saved")
  }

  const loadModels = async () => {
    setStatus("Checking key...")

    const response: ListModelsResponse = await chrome.runtime.sendMessage({
      payload: { apiKey: settings.apiKey.trim() },
      type: "LIST_MODELS"
    })

    if (!response.ok) {
      setStatus(`Key check failed: ${response.error}`)

      return
    }

    setModels(response.models)
    setStatus(`Key works. ${response.models.length} models available.`)

    // The current model is now guaranteed to be in this list (falling back
    // to its first entry otherwise), so the dropdown can take over.
    if (response.models.length > 0) {
      if (!response.models.some((model) => model.name === settings.model)) {
        update("model", response.models[0].name)
      }

      setCustomModel(false)
    }
  }

  // The curated list until a key has been checked; the real list after.
  const modelOptions = models.length > 0 ? models : CURATED_MODELS

  const getResults = async () =>
    ((await chrome.storage.local.get(VIDEO_CHAPTERS_KEY))[VIDEO_CHAPTERS_KEY] ??
      {}) as StoredGeminiChapterResults

  const clearCache = async () => {
    if (
      !window.confirm(
        `Delete the saved chapters for ${cachedCount} videos? Without a backup or export they can't be recovered, and each one costs a Gemini request to generate again.`
      )
    ) {
      return
    }

    await chrome.storage.local.remove(VIDEO_CHAPTERS_KEY)
    setCachedCount(0)
    setStatus("Cleared saved chapters")
  }

  const exportChapters = async () => {
    const results = await getResults()

    if (Object.keys(results).length === 0) {
      setStatus("Nothing saved yet to export")

      return
    }

    const archive = buildArchive(results, chrome.runtime.getManifest().version)
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(archive, null, 2)], {
        type: "application/json"
      })
    )
    const link = document.createElement("a")

    link.href = url
    link.download = `yt-auto-chapters-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
    setStatus(`Exported ${archive.count} videos`)
  }

  const importChapters = async (file: File | undefined) => {
    if (!file) {
      return
    }

    try {
      const { results, skipped } = parseArchive(await file.text())
      const { added, kept, merged } = mergeResults(await getResults(), results)

      await chrome.storage.local.set({ [VIDEO_CHAPTERS_KEY]: merged })
      setCachedCount(Object.keys(merged).length)
      setStatus(
        `Imported ${added} new videos. ${kept} already had chapters and were left alone.` +
          (skipped > 0
            ? ` ${skipped} entries in the file were unusable and skipped.`
            : "")
      )
    } catch (error) {
      setStatus(
        `Import failed: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }

  const backupNow = async () => {
    const response: BackupNowResponse = await chrome.runtime.sendMessage({
      type: "BACKUP_NOW"
    })

    setStatus(
      response.ok
        ? `Backed up ${response.count} videos to Downloads\\${response.path.replace("/", "\\")}`
        : `Backup failed: ${response.error}`
    )
  }

  return (
    <div
      className="plasmo-grid plasmo-w-[360px] plasmo-gap-4 plasmo-bg-white plasmo-p-5 plasmo-text-[#0f0f0f]"
      style={{ fontFamily: '"Roboto", "Segoe UI", Arial, sans-serif' }}>
      <div>
        <h1 className="plasmo-text-lg plasmo-font-bold">YT Auto Chapters</h1>
        <p className="plasmo-mt-1 plasmo-text-sm plasmo-text-[#606060]">
          Adds chapters to YouTube videos that have none.
        </p>
      </div>

      <label className="plasmo-flex plasmo-items-start plasmo-gap-2 plasmo-rounded-lg plasmo-border plasmo-border-[#e5e5e5] plasmo-p-3 plasmo-text-sm">
        <input
          type="checkbox"
          className="plasmo-mt-1"
          checked={settings.apiOnlyForLong}
          onChange={(event) => update("apiOnlyForLong", event.target.checked)}
        />
        <span>
          <b>Use my API key only for videos over 3 hours</b>
          <span className="plasmo-block plasmo-text-xs plasmo-text-[#606060]">
            Everything shorter uses the free Gemini website, even if it fails,
            so the key is never charged for a video that didn't need it. Over 3
            hours, the website can't do the job properly, so the key splits the
            video into sections instead.
          </span>
        </span>
      </label>

      <fieldset
        className={`plasmo-grid plasmo-gap-2 ${settings.apiOnlyForLong ? "plasmo-opacity-50" : ""}`}
        disabled={settings.apiOnlyForLong}>
        <legend className={label}>
          Main method
          {settings.apiOnlyForLong
            ? " (not used while the option above is on)"
            : ""}
        </legend>
        <label className="plasmo-flex plasmo-gap-2 plasmo-text-sm">
          <input
            type="radio"
            checked={settings.primary === "web"}
            onChange={() => update("primary", "web")}
          />
          <span>
            <b>Gemini website (free)</b>
            <br />
            <span className="plasmo-text-[#606060]">
              Uses your signed-in Gemini. Each video is saved as a chat in your
              Gemini history.
            </span>
          </span>
        </label>
        <label className="plasmo-flex plasmo-gap-2 plasmo-text-sm">
          <input
            type="radio"
            checked={settings.primary === "api"}
            onChange={() => update("primary", "api")}
          />
          <span>
            <b>Gemini API (your key)</b>
            <br />
            <span className="plasmo-text-[#606060]">
              More reliable. Free tier covers about 8 hours of video a day; paid
              keys are billed per use.
            </span>
          </span>
        </label>
      </fieldset>

      <label className="plasmo-flex plasmo-items-center plasmo-gap-2 plasmo-text-sm">
        <input
          type="checkbox"
          checked={settings.fallback}
          onChange={(event) => update("fallback", event.target.checked)}
        />
        {settings.apiOnlyForLong
          ? "If the key fails on a long video, try the free website"
          : "If it fails, try the other method"}
      </label>

      <label className="plasmo-flex plasmo-items-center plasmo-gap-2 plasmo-text-sm">
        <input
          type="checkbox"
          checked={settings.closeWebTab}
          onChange={(event) => update("closeWebTab", event.target.checked)}
        />
        Close the Gemini tab when done (chat stays in history)
      </label>

      <div className="plasmo-rounded-lg plasmo-border plasmo-border-[#e5e5e5] plasmo-p-3">
        <p className="plasmo-text-xs plasmo-text-[#606060]">
          {settings.apiOnlyForLong ? (
            <>
              The key and model below are used only for videos over 3 hours,
              which are split into sections. Nothing shorter ever reaches the
              key. The free website uses whatever model your Gemini account has
              selected at gemini.google.com.
            </>
          ) : (
            <>
              The key and model below are only used for <b>Gemini API</b> mode
              (as main method or as fallback, and for any video over 3 hours).
              The free web mode uses whatever model your Gemini account has
              selected at gemini.google.com.
            </>
          )}
        </p>
      </div>

      <div>
        <label className={label} htmlFor="api-key">
          Gemini API key
        </label>
        <input
          id="api-key"
          className={input}
          type="password"
          autoComplete="off"
          placeholder="From aistudio.google.com/apikey"
          value={settings.apiKey}
          onChange={(event) => update("apiKey", event.target.value)}
        />
        <p className="plasmo-mt-1 plasmo-text-xs plasmo-text-[#606060]">
          Stored only in this browser profile. Sent only to Google.
        </p>
      </div>

      <div>
        <label className={label} htmlFor="model">
          Model
        </label>
        <select
          id="model"
          className={input}
          value={customModel ? CUSTOM_MODEL_VALUE : settings.model}
          onChange={(event) => {
            if (event.target.value === CUSTOM_MODEL_VALUE) {
              setCustomModel(true)

              return
            }

            setCustomModel(false)
            update("model", event.target.value)
          }}>
          {modelOptions.map((model) => (
            <option key={model.name} value={model.name}>
              {model.displayName}
            </option>
          ))}
          <option value={CUSTOM_MODEL_VALUE}>
            Custom (type a model id)...
          </option>
        </select>
        {customModel && (
          <input
            className={`${input} plasmo-mt-2`}
            placeholder={DEFAULT_MODEL}
            value={settings.model}
            onChange={(event) => update("model", event.target.value.trim())}
          />
        )}
        <p className="plasmo-mt-1 plasmo-text-xs plasmo-text-[#606060]">
          {models.length > 0
            ? "This list is what your key can actually use."
            : 'This is a starting list. Add your key above and press "Test key and list models" for the exact models it can use.'}
        </p>
      </div>

      <div className="plasmo-flex plasmo-flex-wrap plasmo-gap-2">
        <button
          type="button"
          className={`${button} plasmo-bg-[#0f0f0f] plasmo-text-white`}
          onClick={() => void save()}>
          Save
        </button>
        <button
          type="button"
          className={`${button} plasmo-bg-[#f2f2f2]`}
          disabled={!settings.apiKey.trim()}
          onClick={() => void loadModels()}>
          Test key and list models
        </button>
      </div>

      <div className="plasmo-grid plasmo-gap-3 plasmo-border-t plasmo-border-[#e5e5e5] plasmo-pt-3 plasmo-text-sm">
        <div className="plasmo-flex plasmo-items-center plasmo-justify-between">
          <span className="plasmo-font-medium">
            {cachedCount} videos with saved chapters
          </span>
          <button
            type="button"
            className="plasmo-text-sm plasmo-text-[#cc0000] disabled:plasmo-opacity-50"
            disabled={cachedCount === 0}
            onClick={() => void clearCache()}>
            Clear
          </button>
        </div>

        <p className="plasmo-text-xs plasmo-text-[#606060]">
          A video that's already saved is never sent to Gemini again; its
          chapters load straight from here. Removing the extension deletes this,
          so keep a backup.
        </p>

        <label className="plasmo-flex plasmo-items-start plasmo-gap-2">
          <input
            type="checkbox"
            className="plasmo-mt-1"
            checked={settings.autoBackup}
            onChange={(event) => update("autoBackup", event.target.checked)}
          />
          <span>
            Back up to a file after each generation
            <span className="plasmo-block plasmo-text-xs plasmo-text-[#606060]">
              {"Downloads\\" + ARCHIVE_FILE.replace("/", "\\")}, overwritten
              each time. Press Save to apply.
            </span>
          </span>
        </label>

        <div className="plasmo-flex plasmo-flex-wrap plasmo-gap-2">
          <button
            type="button"
            className={`${button} plasmo-bg-[#f2f2f2]`}
            disabled={cachedCount === 0}
            onClick={() => void backupNow()}>
            Back up now
          </button>
          <button
            type="button"
            className={`${button} plasmo-bg-[#f2f2f2]`}
            disabled={cachedCount === 0}
            onClick={() => void exportChapters()}>
            Export
          </button>
          {standalone ? (
            <label
              className={`${button} plasmo-cursor-pointer plasmo-bg-[#f2f2f2]`}>
              Import
              <input
                type="file"
                accept="application/json,.json"
                className="plasmo-hidden"
                onChange={(event) => {
                  void importChapters(event.target.files?.[0])
                  event.target.value = ""
                }}
              />
            </label>
          ) : (
            <button
              type="button"
              className={`${button} plasmo-bg-[#f2f2f2]`}
              onClick={() => void chrome.runtime.openOptionsPage()}>
              Import (opens full settings)
            </button>
          )}
        </div>
      </div>

      {status && (
        <p className="plasmo-text-sm plasmo-text-[#065fd4]" role="status">
          {status}
        </p>
      )}

      <p className="plasmo-text-xs plasmo-text-[#909090]">
        On a video: Generate Chapters under the title, the list icon in the
        player (or Shift+C) opens the chapter sidebar.
      </p>
    </div>
  )
}
