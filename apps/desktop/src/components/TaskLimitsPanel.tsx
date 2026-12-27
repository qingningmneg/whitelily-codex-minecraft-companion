import { useEffect, useId, useRef, useState } from "react";
import type { PublicTaskSnapshot } from "../../../../src/runtime/runtimeEvents";
import type { TaskLimits } from "../../../../src/safety/taskBudget";
import {
  TASK_LIMIT_CAPS,
  TASK_LIMIT_MINIMUMS,
  type TaskLimitOverrides,
} from "../../../../src/safety/taskLimitPreferences";
import type { WhiteLilyDesktopApi } from "../desktopApi";
import type { Locale, MessageKey } from "../i18n/messageKeys";
import { translate } from "../i18n/translator";

type Field = keyof TaskLimits;
const fields: readonly [Field, MessageKey, MessageKey][] = [
  ["maxToolCalls", "task.limit.toolCalls", "task.unit.count"],
  ["maxBlockChanges", "task.limit.blockChanges", "task.unit.changes"],
  ["maxHorizontalTravel", "task.limit.travel", "task.unit.blocks"],
  ["maxDurationMs", "task.limit.duration", "task.unit.seconds"],
  ["maxDangerousOperations", "task.limit.dangerous", "task.unit.changes"],
];

interface Props {
  api: WhiteLilyDesktopApi;
  locale: Locale;
  task: PublicTaskSnapshot | null;
  stopping: boolean;
}

type Target =
  | { kind: "current"; id: string; initial: TaskLimits }
  | { kind: "defaults"; initial: TaskLimitOverrides };

function formatDuration(locale: Locale, ms: number) {
  const minutes = Math.floor(ms / 60_000);
  const seconds = (ms % 60_000) / 1_000;
  return [
    minutes && `${minutes} ${translate(locale, "task.unit.minutes")}`,
    (seconds || !minutes) && `${seconds} ${translate(locale, "task.unit.seconds")}`,
  ]
    .filter(Boolean)
    .join(" ");
}

function inputValue(key: Field, amount: number | undefined) {
  if (amount === undefined) return "";
  return String(key === "maxDurationMs" ? amount / 1000 : amount);
}

function used(task: PublicTaskSnapshot | null, now: number): TaskLimits {
  const budget = task?.budget;
  return {
    maxToolCalls: budget?.toolCalls ?? 0,
    maxBlockChanges: budget?.blockChanges ?? 0,
    maxHorizontalTravel: Math.ceil(budget?.horizontalTravel ?? 0),
    maxDurationMs: budget?.startedAt == null ? 0 : Math.max(0, now - budget.startedAt + 1),
    maxDangerousOperations: budget?.dangerousOperations ?? 0,
  };
}

export function TaskLimitsPanel({ api, locale, task, stopping }: Props) {
  const [target, setTarget] = useState<Target>();
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState<{ key: MessageKey; id?: string }>();
  const defaults = api.readTaskLimitPreferences && api.saveTaskLimitPreferences;
  async function openDefaults() {
    if (!api.readTaskLimitPreferences) return;
    setReading(true);
    setNotice(undefined);
    try {
      const initial = await api.readTaskLimitPreferences();
      setTarget({ kind: "defaults", initial });
    } catch {
      setNotice({ key: "limits.loadError" });
    } finally {
      setReading(false);
    }
  }
  if (target) {
    return (
      <LimitForm
        api={api}
        locale={locale}
        task={task}
        stopping={stopping}
        target={target}
        close={(key) => {
          setTarget(undefined);
          setNotice(key && { key, id: target.kind === "current" ? target.id : undefined });
        }}
      />
    );
  }
  return (
    <div className="task-limits-panel">
      <div className="task-limits-toolbar">
        {task && <p className="task-details__label">{translate(locale, "task.effectiveLimits")}</p>}
        {task?.status === "running" && api.adjustTaskLimits && (
          <button
            type="button"
            className="control-button"
            disabled={stopping || reading}
            onClick={() =>
              setTarget({ kind: "current", id: task.id, initial: task.effectiveLimits })
            }
          >
            {translate(locale, "limits.editCurrent")}
          </button>
        )}
        {defaults && (
          <button
            type="button"
            className="control-button"
            disabled={reading}
            onClick={() => void openDefaults()}
          >
            {translate(locale, reading ? "limits.loading" : "limits.editDefaults")}
          </button>
        )}
      </div>
      {notice && (!notice.id || notice.id === task?.id) && (
        <p role={notice.key === "limits.loadError" ? "alert" : "status"}>
          {translate(locale, notice.key)}
        </p>
      )}
      {task && (
        <dl className="task-limit-list">
          {fields.map(([key, label, unit]) => (
            <div key={key}>
              <dt>{translate(locale, label)}</dt>
              <dd>
                {key === "maxDurationMs"
                  ? formatDuration(locale, task.effectiveLimits[key])
                  : `${task.effectiveLimits[key]} ${translate(locale, unit)}`}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function LimitForm({
  api,
  locale,
  task,
  stopping,
  target,
  close,
}: Props & {
  target: Target;
  close: (notice?: MessageKey) => void;
}) {
  const id = useId();
  const current = target.kind === "current";
  const stale = current && (task?.id !== target.id || task.status !== "running");
  const [draft, setDraft] = useState(() =>
    Object.fromEntries(fields.map(([key]) => [key, inputValue(key, target.initial[key])])),
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now);
  const saving = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.querySelector("input")?.focus({ preventScroll: true });
    form.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  useEffect(() => {
    if (!current || stale) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [current, stale]);

  const amounts = used(current ? task : null, now);
  const values: TaskLimitOverrides = {};
  const errors: Partial<Record<Field, MessageKey>> = {};
  let changed = false;
  for (const [key] of fields) {
    const value = draft[key];
    const initial = target.initial[key];
    const original = inputValue(key, initial);
    const integer = /^\d+$/u.test(value);
    const untouched =
      value === original ||
      (initial !== undefined && integer && Number(value) === Number(original));
    if (current && untouched) continue;
    if (!untouched) changed = true;
    if (!current && value === "") continue;
    const amount = Number(value) * (key === "maxDurationMs" ? 1_000 : 1);
    if (
      (!integer && !untouched) ||
      !Number.isFinite(amount) ||
      amount < TASK_LIMIT_MINIMUMS[key] ||
      amount > TASK_LIMIT_CAPS[key]
    )
      errors[key] = "limits.invalid";
    else if (amount < amounts[key]) errors[key] = "limits.spent";
    else values[key] = untouched ? target.initial[key]! : amount;
  }
  const blocked =
    pending || stale || !changed || (current && stopping) || Object.keys(errors).length > 0;
  async function save() {
    if (blocked || saving.current) return;
    if (
      current &&
      values.maxDurationMs !== undefined &&
      values.maxDurationMs < used(task, Date.now()).maxDurationMs
    ) {
      setNow(Date.now());
      return;
    }
    saving.current = true;
    setPending(true);
    setFailed(false);
    try {
      if (current) {
        await api.adjustTaskLimits!({ taskId: target.id, limits: values });
        close("limits.applied");
      } else {
        await api.saveTaskLimitPreferences!(values);
        close("limits.saved");
      }
    } catch {
      setFailed(true);
      setPending(false);
      saving.current = false;
    }
  }
  return (
    <form
      className="task-limit-editor"
      ref={form}
      aria-labelledby={id}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="task-limits-toolbar">
        <h4 id={id}>
          {translate(locale, current ? "limits.currentTitle" : "limits.editDefaults")}
        </h4>
        {!current && (
          <button
            type="button"
            className="control-button"
            disabled={pending}
            onClick={() => {
              setDraft(Object.fromEntries(fields.map(([key]) => [key, ""])));
              setFailed(false);
            }}
          >
            {translate(locale, "limits.reset")}
          </button>
        )}
      </div>
      <p>{translate(locale, current ? "limits.currentHelp" : "limits.defaultsHelp")}</p>
      <div className="task-limit-fields">
        {fields.map(([key, label, unit]) => {
          const inputId = id + key;
          const error = errors[key];
          const minimum = Math.max(TASK_LIMIT_MINIMUMS[key], amounts[key]);
          const min = key === "maxDurationMs" ? Math.ceil(minimum / 1000) : minimum;
          const max = inputValue(key, TASK_LIMIT_CAPS[key]);
          return (
            <div className="task-limit-field" key={key}>
              <label htmlFor={inputId}>{translate(locale, label)}</label>
              <div>
                <input
                  id={inputId}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  value={draft[key]}
                  placeholder={current ? undefined : translate(locale, "limits.automatic")}
                  disabled={pending || stale}
                  aria-invalid={!!error}
                  aria-describedby={inputId + "Hint"}
                  onChange={(event) => {
                    setDraft({ ...draft, [key]: event.target.value });
                    setFailed(false);
                  }}
                />
                <span>{translate(locale, unit)}</span>
              </div>
              <small id={inputId + "Hint"}>
                {error && translate(locale, error)} {min}–{max} {translate(locale, unit)}
              </small>
            </div>
          );
        })}
      </div>
      <p>{translate(locale, "limits.scope")}</p>
      {(stale || failed) && (
        <p role="alert">
          {translate(
            locale,
            stale ? "limits.stale" : current ? "limits.applyError" : "limits.saveError",
          )}
        </p>
      )}
      <div className="task-limits-toolbar">
        <button type="submit" className="primary-button" disabled={blocked}>
          {translate(locale, pending ? "limits.saving" : current ? "limits.apply" : "limits.save")}
        </button>
        <button
          type="button"
          className="secondary-button"
          disabled={pending}
          onClick={() => close()}
        >
          {translate(locale, "limits.cancel")}
        </button>
      </div>
    </form>
  );
}
