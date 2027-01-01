import { useId } from "react";
import { supportsMinecraftVersion } from "../../../../src/minecraft/javaCompatibility.js";
import type { LanCandidate } from "../../src-main/discovery/lanDetector";
import type { Locale } from "../i18n/messageKeys";
import { translate } from "../i18n/translator";

interface LanCandidateCardProps {
  candidate: LanCandidate;
  locale: Locale;
  pending: boolean;
  disabled: boolean;
  onConfirm(candidateId: string): void;
}

export function versionNotice(locale: Locale, version: string): string | null {
  if (version === "1.21.5") return null;
  if (version === "unknown")
    return translate(locale, "onboarding.error.MINECRAFT_VERSION_UNVERIFIED");
  return translate(
    locale,
    supportsMinecraftVersion(version)
      ? "onboarding.lan.basicMode"
      : "onboarding.lan.unsupportedVersion",
  );
}

export function LanCandidateCard({
  candidate,
  locale,
  pending,
  disabled,
  onConfirm,
}: LanCandidateCardProps) {
  const id = useId();
  const observedDate = new Date(candidate.observedAt);
  const observedDateTime = Number.isNaN(observedDate.valueOf())
    ? undefined
    : observedDate.toISOString();
  const headingId = `${id}-candidate`;
  const notice = versionNotice(locale, candidate.version);
  const descriptionId = `${id}-version`;
  const publicVersion =
    candidate.version === "unknown"
      ? translate(locale, "onboarding.lan.versionUnknown")
      : translate(locale, "onboarding.lan.version", { version: candidate.version });

  return (
    <article className="lan-candidate" aria-labelledby={headingId} aria-describedby={descriptionId}>
      <div className="lan-candidate__body">
        <div>
          <h2 id={headingId} className="lan-candidate__port">
            {translate(locale, "onboarding.lan.candidate")}
          </h2>
          <p id={descriptionId} className="lan-candidate__version">
            {publicVersion}
          </p>
        </div>
        <time dateTime={observedDateTime}>{translate(locale, "onboarding.lan.observed")}</time>
      </div>
      {notice ? (
        <p id={id} className="candidate-warning">
          {notice}
        </p>
      ) : null}
      <button
        className="primary-button"
        type="button"
        disabled={disabled || !supportsMinecraftVersion(candidate.version)}
        aria-label={translate(
          locale,
          pending ? "onboarding.lan.connectingCandidate" : "onboarding.lan.confirmCandidate",
        )}
        aria-describedby={notice ? [descriptionId, id].join(" ") : descriptionId}
        onClick={() => onConfirm(candidate.id)}
      >
        {translate(locale, pending ? "onboarding.lan.connecting" : "onboarding.lan.confirm")}
      </button>
    </article>
  );
}
