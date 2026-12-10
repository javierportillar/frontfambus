import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { BankCandidato } from "@/lib/erp/bank";
import type { EstadoSesion } from "./useColaVerificacion";
import { BankVerifyModal } from "./BankVerifyModal";

const CANDIDATO: BankCandidato = {
  id: "cand-1",
  valor: "42000.00",
  pagadorNombre: "LEDER ARMA",
  referencia: "0092405445",
  fecha: "2026-10-24",
};

type Props = Partial<React.ComponentProps<typeof BankVerifyModal>>;

function montar(props: Props = {}) {
  return render(
    <BankVerifyModal
      open
      onClose={() => undefined}
      valor={42000}
      fecha="2026-10-24"
      referencia="FVP-3679"
      posicion={null}
      total={0}
      onVerificar={() => undefined}
      {...props}
    />,
  );
}

describe("BankVerifyModal", () => {
  it("sin pedido todavía, ofrece iniciar la consulta", () => {
    const onVerificar = vi.fn();
    montar({ onVerificar });

    fireEvent.click(screen.getByRole("button", { name: /verificar en el banco/i }));

    expect(onVerificar).toHaveBeenCalledTimes(1);
  });

  it("en cola avisa que arranca sola y no deja disparar otra", () => {
    const sesion: EstadoSesion = { estado: "en_cola", jobId: null };
    const onVerificar = vi.fn();
    montar({ sesion, posicion: 2, total: 2, onVerificar });

    const aviso = screen.getByTestId("bank-verify-en-cola");
    expect(aviso.textContent).toContain("Posición 2 de 2");
    const boton = screen.getByRole("button", { name: /en cola/i });
    expect((boton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(boton);
    expect(onVerificar).not.toHaveBeenCalled();
  });

  it("muestra la etapa y el porcentaje que publica el nodo", () => {
    const sesion: EstadoSesion = {
      estado: "consultando",
      jobId: "job-1",
      paso: "cuenta_abierta",
      pct: 55,
    };
    montar({ sesion, posicion: 1, total: 1 });

    const progreso = screen.getByTestId("bank-verify-progreso");
    expect(progreso.textContent).toContain("Cuenta encontrada");
    expect(progreso.textContent).toContain("55%");
    // Las etapas anteriores quedan marcadas como cumplidas.
    expect(progreso.textContent).toContain("✓ Sesión del banco iniciada");
  });

  it("con el pago encontrado muestra pagador, valor y referencia", () => {
    const sesion: EstadoSesion = {
      estado: "resuelto",
      jobId: "job-1",
      pct: 100,
      candidato: CANDIDATO,
    };
    montar({ sesion, posicion: 1, total: 1 });

    const bloque = screen.getByTestId("bank-verify-confirmation");
    expect(bloque.textContent).toContain("LEDER ARMA");
    expect(bloque.textContent).toContain("0092405445");
    expect(bloque.textContent).toContain("42.000");
  });

  it("sin coincidencia nombra el valor y el día consultado", () => {
    const sesion: EstadoSesion = {
      estado: "sin_coincidencia",
      jobId: "job-1",
      pct: 100,
    };
    montar({ sesion, posicion: null, total: 0 });

    const aviso = screen.getByRole("status");
    expect(aviso.textContent).toContain("42.000");
    expect(aviso.textContent).toMatch(/24 de octubre/i);
  });

  it("un fallo muestra el mensaje estable del nodo", () => {
    const sesion: EstadoSesion = {
      estado: "fallido",
      jobId: null,
      error: "La PC del banco no está en línea.",
    };
    montar({ sesion, posicion: null, total: 0 });

    expect(screen.getByRole("alert").textContent).toContain(
      "La PC del banco no está en línea.",
    );
  });

  it("cerrado no renderiza nada", () => {
    montar({ open: false });
    expect(screen.queryByTestId("bank-verify-modal")).toBeNull();
  });

  it("permite desplegar el diagnóstico técnico del PC cuando un fallo trae traza", () => {
    const sesion: EstadoSesion = {
      estado: "fallido",
      jobId: "job-diag",
      error: "El portal de Bancolombia no respondió a tiempo.",
      diagnostico: {
        job_id: "job-diag",
        estado: "fallido",
        paso_final: "enviar_login",
        duracion_total_ms: 31200,
        error_codigo: "portal_no_disponible",
        error_tipo: "TimeoutError",
        error_detalle: "Timeout 30000ms exceeded waiting for button",
        dom_snapshot: {
          url_path: "/autenticacion",
          title: "Bancolombia",
          botones: [{ text: "Iniciar sesión", visible: true, disabled: true }],
        },
        pasos: [{ paso: "escribiendo_credenciales", duracion_ms: 1100, estado: "ok" }],
      },
    };
    montar({ sesion, posicion: null, total: 0 });

    fireEvent.click(screen.getByTestId("bank-diagnostico-toggle"));
    const panel = screen.getByTestId("bank-diagnostico-panel");
    expect(panel.textContent).toContain("enviar_login");
    expect(panel.textContent).toContain("TimeoutError");
    expect(panel.textContent).toContain("Iniciar sesión");
    expect(panel.textContent).toContain("disabled");
  });

  it("en otro dispositivo muestra la verificación y duración guardadas en Supabase aunque no haya sesión local", () => {
    montar({
      verificada: {
        cod_clase: "S15",
        num_documento: "4771",
        fecha_venta: "2026-12-08",
        valor: "3800.00",
        estado: "verificado",
        pagador: "DENIS LIZETH",
        referencia: "0092055984",
        fecha_movimiento: "2026-12-08",
        job_id: "job-db",
        verificado_por: "admin",
        verificado_at: "2026-12-09T15:10:52Z",
        duracion_segundos: 7,
      },
    });

    const bloque = screen.getByTestId("bank-verify-confirmation");
    expect(bloque.textContent).toContain("DENIS LIZETH");
    expect(bloque.textContent).toContain("3.800");
    expect(screen.getByTestId("bank-verify-duracion").textContent).toContain("7 s");
    expect(screen.getByRole("button", { name: /verificar de nuevo/i })).toBeDefined();
  });

  it("muestra intentos_previos y falloPrevio dentro del diagnóstico incluso tras resolver y no cierra al clic fuera mientras corre", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <BankVerifyModal
        open={true}
        onClose={onClose}
        valor={9800}
        fecha="2026-12-09"
        referencia="FVP-4805"
        posicion={1}
        total={1}
        onVerificar={vi.fn()}
        sesion={{
          estado: "consultando",
          jobId: "job-1",
          paso: "reintentando_portal",
          pct: 15,
        }}
      />,
    );

    const modalOverlay = screen.getByTestId("bank-verify-modal").parentElement!;
    fireEvent.click(modalOverlay);
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <BankVerifyModal
        open={true}
        onClose={onClose}
        valor={9800}
        fecha="2026-12-09"
        referencia="FVP-4805"
        posicion={null}
        total={0}
        onVerificar={vi.fn()}
        sesion={{
          estado: "resuelto",
          jobId: "job-1",
          duracionSegundos: 124,
          candidato: {
            id: "c1",
            valor: "9800.00",
            pagadorNombre: "LAURA CAMILA MONCAYO M",
            referencia: "0092055984",
            fecha: "2026-12-09",
          },
          diagnostico: {
            estado: "ok",
            paso_final: "movimientos_leidos",
            duracion_total_ms: 29765,
            intentos_previos: [
              {
                estado: "reintentado",
                paso_final: "enviar_login",
                duracion_total_ms: 59000,
                error_codigo: "portal_no_disponible",
                error_detalle: "Timeout 30000ms",
              },
            ],
          },
          ultimoFallo: {
            error: "El portal de Bancolombia no respondió a tiempo.",
            duracionSegundos: 61,
          },
        }}
      />,
    );

    fireEvent.click(screen.getByTestId("bank-diagnostico-toggle"));
    const panel = screen.getByTestId("bank-diagnostico-panel");
    expect(panel.textContent).toContain("Reintentos automáticos previos en esta consulta (1)");
    expect(panel.textContent).toContain("enviar_login");
    expect(panel.textContent).toContain("portal_no_disponible");
    expect(panel.textContent).toContain("Intento anterior fallido antes de reintentar");
  });
});
