// @vitest-environment node

import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MASVITAL_LOCAL_BASE,
  MOTOSHOP_LOCAL_BASE,
  PRIMARY_API_BASE,
} from "@/lib/api/backendFailover";
import { POST } from "./route";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const renovado = () => json({ access_token: "acceso-nuevo", refresh_token: "refresh-nuevo" });

const request = (cookie?: string) =>
  new NextRequest("http://localhost/api/auth/refresh", {
    method: "POST",
    headers: cookie ? { cookie } : {},
  });

const urls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map(([url]) => String(url));

describe("POST /api/auth/refresh", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns 401 without a refresh token and does not contact the backend", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request());

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("renews on the business PC and rewrites both cookies", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => renovado());
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request("motoshop_refresh=vigente; motoshop_tenant=masvital"));

    expect(response.status).toBe(200);
    expect(urls(fetchMock)).toEqual([`${MASVITAL_LOCAL_BASE}/api/auth/refresh`]);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ token: "vigente" }));
    expect(response.cookies.get("motoshop_token")?.value).toBe("acceso-nuevo");
    expect(response.cookies.get("motoshop_refresh")?.value).toBe("refresh-nuevo");
  });

  // 502: la PC está prendida pero su API no responde (MasVital, 2026-12-21).
  // 530: la PC está apagada y el túnel de Cloudflare contesta por ella.
  it.each([
    ["masvital", 502, MASVITAL_LOCAL_BASE, MOTOSHOP_LOCAL_BASE],
    ["masvital", 530, MASVITAL_LOCAL_BASE, MOTOSHOP_LOCAL_BASE],
    ["motoshop", 502, MOTOSHOP_LOCAL_BASE, MASVITAL_LOCAL_BASE],
    ["motoshop", 530, MOTOSHOP_LOCAL_BASE, MASVITAL_LOCAL_BASE],
  ])("keeps the %s session when its PC answers %i", async (tenant, status, propia, otra) => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) =>
      url.startsWith(propia) ? new Response(`error code: ${status}`, { status }) : renovado(),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request(`motoshop_refresh=vigente; motoshop_tenant=${tenant}`));

    expect(response.status).toBe(200);
    expect(response.cookies.get("motoshop_token")?.value).toBe("acceso-nuevo");
    expect(urls(fetchMock)).toEqual([
      `${propia}/api/auth/refresh`,
      `${otra}/api/auth/refresh`,
    ]);
  });

  it("uses Render when both PCs are off", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) =>
      url.startsWith(PRIMARY_API_BASE)
        ? renovado()
        : new Response("error code: 1033", { status: 530 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request("motoshop_refresh=vigente; motoshop_tenant=masvital"));

    expect(response.status).toBe(200);
    expect(urls(fetchMock).at(-1)).toBe(`${PRIMARY_API_BASE}/api/auth/refresh`);
  });

  it("asks another node when the business PC rejects or does not answer", async () => {
    for (const falla of [
      () => json({ detail: "Refresh token inválido o vencido" }, 401),
      () => {
        throw new Error("timeout");
      },
    ]) {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockImplementation(async (url: string) =>
          url.startsWith(MASVITAL_LOCAL_BASE) ? falla() : renovado(),
        ),
      );

      const response = await POST(request("motoshop_refresh=vigente; motoshop_tenant=masvital"));

      expect(response.status).toBe(200);
    }
  });

  it("closes the session when every node rejects the refresh token", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      json({ detail: "Refresh token inválido o vencido" }, 401),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request("motoshop_refresh=vencido; motoshop_tenant=masvital"));

    expect(response.status).toBe(401);
    expect(response.cookies.get("motoshop_token")).toBeUndefined();
    expect(urls(fetchMock).at(-1)).toBe(`${PRIMARY_API_BASE}/api/auth/refresh`);
  });

  it("returns 502 when no node answers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("sin red")));

    const response = await POST(request("motoshop_refresh=vigente"));

    expect(response.status).toBe(502);
  });
});
