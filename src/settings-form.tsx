import { useEffect, useState } from "react"

import {
  DEFAULT_MODEL,
  SETTINGS_KEY,
  VIDEO_CHAPTERS_KEY,
  withSettingDefaults,
  type ListModelsResponse,
  type Settings
} from "~chapters"

import "./style.css"

const label = "plasmo-block plasmo-text-xs plasmo-font-semibold plasmo-uppercase plasmo-tracking-wide plasmo-text-[#606060]"
const input =
  "plasmo-mt-1 plasmo-w-full plasmo-rounded-lg plasmo-border plasmo-border-[#d0d0d0] plasmo-bg-white plasmo-px-3 plasmo-py-2 plasmo-text-sm plasmo-text-[#0f0f0f]"
const button =
  "plasmo-rounded-full plasmo-px-4 plasmo-py-2 plasmo-text-sm plasmo-font-medium disabled:plasmo-opacity-50"

export const SettingsForm = () => {
  const [settings, setSettings] = useState<Settings>(withSettingDefaults({}))
  const [models, setModels] = useState<{ displayName: string; name: string }[]>(
    []
  )
  const [status, setStatus] = useState("")
  const [cachedCount, setCachedCount] = useState(0)

  useEffect(() => {
    void chrome.storage.local
      .get([SETTINGS_KEY, VIDEO_CHAPTERS_KEY])
      .then((stored) => {
        setSettings(withSettingDefaults(stored[SETTINGS_KEY]))
        setCachedCount(Object.keys(stored[VIDEO_CHAPTERS_KEY] ?? {}).length)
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
  }

  const clearCache = async () => {
    await chrome.storage.local.remove(VIDEO_CHAPTERS_KEY)
    setCachedCount(0)
    setStatus("Cleared saved chapters")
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

      <fieldset className="plasmo-grid plasmo-gap-2">
        <legend className={label}>Main method</legend>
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
              More reliable. Free tier covers about 8 hours of video a day;
              paid keys are billed per use.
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
        If it fails, try the other method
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
          The key and model below are only used for <b>Gemini API</b> mode
          (as main method or as fallback). The free web mode uses whatever
          model your Gemini account has selected at gemini.google.com; there
          is nothing to configure for it here.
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
        <input
          id="model"
          className={input}
          list="model-options"
          placeholder={DEFAULT_MODEL}
          value={settings.model}
          onChange={(event) =>
            update("model", event.target.value.trim() || DEFAULT_MODEL)
          }
        />
        <p className="plasmo-mt-1 plasmo-text-xs plasmo-text-[#606060]">
          Type any Gemini model id, or add your key above and press "Test key
          and list models" to pick from a list of models it can use.
        </p>
        <datalist id="model-options">
          {models.map((model) => (
            <option key={model.name} value={model.name}>
              {model.displayName}
            </option>
          ))}
        </datalist>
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

      <div className="plasmo-flex plasmo-items-center plasmo-justify-between plasmo-border-t plasmo-border-[#e5e5e5] plasmo-pt-3 plasmo-text-sm">
        <span className="plasmo-text-[#606060]">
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
