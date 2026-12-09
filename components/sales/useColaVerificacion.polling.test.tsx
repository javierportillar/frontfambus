import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { clearBankNodeAffinity, type BankJob } from "@/lib/erp/bank";
import { useColaVerificacion, type PedidoVerificacion } from "./useColaVerificacion";

const PEDIDO_A: PedidoVerificacion = {
  clave: "S15-4781",
  codClase: "S15",
  numDocumento: "4781",
  fecha: "2026-12-08",
  valor: 7800,
  referencia: "FVP-4781",
};

const PEDIDO_B: PedidoVerificacion = {
  clave: "S15-4771",
  codClase: "S15",
  numDocumento: "4771",
  fecha: "2026-12-08",
  valor: 3800,
  referencia: "FVP-4771",
};

function Harness({
  onTerminado,
  rerenderEveryMs,
}: {
  onTerminado: (p: PedidoVerificacion, j: BankJob) => void;
  rerenderEveryMs?: number;
}): JSX.Element {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!rerenderEveryMs) return;
    const id = setInterval(() => setTick((n) => n + 1), rerenderEveryMs);
    return () => clearInterval(id);
  }, [rerenderEveryMs]);

  const cola = useColaVerificacion(onTerminado);
  return (
    <div>
      <button type="button" onClick={() => cola.encolar(PEDIDO_A)}>
        iniciarA
      </button>
      <button type="button" onClick={() => cola.encolar(PEDIDO_B)}>
        iniciarB
      </button>
      <span data-testid="estado-a">{cola.sesiones[PEDIDO_A.clave]?.estado ?? "none"}</span>
      <span data-testid="estado-b">{cola.sesiones[PEDIDO_B.clave]?.estado ?? "none"}</span>
    </div>
  );
}

describe("useColaVerificacion con SWR real (sondeo y cache consecutivo)", () => {
  beforeEach(() => {
    clearBankNodeAffinity();
    vi.restoreAllMocks();
  });

  it("completa el sondeo aunque el componente padre re-renderice más rápido que refreshInterval", async () => {
    let polls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/erp/bank/verificaciones" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              job_id: "job-rerender",
              estado: "en_cola",
              expira_en: new Date(Date.now() + 600_000).toISOString(),
              nodo: "masvital-local",
            }),
            { status: 202, headers: { "Content-Type": "application/json", "X-Bank-Node": "masvital-local" } },
          );
        }
        if (url.endsWith("/job-rerender")) {
          polls += 1;
          if (polls === 1) {
            return new Response(
              JSON.stringify({
                job_id: "job-rerender",
                estado: "en_cola",
                expira_en: new Date(Date.now() + 600_000).toISOString(),
              }),
              { status: 200, headers: { "Content-Type": "application/json", "X-Bank-Node": "masvital-local" } },
            );
          }
          return new Response(
            JSON.stringify({
              job_id: "job-rerender",
              estado: "resuelto",
              expira_en: new Date(Date.now() + 600_000).toISOString(),
              duracion_segundos: 1,
              resultado: {
                progreso: { paso: "listo", pct: 100 },
                candidato: {
                  id: "1",
                  valor: "3800.00",
                  pagador_nombre: "DENIS LIZETH",
                  referencia: "0092055984",
                  fecha: "2026-12-08",
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json", "X-Bank-Node": "masvital-local" } },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    );

    const onTerminado = vi.fn();
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <Harness onTerminado={onTerminado} rerenderEveryMs={200} />
      </SWRConfig>,
    );

    fireEvent.click(screen.getByText("iniciarB"));

    await waitFor(
      () => expect(screen.getByTestId("estado-b").textContent).toBe("resuelto"),
      { timeout: 3000 },
    );
    expect(polls).toBeGreaterThanOrEqual(2);
    expect(onTerminado).toHaveBeenCalledTimes(1);
  });

  it("resuelve dos verificaciones consecutivas donde la segunda viene por ok_cache instantáneo", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "/api/erp/bank/verificaciones" && init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as { valor: string };
          const jobId = body.valor === "7800.00" ? "job-1" : "job-2";
          return new Response(
            JSON.stringify({
              job_id: jobId,
              estado: "en_cola",
              expira_en: new Date(Date.now() + 600_000).toISOString(),
              nodo: "masvital-local",
            }),
            { status: 202, headers: { "Content-Type": "application/json", "X-Bank-Node": "masvital-local" } },
          );
        }
        if (url.endsWith("/job-1") || url.endsWith("/job-2")) {
          const isFirst = url.endsWith("/job-1");
          return new Response(
            JSON.stringify({
              job_id: isFirst ? "job-1" : "job-2",
              estado: "resuelto",
              expira_en: new Date(Date.now() + 600_000).toISOString(),
              duracion_segundos: isFirst ? 29 : 1,
              resultado: {
                progreso: { paso: "listo", pct: 100 },
                candidato: {
                  id: isFirst ? "1" : "2",
                  valor: isFirst ? "7800.00" : "3800.00",
                  pagador_nombre: "DENIS LIZETH",
                  referencia: "0092055984",
                  fecha: "2026-12-08",
                },
                diagnostico: {
                  estado: isFirst ? "ok" : "ok_cache",
                  paso_final: isFirst ? "movimientos_leidos" : "movimientos_recientes",
                  duracion_total_ms: isFirst ? 29311 : 0,
                  pasos: isFirst ? [] : [{ paso: "cache_scrape", duracion_ms: 0, estado: "ok" }],
                },
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json", "X-Bank-Node": "masvital-local" } },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    );

    const onTerminado = vi.fn();
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <Harness onTerminado={onTerminado} />
      </SWRConfig>,
    );

    fireEvent.click(screen.getByText("iniciarA"));
    await waitFor(
      () => expect(screen.getByTestId("estado-a").textContent).toBe("resuelto"),
      { timeout: 3000 },
    );

    fireEvent.click(screen.getByText("iniciarB"));
    await waitFor(
      () => expect(screen.getByTestId("estado-b").textContent).toBe("resuelto"),
      { timeout: 3000 },
    );
    expect(onTerminado).toHaveBeenCalledTimes(2);
  });
});
