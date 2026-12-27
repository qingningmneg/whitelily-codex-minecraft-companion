import { useId } from "react";
import type { AvailableModel } from "../../../../src/codex/modelCatalog.js";
import type { Locale } from "../i18n/messageKeys.js";
import { translate } from "../i18n/translator.js";

// Older preferences still carry an effort. Flash uses only the mode, and Qwen has one fixed setting.
export function fixedMode(id: string) {
  switch (id) {
    case "deepseek-chat":
    case "deepseek-reasoner":
      return "flash";
    case "qwen3:8b":
      return "local";
    default:
      return undefined;
  }
}

export function modelDisplayName(locale: Locale, id: string, displayName: string): string {
  if (id === "deepseek-chat") return translate(locale, "model.flash.chat", { model: displayName });
  if (id === "deepseek-reasoner")
    return translate(locale, "model.flash.reasoner", { model: displayName });
  return displayName;
}

export function selectedMode(models: readonly AvailableModel[], id: string) {
  if (id !== "automatic") return fixedMode(id);
  // Automatic has no selected ID. Only explain a mode when the whole catalog uses it.
  const mode = fixedMode(models[0]?.id ?? "");
  return mode && models.every((model) => fixedMode(model.id) === mode) ? mode : undefined;
}

interface ModelSelectProps {
  locale: Locale;
  models: readonly AvailableModel[];
  value: string;
  disabled?: boolean;
  onChange(id: string): void;
}

export function ModelSelect({ locale, models, value, disabled, onChange }: ModelSelectProps) {
  const description = useId();
  const mode = selectedMode(models, value);
  return (
    <>
      <label>
        <span>{translate(locale, "model.label")}</span>
        <select
          aria-describedby={mode ? description : undefined}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          <option value="automatic">{translate(locale, "model.automatic")}</option>
          {models.map((model) => (
            <option key={model.id} value={model.id}>
              {modelDisplayName(locale, model.id, model.displayName)}
            </option>
          ))}
        </select>
      </label>
      {mode === "flash" ? (
        <div className="model-guide" id={description}>
          <p>{translate(locale, "model.flash.guide")}</p>
          <p>
            <strong>Chat</strong> {translate(locale, "model.flash.chatHelp")}
          </p>
          <p>
            <strong>Reasoner</strong> {translate(locale, "model.flash.reasonerHelp")}
          </p>
        </div>
      ) : mode === "local" ? (
        <div className="model-guide" id={description}>
          <p>{translate(locale, "model.local.guide")}</p>
        </div>
      ) : null}
    </>
  );
}
