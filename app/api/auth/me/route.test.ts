// @vitest-environment node

import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MASVITAL_LOCAL_BASE,
  MOTOSHOP_LOCAL_BASE,
  PRIMARY_API_BASE,
} from "@/lib/api/backendFailover";
import { GET } from "./route";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const urls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map(([url]) => String(url));

const request = (headers?: HeadersInit) => new NextRequest("http://localhost/api/auth/me", {
  headers,
});

describe("GET /api/auth/me", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns 401 without a session and does not contact the backend", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(request());

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ detail: "No autenticado" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards the session and tenant without caching the response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ username: "admin" }), {
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(request({
      cookie: "motoshop_token=valid-token; motoshop_tenant=masvital",
      "x-tenant": "motoshop",
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ username: "admin" });
    // La PC del negocio contesta primero: Render ni se consulta.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `${MOTOSHOP_LOCAL_BASE}/api/auth/me`,
      expect.objectContaining({
        cache: "no-store",
        headers: expect.any(Headers),
      }),
    );

    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect((init?.headers as Headers).get("Authorization")).toBe("Bearer valid-token");
    expect((init?.headers as Headers).get("X-Tenant")).toBe("motoshop");
  });

  it("uses the tenant cookie when the request does not provide X-Tenant", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    await GET(request({ cookie: "motoshop_token=valid-token; motoshop_tenant=masvital" }));

    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect((init?.headers as Headers).get("X-Tenant")).toBe("masvital");
  });

  it("preserves an upstream authentication failure after every node rejects it", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => json({ detail: "Token expirado" }, 401));
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(request({ cookie: "motoshop_token=expired-token" }));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ detail: "Token expirado" });
    // Render queda al final del recorrido.
    expect(urls(fetchMock).at(-1)).toBe(`${PRIMARY_API_BASE}/api/auth/me`);
  });

  it("asks the business PC first and does not wait for Render when Render is down", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) =>
      url.startsWith(PRIMARY_API_BASE)
        ? new Response("", { status: 503 })
        : json({ username: "admin", current_tenant: "masvital" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(request({
      cookie: "motoshop_token=valid-token; motoshop_tenant=masvital",
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-backend-source")).toBe("fallback");
    expect(urls(fetchMock)).toEqual([`${MASVITAL_LOCAL_BASE}/api/auth/me`]);
  });

  it("goes on to the other PC when the business PC is down or rejects the token", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith(MASVITAL_LOCAL_BASE)) return json({ detail: "Token inválido o vencido" }, 401);
      if (url.startsWith(MOTOSHOP_LOCAL_BASE)) return json({ username: "admin" });
      return new Response("", { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(request({
      cookie: "motoshop_token=valid-token; motoshop_tenant=masvital",
    }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ username: "admin" });
    expect(urls(fetchMock)).toEqual([
      `${MASVITAL_LOCAL_BASE}/api/auth/me`,
      `${MOTOSHOP_LOCAL_BASE}/api/auth/me`,
    ]);
  });

  it("uses Render when both PCs are off", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith(PRIMARY_API_BASE)) return json({ username: "admin" });
      // Túnel de Cloudflare sin la PC: 530 inmediato.
      return new Response("<html>1033</html>", { status: 530 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(request({
      cookie: "motoshop_token=valid-token; motoshop_tenant=motoshop",
    }));

    expect(response.status).toBe(200);
    expect(response.headers.get("x-backend-source")).toBeNull();
    expect(urls(fetchMock).at(-1)).toBe(`${PRIMARY_API_BASE}/api/auth/me`);
  });

  it("returns 502 when the backend is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network unavailable")));

    const response = await GET(request({ cookie: "motoshop_token=valid-token" }));

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ detail: "No se pudo conectar con el servidor" });
  });
});
