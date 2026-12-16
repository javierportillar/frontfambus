"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { useAuthStore } from "@/lib/auth/store";
import {
  FEEDBACK_COMMENT_MAX_LENGTH,
  isAnswerFeedbackUnavailable,
  sendAnswerFeedback,
  type AnswerFeedback,
  type AnswerRating,
  type FeedbackReason,
} from "@/lib/api/chat";

const REASONS: ReadonlyArray<{ value: FeedbackReason; label: string }> = [
  { value: "dato_incorrecto", label: "Dato incorrecto" },
  { value: "no_entendio", label: "No entendió la pregunta" },
  { value: "incompleta", label: "Respuesta incompleta" },
  { value: "lenta", label: "Muy lenta" },
  { value: "otro", label: "Otro" },
];

/**
 * Negocios cuyo backend respondió 503 `feedback_unavailable`: los botones se
 * ocultan en el drawer y en la página hasta recargar la app. Va por negocio
 * porque cada negocio puede estar en un nodo distinto.
 */
const unavailableTenants = new Set<string>();
const availabilityListeners = new Set<() => void>();

function subscribeAvailability(listener: () => void): () => void {
  availabilityListeners.add(listener);
  return () => {
    availabilityListeners.delete(listener);
  };
}

function markFeedbackUnavailable(tenant: string): void {
  unavailableTenants.add(tenant);
  availabilityListeners.forEach((listener) => listener());
}

/** Vuelve a mostrar las calificaciones (pruebas). */
export function resetAnswerFeedbackAvailability(): void {
  unavailableTenants.clear();
  availabilityListeners.forEach((listener) => listener());
}

export interface AnswerFeedbackSavedHandler {
  // eslint-disable-next-line no-unused-vars
  (answerId: string, feedback: AnswerFeedback): void;
}

function ThumbIcon({ direction, filled }: { direction: AnswerRating; filled: boolean }): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <g
        transform={direction === "down" ? "rotate(180 12 12)" : undefined}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill={filled ? "currentColor" : "none"}
      >
        <path d="M3 10h4v11H3z" />
        <path d="M7 10l4-7c1.4 0 2.5 1.1 2.5 2.5V9h5.2a2 2 0 0 1 2 2.3l-1.3 8a2 2 0 0 1-2 1.7H7" />
      </g>
    </svg>
  );
}

const iconButtonBase = "flex h-8 w-8 items-center justify-center rounded-md transition-colors aria-disabled:cursor-wait";
const iconButtonIdle = "text-text-muted hover:bg-surface-alt hover:text-text-primary";
const iconButtonSelected = "bg-primary/10 text-primary";

/**
 * Calificación 👍/👎 bajo una respuesta del asistente. No se muestra sin
 * `answerId` (mensajes del usuario, respuestas viejas) ni si el backend todavía
 * no guarda calificaciones.
 */
export function AnswerFeedbackBar({
  answerId,
  feedback,
  onSaved,
}: {
  answerId?: string | null;
  feedback?: AnswerFeedback | null;
  onSaved?: AnswerFeedbackSavedHandler;
}): JSX.Element | null {
  const tenant = useAuthStore((state) => state.currentTenant) ?? "";
  const unavailable = useSyncExternalStore(
    subscribeAvailability,
    () => unavailableTenants.has(tenant),
    () => false,
  );
  const [saved, setSaved] = useState<AnswerFeedback | null>(feedback ?? null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [reason, setReason] = useState<FeedbackReason | null>(null);
  const [comment, setComment] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const panelId = useId();
  const reasonsLabelId = useId();
  const counterId = useId();
  const commentId = useId();

  if (!answerId || unavailable) return null;

  const submit = async (next: AnswerFeedback, nextComment?: string): Promise<boolean> => {
    if (pending) return false;
    const previous = saved;
    setPending(true);
    setFailed(false);
    setSaved(next);
    try {
      await sendAnswerFeedback(answerId, { rating: next.rating, reason: next.reason, comment: nextComment });
      onSaved?.(answerId, next);
      return true;
    } catch (error) {
      setSaved(previous);
      if (isAnswerFeedbackUnavailable(error)) markFeedbackUnavailable(tenant);
      else setFailed(true);
      return false;
    } finally {
      setPending(false);
    }
  };

  const rateUp = () => {
    if (pending || saved?.rating === "up") return;
    setPanelOpen(false);
    void submit({ rating: "up", reason: null });
  };

  const toggleDownPanel = () => {
    if (pending) return;
    setFailed(false);
    if (!panelOpen) setReason(saved?.rating === "down" ? saved.reason : null);
    setPanelOpen(!panelOpen);
  };

  const sendDown = async () => {
    const ok = await submit({ rating: "down", reason }, comment);
    if (ok) {
      setPanelOpen(false);
      setComment("");
    }
  };

  const upSelected = saved?.rating === "up";
  const downSelected = saved?.rating === "down";

  return (
    <div className="mt-1 w-full min-w-0 max-w-full">
      <div role="group" aria-label="Calificar respuesta" className="flex items-center gap-0.5">
        <button
          type="button"
          onClick={rateUp}
          aria-label="Respuesta útil"
          aria-pressed={upSelected}
          aria-disabled={pending || undefined}
          title="Respuesta útil"
          className={`${iconButtonBase} ${upSelected ? iconButtonSelected : iconButtonIdle}`}
        >
          <ThumbIcon direction="up" filled={upSelected} />
        </button>
        <button
          type="button"
          onClick={toggleDownPanel}
          aria-label="Respuesta no útil"
          aria-pressed={downSelected}
          aria-expanded={panelOpen}
          aria-controls={panelOpen ? panelId : undefined}
          aria-disabled={pending || undefined}
          title="Respuesta no útil"
          className={`${iconButtonBase} ${downSelected || panelOpen ? iconButtonSelected : iconButtonIdle}`}
        >
          <ThumbIcon direction="down" filled={downSelected} />
        </button>
      </div>

      {panelOpen && (
        <div id={panelId} aria-live="off" className="mt-1 w-full rounded-xl border border-border bg-surface-alt p-3">
          <p id={reasonsLabelId} className="text-xs font-semibold text-text-secondary">¿Qué falló?</p>
          <div role="group" aria-labelledby={reasonsLabelId} className="mt-2 flex flex-wrap gap-1.5">
            {REASONS.map((option) => {
              const selected = reason === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setReason(selected ? null : option.value)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors ${selected ? "border-primary bg-primary text-primary-fg" : "border-primary/30 text-primary hover:bg-primary/10"}`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          <label htmlFor={commentId} className="sr-only">Comentario (opcional)</label>
          <textarea
            id={commentId}
            value={comment}
            onChange={(event) => setComment(event.target.value.slice(0, FEEDBACK_COMMENT_MAX_LENGTH))}
            maxLength={FEEDBACK_COMMENT_MAX_LENGTH}
            rows={2}
            aria-describedby={counterId}
            placeholder="¿Qué esperabas? (opcional)"
            className="mt-2 block w-full resize-none rounded-lg border border-border bg-surface px-3 py-2 text-base text-text-primary placeholder:text-text-muted focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary/20 sm:text-sm"
          />
          <div className="mt-2 flex items-center justify-between gap-2">
            <span id={counterId} className="text-[11px] text-text-muted">
              {comment.length}/{FEEDBACK_COMMENT_MAX_LENGTH}
            </span>
            <div className="flex items-center gap-3">
              <button type="button" onClick={() => { setPanelOpen(false); setFailed(false); }} className="text-xs text-text-muted underline">
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void sendDown()}
                aria-label="Enviar calificación"
                aria-disabled={pending || undefined}
                className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-fg transition-colors hover:bg-primary-light aria-disabled:opacity-40"
              >
                Enviar
              </button>
            </div>
          </div>
        </div>
      )}

      {failed && <p role="status" className="mt-1 text-[11px] text-warning">No se pudo guardar tu calificación.</p>}
    </div>
  );
}
