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

// Payload {"sub":"admin","role":"admin"}; la firma no importa acá.
const ACCESS = "x.eyJzdWIiOiJhZG1pbiIsInJvbGUiOiJhZG1pbiJ9.y";

const request = (cookie?: string) =>
  new NextRequest("http://localhost/api/auth/login", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify({ username: "admin", password: "secreta" }),
  });

const urls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map(([url]) => String(url));

describe("POST /api/auth/login", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("logs in on the business PC without waiting for Render", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      json({ access_token: ACCESS, refresh_token: "r" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request("motoshop_tenant=masvital"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ role: "admin", message: "Login exitoso" });
    expect(urls(fetchMock)).toEqual([`${MASVITAL_LOCAL_BASE}/api/auth/login`]);
    expect(response.cookies.get("motoshop_token")?.value).toBe(ACCESS);
    expect(response.cookies.get("motoshop_refresh")?.value).toBe("r");
  });

  it("starts with the MotoShop PC when no business was chosen yet", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      json({ access_token: ACCESS, refresh_token: "r" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await POST(request());

    expect(urls(fetchMock)).toEqual([`${MOTOSHOP_LOCAL_BASE}/api/auth/login`]);
  });

  it("wrong credentials on a PC are final: no other node is asked", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      json({ detail: "Credenciales incorrectas" }, 401),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request("motoshop_tenant=motoshop"));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ detail: "Credenciales incorrectas" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("goes on to the other PC when the business PC does not answer", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.startsWith(MASVITAL_LOCAL_BASE)) throw new Error("timeout");
      if (url.startsWith(MOTOSHOP_LOCAL_BASE)) return json({ access_token: ACCESS, refresh_token: "r" });
      return new Response("", { status: 503 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request("motoshop_tenant=masvital"));

    expect(response.status).toBe(200);
    expect(urls(fetchMock)).toEqual([
      `${MASVITAL_LOCAL_BASE}/api/auth/login`,
      `${MOTOSHOP_LOCAL_BASE}/api/auth/login`,
    ]);
  });

  it("uses Render when both PCs are off", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) =>
      url.startsWith(PRIMARY_API_BASE)
        ? json({ access_token: ACCESS, refresh_token: "r" })
        : new Response("<html>1033</html>", { status: 530 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(request("motoshop_tenant=motoshop"));

    expect(response.status).toBe(200);
    expect(urls(fetchMock).at(-1)).toBe(`${PRIMARY_API_BASE}/api/auth/login`);
  });

  it("answers 503 when no node can log in", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => new Response("", { status: 503 })),
    );

    const response = await POST(request());

    expect(response.status).toBe(503);
  });
});
