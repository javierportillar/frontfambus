import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createUserMessage, formatMessageTime, shouldAcceptChatResult } from "@/lib/api/chatView";
import { listConversations, listMessages, sendAnswerFeedback, type ChatMessage } from "@/lib/api/chat";

const { authState } = vi.hoisted(() => ({
  authState: {
    currentTenant: "motoshop",
    user: "admin",
    role: "admin",
    enabledFeatures: ["chat-ia"],
    allowedModules: null,
  },
}));

vi.mock("@/lib/auth/store", () => ({
  // eslint-disable-next-line no-unused-vars
  useAuthStore: Object.assign((selector: (state: typeof authState) => unknown) => selector(authState), { getState: () => authState }),
}));

vi.mock("@/lib/api/chat", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/chat")>("@/lib/api/chat");
  return {
    ...actual,
    listConversations: vi.fn().mockResolvedValue([]),
    listMessages: vi.fn().mockResolvedValue([]),
    createConversation: vi.fn(),
    sendChatMessage: vi.fn(),
    sendAnswerFeedback: vi.fn(),
    archiveConversation: vi.fn(),
  };
});

import ChatPage from "./page";

describe("full-page chat tenant isolation", () => {
  it("rejects a response for another tenant", () => { expect(shouldAcceptChatResult({ tenant_id: "motoshop" }, "masvital")).toBe(false); expect(shouldAcceptChatResult({ tenant_id: "motoshop" }, "motoshop")).toBe(true); });
  it("creates stable user message identity", () => { const message = createUserMessage("ventas", "r1", "motoshop"); expect(message).toMatchObject({ role: "user", content: "ventas", tenant_id: "motoshop", id: "r1" }); expect(message.created_at).toMatch(/T/); });
  it("formats valid message timestamps and handles malformed dates", () => { expect(formatMessageTime("2026-09-15T14:49:00-05:00", "en-US")).toMatch(/2:49/); expect(formatMessageTime("not-a-date")).toBe("—"); });
});

describe("full-page chat answer rating", () => {
  const historyMessage = (overrides: Partial<ChatMessage>): ChatMessage => ({
    id: "m",
    conversation_id: "conv-page",
    role: "assistant",
    content: "",
    created_at: "2026-09-15T10:00:00Z",
    tenant_id: "motoshop",
    status: "complete",
    tools_used: [],
    sources: [],
    freshness: [],
    entity_refs: [],
    attachments: [],
    ...overrides,
  });

  beforeEach(() => {
    vi.mocked(sendAnswerFeedback).mockReset();
  });

  it("shows the rating under answers with an answer_id, preselected from history, and sends a thumbs up", async () => {
    const user = userEvent.setup();
    vi.mocked(listConversations).mockResolvedValue([{
      id: "conv-page",
      tenant_id: "motoshop",
      user_id: "admin",
      title: "Inventario de filtros",
      status: "active",
      created_at: "2026-09-15T10:00:00Z",
      updated_at: "2026-09-15T10:00:00Z",
      last_message_at: "2026-09-15T10:00:00Z",
      message_count: 3,
    }]);
    vi.mocked(listMessages).mockResolvedValue([
      historyMessage({ id: "u1", role: "user", content: "¿Cuántos filtros hay?" }),
      historyMessage({ id: "a1", content: "Hay 40 filtros.", answer_id: "ans-page", feedback: { rating: "down", reason: "dato_incorrecto" } }),
      historyMessage({ id: "a2", content: "Respuesta sin id", answer_id: null }),
    ]);
    vi.mocked(sendAnswerFeedback).mockResolvedValueOnce({ status: "ok", answer_id: "ans-page", rating: "up" });
    render(<ChatPage />);

    await user.click((await screen.findAllByRole("button", { name: "Inventario de filtros" }))[0]!);
    expect(await screen.findByText("Respuesta sin id")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Respuesta útil" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Respuesta no útil" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Respuesta útil" }));
    expect(sendAnswerFeedback).toHaveBeenCalledWith("ans-page", expect.objectContaining({ rating: "up" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Respuesta útil" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByRole("button", { name: "Respuesta no útil" })).toHaveAttribute("aria-pressed", "false");
  });
});
