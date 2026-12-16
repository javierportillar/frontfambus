import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { apiFetch } from "@/lib/api/client";

const { authState } = vi.hoisted(() => ({
  authState: { currentTenant: "motoshop" as string | null },
}));

vi.mock("@/lib/auth/store", () => ({
  // eslint-disable-next-line no-unused-vars
  useAuthStore: Object.assign((selector: (state: typeof authState) => unknown) => selector(authState), { getState: () => authState }),
}));

vi.mock("@/lib/api/client", () => ({ apiFetch: vi.fn(), apiFetchJson: vi.fn() }));

import { AnswerFeedbackBar, resetAnswerFeedbackAvailability } from "./AnswerFeedbackBar";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function okResponse(answerId: string, rating: "up" | "down"): Response {
  return jsonResponse(200, { status: "ok", answer_id: answerId, rating });
}

function postedBody(callIndex = 0): unknown {
  const init = vi.mocked(apiFetch).mock.calls[callIndex]?.[1];
  return JSON.parse(String(init?.body));
}

beforeEach(() => {
  vi.mocked(apiFetch).mockReset();
  resetAnswerFeedbackAvailability();
  authState.currentTenant = "motoshop";
});

afterEach(() => {
  resetAnswerFeedbackAvailability();
});

describe("AnswerFeedbackBar", () => {
  it("renders the rating buttons only when the answer has an answer_id", () => {
    const view = render(<AnswerFeedbackBar answerId={null} />);
    expect(screen.queryByRole("button", { name: "Respuesta útil" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Respuesta no útil" })).not.toBeInTheDocument();

    view.rerender(<AnswerFeedbackBar answerId={undefined} />);
    expect(screen.queryByRole("button", { name: "Respuesta útil" })).not.toBeInTheDocument();

    view.rerender(<AnswerFeedbackBar answerId="ans-1" />);
    expect(screen.getByRole("button", { name: "Respuesta útil" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Respuesta no útil" })).toHaveAttribute("aria-pressed", "false");
  });

  it("posts a thumbs up immediately and shows it selected", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    vi.mocked(apiFetch).mockResolvedValueOnce(okResponse("ans-1", "up"));
    render(<AnswerFeedbackBar answerId="ans-1" onSaved={onSaved} />);

    await user.click(screen.getByRole("button", { name: "Respuesta útil" }));

    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/llm/chat/answers/ans-1/feedback",
      expect.objectContaining({ method: "POST", headers: { "Content-Type": "application/json" } }),
    );
    expect(postedBody()).toEqual({ rating: "up" });
    expect(screen.getByRole("button", { name: "Respuesta útil" })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("ans-1", { rating: "up", reason: null }));
  });

  it("opens the reason panel on thumbs down and posts reason + comment", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    vi.mocked(apiFetch).mockResolvedValueOnce(okResponse("ans-2", "down"));
    render(<AnswerFeedbackBar answerId="ans-2" onSaved={onSaved} />);

    const down = screen.getByRole("button", { name: "Respuesta no útil" });
    await user.click(down);
    expect(apiFetch).not.toHaveBeenCalled();
    expect(down).toHaveAttribute("aria-expanded", "true");
    for (const label of ["Dato incorrecto", "No entendió la pregunta", "Respuesta incompleta", "Muy lenta", "Otro"]) {
      expect(screen.getByRole("button", { name: label })).toHaveAttribute("aria-pressed", "false");
    }

    await user.click(screen.getByRole("button", { name: "Dato incorrecto" }));
    expect(screen.getByRole("button", { name: "Dato incorrecto" })).toHaveAttribute("aria-pressed", "true");
    const comment = screen.getByRole("textbox", { name: "Comentario (opcional)" });
    expect(comment).toHaveAttribute("maxLength", "500");
    await user.type(comment, "Las ventas de ayer no cuadran");
    expect(screen.getByText("29/500")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Enviar calificación" }));

    expect(apiFetch).toHaveBeenCalledWith("/api/llm/chat/answers/ans-2/feedback", expect.objectContaining({ method: "POST" }));
    expect(postedBody()).toEqual({ rating: "down", reason: "dato_incorrecto", comment: "Las ventas de ayer no cuadran" });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Comentario (opcional)" })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Respuesta no útil" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Respuesta útil" })).toHaveAttribute("aria-pressed", "false");
    expect(onSaved).toHaveBeenCalledWith("ans-2", { rating: "down", reason: "dato_incorrecto" });
  });

  it("allows sending a thumbs down with no reason and no comment", async () => {
    const user = userEvent.setup();
    vi.mocked(apiFetch).mockResolvedValueOnce(okResponse("ans-3", "down"));
    render(<AnswerFeedbackBar answerId="ans-3" />);

    await user.click(screen.getByRole("button", { name: "Respuesta no útil" }));
    await user.click(screen.getByRole("button", { name: "Enviar calificación" }));

    expect(postedBody()).toEqual({ rating: "down" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Respuesta no útil" })).toHaveAttribute("aria-pressed", "true"));
  });

  it("shows a discreet inline error and keeps the previous state when saving fails", async () => {
    const user = userEvent.setup();
    vi.mocked(apiFetch).mockResolvedValueOnce(jsonResponse(404, { detail: "answer_not_found" }));
    render(<AnswerFeedbackBar answerId="ans-4" />);

    await user.click(screen.getByRole("button", { name: "Respuesta útil" }));

    expect(await screen.findByText("No se pudo guardar tu calificación.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Respuesta útil" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "Respuesta no útil" })).toBeInTheDocument();
  });

  it("keeps the thumbs-down panel and comment open when sending fails", async () => {
    const user = userEvent.setup();
    vi.mocked(apiFetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<AnswerFeedbackBar answerId="ans-5" />);

    await user.click(screen.getByRole("button", { name: "Respuesta no útil" }));
    await user.type(screen.getByRole("textbox", { name: "Comentario (opcional)" }), "Faltó MasVital");
    await user.click(screen.getByRole("button", { name: "Enviar calificación" }));

    expect(await screen.findByText("No se pudo guardar tu calificación.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Comentario (opcional)" })).toHaveValue("Faltó MasVital");
    expect(screen.getByRole("button", { name: "Respuesta no útil" })).toHaveAttribute("aria-pressed", "false");
  });

  it("hides every rating bar for the rest of the session on 503 feedback_unavailable", async () => {
    const user = userEvent.setup();
    vi.mocked(apiFetch).mockResolvedValueOnce(jsonResponse(503, { detail: "feedback_unavailable" }));
    const view = render(<><AnswerFeedbackBar answerId="ans-6" /><AnswerFeedbackBar answerId="ans-7" /></>);
    expect(screen.getAllByRole("button", { name: "Respuesta útil" })).toHaveLength(2);

    await user.click(screen.getAllByRole("button", { name: "Respuesta útil" })[0]!);

    await waitFor(() => expect(screen.queryByRole("button", { name: "Respuesta útil" })).not.toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Respuesta no útil" })).not.toBeInTheDocument();
    expect(screen.queryByText("No se pudo guardar tu calificación.")).not.toBeInTheDocument();

    // Una respuesta nueva en la misma sesión tampoco muestra los botones.
    view.unmount();
    render(<AnswerFeedbackBar answerId="ans-8" />);
    expect(screen.queryByRole("button", { name: "Respuesta útil" })).not.toBeInTheDocument();
  });

  it("preselects the state from the server feedback and lets the user change it", async () => {
    const user = userEvent.setup();
    vi.mocked(apiFetch).mockResolvedValueOnce(okResponse("ans-9", "up"));
    render(<AnswerFeedbackBar answerId="ans-9" feedback={{ rating: "down", reason: "incompleta" }} />);

    expect(screen.getByRole("button", { name: "Respuesta no útil" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Respuesta útil" })).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("button", { name: "Respuesta no útil" }));
    expect(screen.getByRole("button", { name: "Respuesta incompleta" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    await user.click(screen.getByRole("button", { name: "Respuesta útil" }));
    expect(postedBody()).toEqual({ rating: "up" });
    expect(screen.getByRole("button", { name: "Respuesta útil" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Respuesta no útil" })).toHaveAttribute("aria-pressed", "false");
  });
});
