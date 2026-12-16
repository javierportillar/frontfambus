import { describe, expect, it, vi } from "vitest";
import { apiFetch, apiFetchJson } from "./client";
import { AnswerFeedbackError, chatCacheKey, isAnswerFeedbackUnavailable, normalizeChatMessage, normalizeChatReply, sendAnswerFeedback, sendChatMessage } from "./chat";
vi.mock("./client", () => ({ apiFetchJson: vi.fn(), apiFetch: vi.fn() }));

describe("governed chat contract", () => {
  it("normalizes absent envelope arrays", () => { const reply = normalizeChatReply({ status: "empty", tenant_id: "motoshop", text: "No encontré registros.", conversation_id: "c1", turn_count: 1, tools_used: [] }); expect(reply.status).toBe("empty"); expect(reply.sources).toEqual([]); expect(reply.freshness).toEqual([]); expect(reply.entity_refs).toEqual([]); expect(reply.attachments).toEqual([]); });
  it("isolates tenant/user/conversation cache keys", () => { expect(chatCacheKey("motoshop", "ana", "c1")).not.toBe(chatCacheKey("masvital", "ana", "c1")); expect(chatCacheKey("motoshop", "ana", "c1")).not.toBe(chatCacheKey("motoshop", "bruno", "c1")); });
  it("preserves evidence, links, freshness, and expired attachments", async () => { vi.mocked(apiFetchJson).mockResolvedValueOnce({ status: "partial", tenant_id: "motoshop", text: "Ventas disponibles.", conversation_id: "c1", turn_count: 2, tools_used: ["sales"], sources: [{ source_id: "s1", domain: "sales", kind: "duckdb", citation: "Ventas", cutoff_at: "2026-09-13", observed_at: "2026-09-15T10:00:00Z", status: "used" }], freshness: [{ domain: "sales", cutoff_at: "2026-09-13", observed_at: "2026-09-15T10:00:00Z", status: "current" }], entity_refs: [{ entity_type: "product", entity_id: "SKU-1", label: "Filtro", domain: "inventory", href: "/dashboards/productos/SKU-1" }], attachments: [{ type: "report", format: "pdf", filename: "ventas.pdf", download_url: "/api/reports/download/r1", state: "expired", expires_at: "2026-09-14T10:00:00Z", date_from: null, date_to: null, period_label: "Septiembre" }] }); const reply = await sendChatMessage("ventas", "c1", "r1"); expect(reply.sources[0]?.citation).toBe("Ventas"); expect(reply.freshness[0]?.status).toBe("current"); expect(reply.entity_refs[0]?.href).toBe("/dashboards/productos/SKU-1"); expect(reply.attachments[0]?.state).toBe("expired"); expect(vi.mocked(apiFetchJson)).toHaveBeenCalledWith("/api/llm/qa/chat", expect.objectContaining({ body: JSON.stringify({ message: "ventas", conversation_id: "c1", request_id: "r1" }) })); });
});

describe("answer feedback contract", () => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("keeps answer_id from the chat reply and history rows, and drops invalid feedback", () => {
    expect(normalizeChatReply({ text: "ok", answer_id: "ans-1" }).answer_id).toBe("ans-1");
    expect(normalizeChatReply({ text: "ok" }).answer_id).toBeNull();
    expect(normalizeChatMessage({ role: "assistant", answer_id: "ans-2", feedback: { rating: "down", reason: "incompleta" } })).toMatchObject({ answer_id: "ans-2", feedback: { rating: "down", reason: "incompleta" } });
    expect(normalizeChatMessage({ role: "assistant", answer_id: "ans-3", feedback: { rating: "up", reason: null } }).feedback).toEqual({ rating: "up", reason: null });
    expect(normalizeChatMessage({ role: "assistant", answer_id: "ans-4", feedback: { rating: "down", reason: "razon_nueva" as never } }).feedback).toEqual({ rating: "down", reason: null });
    expect(normalizeChatMessage({ role: "assistant", feedback: { rating: "meh" as never, reason: null } })).toMatchObject({ answer_id: null, feedback: null });
  });

  it("posts the rating through the shared API client and omits empty reason/comment", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(json(200, { status: "ok", answer_id: "ans 1", rating: "up" }));
    await expect(sendAnswerFeedback("ans 1", { rating: "up", reason: null, comment: "   " })).resolves.toEqual({ status: "ok", answer_id: "ans 1", rating: "up" });
    expect(vi.mocked(apiFetch)).toHaveBeenLastCalledWith("/api/llm/chat/answers/ans%201/feedback", expect.objectContaining({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rating: "up" }) }));

    vi.mocked(apiFetch).mockResolvedValueOnce(json(200, { status: "ok", answer_id: "ans-2", rating: "down" }));
    await sendAnswerFeedback("ans-2", { rating: "down", reason: "otro", comment: ` ${"x".repeat(600)} ` });
    const body = JSON.parse(String(vi.mocked(apiFetch).mock.lastCall?.[1]?.body)) as { rating: string; reason: string; comment: string };
    expect(body).toEqual({ rating: "down", reason: "otro", comment: "x".repeat(500) });
  });

  it("surfaces the HTTP status and flags only 503 feedback_unavailable as unavailable", async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(json(503, { detail: "feedback_unavailable" }));
    const unavailable = await sendAnswerFeedback("ans-1", { rating: "up" }).catch((error: unknown) => error);
    expect(unavailable).toBeInstanceOf(AnswerFeedbackError);
    expect(unavailable).toMatchObject({ status: 503, detail: "feedback_unavailable" });
    expect(isAnswerFeedbackUnavailable(unavailable)).toBe(true);

    vi.mocked(apiFetch).mockResolvedValueOnce(json(404, { detail: "Not Found" }));
    const missing = await sendAnswerFeedback("ans-1", { rating: "up" }).catch((error: unknown) => error);
    expect(missing).toMatchObject({ status: 404, detail: "Not Found" });
    expect(isAnswerFeedbackUnavailable(missing)).toBe(false);

    vi.mocked(apiFetch).mockResolvedValueOnce(new Response("<html>bad gateway</html>", { status: 503 }));
    const proxyDown = await sendAnswerFeedback("ans-1", { rating: "up" }).catch((error: unknown) => error);
    expect(proxyDown).toMatchObject({ status: 503, detail: null });
    expect(isAnswerFeedbackUnavailable(proxyDown)).toBe(false);
  });
});
