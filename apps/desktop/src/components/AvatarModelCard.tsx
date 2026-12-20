import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { ComponentType } from "react";
import type { AvatarAppearanceListItem } from "../../../../src/avatar/avatarModelSchemas.js";
import type { Locale } from "../i18n/messageKeys.js";
import { translate } from "../i18n/translator.js";
import type { AvatarSkinPreviewProps } from "./AvatarSkinPreview.js";
import type { BloomPreviewProps } from "./BloomPreview.js";

/**
 * The renderer pulls in Three.js, so it stays out of the first-paint bundle and
 * a failed chunk load degrades to the still portrait instead of breaking the page.
 */
const AvatarSkinPreview = lazy<ComponentType<AvatarSkinPreviewProps>>(() =>
  import("./AvatarSkinPreview.js").then(
    (module) => ({ default: module.AvatarSkinPreview }),
    () => ({ default: () => null }),
  ),
);

const BloomPreview = lazy<ComponentType<BloomPreviewProps>>(() =>
  import("./BloomPreview.js").then(
    (module) => ({ default: module.BloomPreview }),
    () => ({ default: UnavailablePreview }),
  ),
);

function UnavailablePreview({ onUnavailable }: BloomPreviewProps) {
  useEffect(() => onUnavailable?.(), [onUnavailable]);
  return null;
}

interface AvatarModelCardProps {
  locale: Locale;
  model: AvatarAppearanceListItem;
  active: boolean;
  pending: boolean;
  onSelect(modelId: string): void;
  onKeyDown?(event: React.KeyboardEvent<HTMLButtonElement>): void;
}

export function AvatarModelCard({
  locale,
  model,
  active,
  pending,
  onSelect,
  onKeyDown,
}: AvatarModelCardProps) {
  const [previewUnavailable, setPreviewUnavailable] = useState(false);
  const [view, setView] = useState<"portrait" | "skin" | "unavailable">("portrait");
  const onUnavailable = useCallback(() => setView("unavailable"), []);
  const preview = model.portraitDataUrl ?? model.previewDataUrl;
  const builtin = model.id === "builtin:whitelily" && model.origin === "builtin";
  const canChoose = active && builtin && preview !== model.previewDataUrl && !previewUnavailable;
  const showViewer = active && (!canChoose || view === "skin");

  const card = (
    <button
      className="avatar-model-card"
      type="button"
      data-avatar-model-id={model.id}
      aria-label={model.displayName}
      aria-pressed={active}
      disabled={pending}
      onClick={() => onSelect(model.id)}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        if (typeof event.currentTarget.scrollIntoView === "function") {
          event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }}
    >
      <span className="avatar-model-card__preview-frame">
        {previewUnavailable ? (
          <span
            className="avatar-preview-fallback"
            data-testid="avatar-preview-fallback"
            aria-hidden="true"
          />
        ) : (
          <img
            className="avatar-model-card__preview"
            src={preview}
            alt={model.displayName}
            onError={() => setPreviewUnavailable(true)}
          />
        )}
        {showViewer ? (
          <Suspense fallback={null}>
            {builtin ? (
              <>
                <BloomPreview onUnavailable={canChoose ? onUnavailable : undefined} />
                <span className="avatar-model-card__caption">
                  {translate(locale, "avatarModels.preview.skinNote")}
                </span>
              </>
            ) : (
              <AvatarSkinPreview armModel={model.armModel} skinDataUrl={model.previewDataUrl} />
            )}
          </Suspense>
        ) : null}
      </span>
      <span className="avatar-model-card__details">
        <strong>{model.displayName}</strong>
        {canChoose && view === "unavailable" ? (
          <span role="status">{translate(locale, "avatarModels.preview.unavailable")}</span>
        ) : (
          <span>{translate(locale, `avatarModels.armModel.${model.armModel}`)}</span>
        )}
        {active ? (
          <span className="avatar-model-card__active">
            {translate(locale, "avatarModels.active")}
          </span>
        ) : null}
        {pending ? (
          <span className="avatar-model-card__pending" role="status">
            {translate(locale, "avatarModels.pending")}
          </span>
        ) : null}
      </span>
    </button>
  );

  return (
    <div className="avatar-model-slot">
      {card}
      {canChoose ? (
        <div
          className="avatar-model-card__views"
          role="group"
          aria-label={translate(locale, "avatarModels.preview.label")}
        >
          <button type="button" aria-pressed={view !== "skin"} onClick={() => setView("portrait")}>
            {translate(locale, "avatarModels.preview.portrait")}
          </button>
          <button type="button" aria-pressed={view === "skin"} onClick={() => setView("skin")}>
            {translate(locale, "avatarModels.preview.skin")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
