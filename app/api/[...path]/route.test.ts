// @vitest-environment node

import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MASVITAL_LOCAL_BASE,
  MOTOSHOP_LOCAL_BASE,
  PRIMARY_API_BASE,
} from "@/lib/api/backendFailover";
import { GET, PATCH, POST, PUT } from "./route";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? PRIMARY_API_BASE;

describe("Proxy route [...path]", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("forwards conditional request headers (If-None-Match, If-Modified-Since) to backend", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/metrics/sales-summary", {
      headers: {
        "if-none-match": '"v123"',
        "if-modified-since": "Wed, 21 Oct 2026 07:28:00 GMT",
        "x-tenant": "motoshop",
      },
    });

    const res = await GET(req, { params: { path: ["metrics", "sales-summary"] } });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [calledUrl, init] = fetchMock.mock.calls[0] ?? [];
    // Las lecturas con tenant van primero al nodo del negocio; el primario
    // (Render) queda como último recurso.
    expect(calledUrl).toBe(`${MOTOSHOP_LOCAL_BASE}/api/metrics/sales-summary`);
    const headers = init?.headers as Headers;
    expect(headers.get("If-None-Match")).toBe('"v123"');
    expect(headers.get("If-Modified-Since")).toBe("Wed, 21 Oct 2026 07:28:00 GMT");
    expect(headers.get("X-Tenant")).toBe("motoshop");
  });

  it("forwards caching response headers (etag, cache-control, vary) from backend and excludes content-encoding", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ cached: true }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          etag: 'W/"abc-123"',
          "cache-control": "public, max-age=300",
          "content-encoding": "gzip",
          vary: "Accept-Encoding, X-Tenant",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/metrics/inventory", {
      headers: { "x-tenant": "motoshop" },
    });

    const res = await GET(req, { params: { path: ["metrics", "inventory"] } });

    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe('W/"abc-123"');
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("vary")).toBe("Accept-Encoding, X-Tenant");
    // Ensure content-encoding is NOT forwarded to prevent net::ERR_CONTENT_DECODING_FAILED
    expect(res.headers.get("content-encoding")).toBeNull();
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("handles 304 Not Modified from backend with empty body and forwarded headers", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, {
        status: 304,
        statusText: "Not Modified",
        headers: {
          etag: '"same-hash"',
          "cache-control": "public, max-age=300",
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/metrics/sales-summary", {
      headers: {
        "if-none-match": '"same-hash"',
        "x-tenant": "masvital",
      },
    });

    const res = await GET(req, { params: { path: ["metrics", "sales-summary"] } });

    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe('"same-hash"');
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");

    // Empty body
    const body = await res.text();
    expect(body).toBe("");
  });

  it("forwards Idempotency-Key on POST requests", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ created: true }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/expiry/receipts", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "idem-key-999",
      },
      body: JSON.stringify({ item: "test" }),
    });

    const res = await POST(req, { params: { path: ["expiry", "receipts"] } });

    expect(res.status).toBe(201);
    const [, init] = fetchMock.mock.calls[0] ?? [];
    const headers = init?.headers as Headers;
    expect(headers.get("Idempotency-Key")).toBe("idem-key-999");
  });

  it("returns 502 when backend fetch throws an error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Connection refused")));

    const req = new NextRequest("http://localhost/api/test");
    const res = await GET(req, { params: { path: ["test"] } });

    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({ detail: "API no disponible" });
  });

  it("adds nodo and X-Bank-Node to the 202 bank verification response", async () => {
    const expiraEn = new Date(Date.now() + 300_000).toISOString();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          job_id: "job-1",
          estado: "en_cola",
          expira_en: expiraEn,
        }),
        {
          status: 202,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest(
      "http://localhost/api/erp/bank/verificaciones",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ valor: "100000.00" }),
      },
    );

    const res = await POST(req, {
      params: { path: ["erp", "bank", "verificaciones"] },
    });

    expect(res.status).toBe(202);
    expect(res.headers.get("x-bank-node")).toBe("primary");
    await expect(res.json()).resolves.toEqual({
      job_id: "job-1",
      estado: "en_cola",
      expira_en: expiraEn,
      nodo: "primary",
    });
  });

  it("pins a GET with X-Bank-Node to that base and never uses failover", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          job_id: "job-1",
          estado: "ejecutando",
          expira_en: new Date(Date.now() + 300_000).toISOString(),
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest(
      "http://localhost/api/erp/bank/verificaciones/job-1",
      { headers: { "x-bank-node": "motoshop-local", "x-tenant": "motoshop" } },
    );

    const res = await GET(req, {
      params: { path: ["erp", "bank", "verificaciones", "job-1"] },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-bank-node")).toBe("motoshop-local");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${MOTOSHOP_LOCAL_BASE}/api/erp/bank/verificaciones/job-1`,
    );
    expect(fetchMock.mock.calls[0]?.[0]).not.toBe(
      `${PRIMARY_API_BASE}/api/erp/bank/verificaciones/job-1`,
    );
  });

  it("keeps normal failover when X-Bank-Node is unknown", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ job_id: "job-1", estado: "ejecutando" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest(
      "http://localhost/api/erp/bank/verificaciones/job-1",
      { headers: { "x-bank-node": "nodo-desconocido" } },
    );

    await GET(req, {
      params: { path: ["erp", "bank", "verificaciones", "job-1"] },
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${PRIMARY_API_BASE}/api/erp/bank/verificaciones/job-1`,
    );
  });

  it("returns 502 when the pinned node fetch throws", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("Connection refused"));
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest(
      "http://localhost/api/erp/bank/verificaciones/job-1",
      { headers: { "x-bank-node": "motoshop-local", "x-tenant": "motoshop" } },
    );

    const res = await GET(req, {
      params: { path: ["erp", "bank", "verificaciones", "job-1"] },
    });

    expect(res.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${MOTOSHOP_LOCAL_BASE}/api/erp/bank/verificaciones/job-1`,
    );
  });

  it("pinned 502 then a single fallback that never re-queries the pinned base", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("Service Unavailable", { status: 502 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ job_id: "job-1", estado: "ejecutando" }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const pinnedReq = new NextRequest(
      "http://localhost/api/erp/bank/verificaciones/job-1",
      { headers: { "x-bank-node": "motoshop-local", "x-tenant": "motoshop" } },
    );
    const pinnedRes = await GET(pinnedReq, {
      params: { path: ["erp", "bank", "verificaciones", "job-1"] },
    });

    expect(pinnedRes.status).toBe(502);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${MOTOSHOP_LOCAL_BASE}/api/erp/bank/verificaciones/job-1`,
    );

    const fallbackReq = new NextRequest(
      "http://localhost/api/erp/bank/verificaciones/job-1",
      {
        headers: {
          "x-bank-skip-node": "motoshop-local",
          "x-tenant": "motoshop",
        },
      },
    );
    const fallbackRes = await GET(fallbackReq, {
      params: { path: ["erp", "bank", "verificaciones", "job-1"] },
    });

    expect(fallbackRes.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      `${PRIMARY_API_BASE}/api/erp/bank/verificaciones/job-1`,
    );
    expect(fetchMock.mock.calls[1]?.[0]).not.toBe(
      `${MOTOSHOP_LOCAL_BASE}/api/erp/bank/verificaciones/job-1`,
    );
  });

  it("pinned request reports the answering node in x-backend-source", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          job_id: "job-1",
          estado: "ejecutando",
          expira_en: new Date(Date.now() + 300_000).toISOString(),
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest(
      "http://localhost/api/erp/bank/verificaciones/job-1",
      { headers: { "x-bank-node": "motoshop-local", "x-tenant": "motoshop" } },
    );

    const res = await GET(req, {
      params: { path: ["erp", "bank", "verificaciones", "job-1"] },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-backend-source")).toBe("motoshop-local");
  });
});

describe("Proxy route · orden con Render caído", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("una lectura con tenant NO toca el primario si el nodo responde", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/metrics/sales-summary", {
      headers: { "x-tenant": "masvital" },
    });

    await GET(req, { params: { path: ["metrics", "sales-summary"] } });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl] = fetchMock.mock.calls[0] ?? [];
    expect(String(calledUrl)).toContain("masvital-local");
    expect(String(calledUrl)).not.toContain("api.fragloesja.uk");
  });

  it("si el nodo devuelve 5xx, recién ahí cae al cascade (Render incluido)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: "cargando" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/metrics/sales-summary", {
      headers: { "x-tenant": "masvital" },
    });

    const res = await GET(req, { params: { path: ["metrics", "sales-summary"] } });

    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });
});

describe("Proxy route · reintento antes de despertar a Render", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("si el primer intento al nodo da 530, reintenta y no toca el primario", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("<html>530</html>", { status: 530 }))
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/metrics/sales-summary", {
      headers: { "x-tenant": "masvital" },
    });

    const res = await GET(req, { params: { path: ["metrics", "sales-summary"] } });

    expect(res.status).toBe(200);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.every((u) => !u.includes("api.fragloesja.uk"))).toBe(true);
    expect(urls.length).toBe(2);
  });

  it("POST /api/erp/bank/verificaciones con tenant va directo al nodo local sin tocar Render", async () => {
    const expiraEn = new Date(Date.now() + 300_000).toISOString();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          job_id: "job-local-1",
          estado: "en_cola",
          expira_en: expiraEn,
        }),
        {
          status: 202,
          headers: { "content-type": "application/json" },
        },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/erp/bank/verificaciones", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant": "motoshop",
      },
      body: JSON.stringify({ valor: "50000.00" }),
    });

    const res = await POST(req, {
      params: { path: ["erp", "bank", "verificaciones"] },
    });

    expect(res.status).toBe(202);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `${MOTOSHOP_LOCAL_BASE}/api/erp/bank/verificaciones`,
    );
    expect(res.headers.get("x-bank-node")).toBe("motoshop-local");
    await expect(res.json()).resolves.toMatchObject({
      job_id: "job-local-1",
      nodo: "motoshop-local",
    });
  });

  it("POST /api/erp/bank/verificaciones con masvital caido nunca cae a motoshop-local ni a Render", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED"));
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/erp/bank/verificaciones", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant": "masvital",
      },
      body: JSON.stringify({ valor: "44790.00" }),
    });

    const res = await POST(req, {
      params: { path: ["erp", "bank", "verificaciones"] },
    });

    expect(res.status).toBe(503);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.length).toBe(2);
    expect(urls.every((u) => u.includes("masvital-local"))).toBe(true);
    expect(urls.some((u) => u.includes("motoshop-local"))).toBe(false);
    expect(urls.some((u) => u.includes("api.fragloesja.uk"))).toBe(false);
    await expect(res.json()).resolves.toMatchObject({
      detail: { error_codigo: "nodo_no_disponible" },
    });
  });

  it("fija las escrituras de verificación y anulación al nodo del tenant", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ guardado: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const requests = [
      {
        path: ["erp", "bank", "ventas", "S15", "4846", "verificacion"],
        expectedUrl: `${MASVITAL_LOCAL_BASE}/api/erp/bank/ventas/S15/4846/verificacion`,
      },
      {
        path: ["erp", "documents", "S15", "4846", "annulment"],
        expectedUrl: `${MASVITAL_LOCAL_BASE}/api/erp/documents/S15/4846/annulment`,
      },
    ];

    for (const request of requests) {
      const response = await POST(
        new NextRequest(`http://localhost/api/${request.path.join("/")}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-tenant": "masvital" },
          body: JSON.stringify({ motivo: "Prueba de enrutamiento" }),
        }),
        { params: { path: request.path } },
      );
      expect(response.status).toBe(200);
      expect(String(fetchMock.mock.calls.at(-1)?.[0])).toBe(request.expectedUrl);
    }

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every((call) => String(call[0]).includes("masvital-local"))).toBe(true);
  });

  it("fija las altas y ediciones de terceros (Maestros y caja) al nodo del tenant", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ nitter: "1085320887" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const crear = async (path: string[]): Promise<Response> =>
      POST(
        new NextRequest(`http://localhost/api/${path.join("/")}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-tenant": "masvital" },
          body: JSON.stringify({ nitter: "1085320887" }),
        }),
        { params: { path } },
      );

    await crear(["pos", "customers"]);
    await crear(["erp", "terceros"]);
    await PATCH(
      new NextRequest("http://localhost/api/erp/terceros/1085320887", {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-tenant": "masvital" },
        body: JSON.stringify({ telter: "3001234567" }),
      }),
      { params: { path: ["erp", "terceros", "1085320887"] } },
    );

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      `${MASVITAL_LOCAL_BASE}/api/pos/customers`,
      `${MASVITAL_LOCAL_BASE}/api/erp/terceros`,
      `${MASVITAL_LOCAL_BASE}/api/erp/terceros/1085320887`,
    ]);
  });

  it("si la PC del negocio no responde, el alta de tercero no cae en otro ERP", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await POST(
      new NextRequest("http://localhost/api/pos/customers", {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant": "masvital" },
        body: JSON.stringify({ nitter: "1085320887" }),
      }),
      { params: { path: ["pos", "customers"] } },
    );

    expect(res.status).toBe(503);
    expect(fetchMock.mock.calls.every((call) => String(call[0]).includes("masvital-local"))).toBe(true);
    await expect(res.json()).resolves.toMatchObject({
      detail: { code: "nodo_no_disponible", message: expect.stringContaining("tercero") },
    });
  });

  it("las ventas en espera compartidas (guardar, listar, traer) van sólo a la PC del negocio", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ ventas: [], tomadas: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const cabeceras = { "content-type": "application/json", "x-tenant": "masvital" };

    await PUT(
      new NextRequest("http://localhost/api/pos/ventas-abiertas/mias", {
        method: "PUT",
        headers: cabeceras,
        body: JSON.stringify({ ventas: [] }),
      }),
      { params: { path: ["pos", "ventas-abiertas", "mias"] } },
    );
    await GET(
      new NextRequest("http://localhost/api/pos/ventas-abiertas", { headers: cabeceras }),
      { params: { path: ["pos", "ventas-abiertas"] } },
    );
    await POST(
      new NextRequest("http://localhost/api/pos/ventas-abiertas/venta-a/traer", {
        method: "POST",
        headers: cabeceras,
      }),
      { params: { path: ["pos", "ventas-abiertas", "venta-a", "traer"] } },
    );

    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      `${MASVITAL_LOCAL_BASE}/api/pos/ventas-abiertas/mias`,
      `${MASVITAL_LOCAL_BASE}/api/pos/ventas-abiertas`,
      `${MASVITAL_LOCAL_BASE}/api/pos/ventas-abiertas/venta-a/traer`,
    ]);
  });

  it("sin la PC del negocio, la lista de ventas en espera no se pide a la nube", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await GET(
      new NextRequest("http://localhost/api/pos/ventas-abiertas", {
        headers: { "x-tenant": "masvital" },
      }),
      { params: { path: ["pos", "ventas-abiertas"] } },
    );

    expect(res.status).toBe(503);
    expect(fetchMock.mock.calls.every((call) => String(call[0]).includes("masvital-local"))).toBe(true);
    await expect(res.json()).resolves.toMatchObject({
      detail: { code: "ventas_abiertas_sin_nodo" },
    });
  });
});


describe("Proxy route · corte del nodo del negocio", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("una lectura de MasVital con su PC caída nunca devuelve los datos de la PC de MotoShop", async () => {
    // Reproduce el 2026-12-12: masvital-local parpadea, Render está parkeado y
    // la PC de MotoShop responde con la guarda de nodo (antes: 200 con SU base).
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const destino = String(url);
      if (destino.startsWith(MASVITAL_LOCAL_BASE)) {
        return new Response("<html>530</html>", { status: 530, headers: { "content-type": "text/html" } });
      }
      if (destino.startsWith(MOTOSHOP_LOCAL_BASE)) {
        return new Response(
          JSON.stringify({
            detail: { code: "tenant_no_servido", message: "Esta PC tiene la base de 'motoshop'", retryable: true },
          }),
          { status: 503, headers: { "content-type": "application/json" } },
        );
      }
      if (destino.startsWith(API_BASE)) {
        return new Response("<html>parked</html>", { status: 503, headers: { "content-type": "text/html" } });
      }
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/pos/sales?fecha=2026-12-12", {
      headers: { "x-tenant": "masvital" },
    });

    const res = await GET(req, { params: { path: ["pos", "sales"] } });

    expect(res.status).toBe(503);
    const cuerpo = await res.json();
    expect(cuerpo.detail.code).toBe("tenant_no_servido");
    expect(res.headers.get("x-backend-source")).toBe("motoshop-local");
  });
});

describe("Proxy route · descarga de reportes del asistente", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const ruta = ["reports", "download", "rep_262a8601677d"];

  function respuestaPorNodo(tieneArchivo: string, otros: number = 404) {
    return vi.fn<typeof fetch>(async (url) => {
      if (String(url).startsWith(tieneArchivo)) {
        return new Response(new Uint8Array([80, 75, 3, 4]), {
          status: 200,
          headers: {
            "content-type": XLSX,
            "content-disposition": 'attachment; filename="proveedores.xlsx"',
          },
        });
      }
      return new Response(JSON.stringify({ detail: "Reporte no encontrado o expirado" }), {
        status: otros,
        headers: { "content-type": "application/json" },
      });
    });
  }

  it("si la PC del negocio no tiene el archivo, lo busca en el primario (donde respondió el chat)", async () => {
    const fetchMock = respuestaPorNodo(API_BASE);
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/reports/download/rep_262a8601677d", {
      headers: { cookie: "motoshop_token=t; motoshop_tenant=motoshop" },
    });
    const res = await GET(req, { params: { path: ruta } });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(XLSX);
    expect(res.headers.get("content-disposition")).toContain("proveedores.xlsx");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([80, 75, 3, 4]));
    const llamadas = fetchMock.mock.calls.map(([url]) => String(url));
    expect(llamadas[0]).toBe(`${MOTOSHOP_LOCAL_BASE}/api/reports/download/rep_262a8601677d`);
    expect(llamadas[1]).toBe(`${API_BASE}/api/reports/download/rep_262a8601677d`);
    const init = fetchMock.mock.calls[1]?.[1] as RequestInit | undefined;
    expect((init?.headers as Headers).get("Authorization")).toBe("Bearer t");
  });

  it("si la PC del negocio tiene el archivo, no despierta al primario", async () => {
    const fetchMock = respuestaPorNodo(MOTOSHOP_LOCAL_BASE);
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/reports/download/rep_262a8601677d", {
      headers: { "x-tenant": "motoshop" },
    });
    const res = await GET(req, { params: { path: ruta } });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.headers.get("x-backend-source")).toBe("motoshop-local");
  });

  it("un 401 del nodo que tiene el archivo es definitivo", async () => {
    const fetchMock = respuestaPorNodo("https://ninguno.invalid", 401);
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/reports/download/rep_262a8601677d", {
      headers: { "x-tenant": "masvital" },
    });
    const res = await GET(req, { params: { path: ruta } });

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(MASVITAL_LOCAL_BASE);
  });

  it("si ningún nodo lo tiene devuelve 404 tras probarlos todos", async () => {
    const fetchMock = respuestaPorNodo("https://ninguno.invalid");
    vi.stubGlobal("fetch", fetchMock);

    const req = new NextRequest("http://localhost/api/reports/download/rep_262a8601677d", {
      headers: { "x-tenant": "motoshop" },
    });
    const res = await GET(req, { params: { path: ruta } });

    expect(res.status).toBe(404);
    const probados = new Set(fetchMock.mock.calls.map(([url]) => new URL(String(url)).origin));
    expect(probados.has(new URL(MOTOSHOP_LOCAL_BASE).origin)).toBe(true);
    expect(probados.has(new URL(API_BASE).origin)).toBe(true);
  });
});

describe("Proxy route · ventas cobradas que no llegaron a SgHermes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const cabeceras = { "content-type": "application/json", "x-tenant": "masvital" };
  const pedir = (ruta: string[], method: "GET" | "PUT" | "POST") =>
    ({ GET, PUT, POST })[method](
      new NextRequest(`http://localhost/api/${ruta.join("/")}`, {
        method,
        headers: cabeceras,
        ...(method === "GET" ? {} : { body: "{}" }),
      }),
      { params: { path: ruta } },
    );
  const PENDIENTES = ["pos", "ventas-pendientes"];

  it("con la PC del negocio caída, la lista y la copia las atiende otro nodo", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url) =>
      String(url).startsWith(MASVITAL_LOCAL_BASE)
        ? new Response("<html>502</html>", { status: 502 })
        : new Response('{"ventas":[]}', { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    expect((await pedir(PENDIENTES, "GET")).status).toBe(200);
    expect((await pedir([...PENDIENTES, "mias"], "PUT")).status).toBe(200);
    expect(fetchMock.mock.calls.map((c) => String(c[0]).split("/api/")[0])).toEqual([
      MASVITAL_LOCAL_BASE,
      MOTOSHOP_LOCAL_BASE,
      MASVITAL_LOCAL_BASE,
      MOTOSHOP_LOCAL_BASE,
    ]);
  });

  it("un nodo que aún no conoce la ruta no corta la búsqueda", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url) =>
        String(url).startsWith(MASVITAL_LOCAL_BASE)
          ? new Response('{"detail":"Not Found"}', { status: 404 })
          : new Response('{"ventas":[]}', { status: 200 }),
      ),
    );

    expect((await pedir(PENDIENTES, "GET")).status).toBe(200);
  });

  it("facturarla y saber si ya entró sólo se pide a la PC del negocio", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);

    for (const accion of [["estado"], ["venta-a", "enviar"]]) {
      expect((await pedir([...PENDIENTES, ...accion], "POST")).status).toBe(503);
    }

    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual([
      `${MASVITAL_LOCAL_BASE}/api/pos/ventas-pendientes/estado`,
      `${MASVITAL_LOCAL_BASE}/api/pos/ventas-pendientes/venta-a/enviar`,
    ]);
  });

  it.each([[["pos", "sales"]], [[...PENDIENTES, "venta-a", "enviar"]]])(
    "espera a SgHermes más de 8 s antes de dar la venta por perdida (%s)",
    async (ruta) => {
      vi.useFakeTimers();
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(
          (_url, init) =>
            new Promise((listo, falla) => {
              setTimeout(() => listo(new Response('{"success":true}', { status: 201 })), 20_000);
              init?.signal?.addEventListener("abort", () => falla(new Error("abort")));
            }),
        ),
      );

      const respuesta = pedir(ruta, "POST");
      await vi.advanceTimersByTimeAsync(20_000);

      expect((await respuesta).status).toBe(201);
    },
  );
});
