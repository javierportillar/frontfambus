/**
 * Tipos de documento del tercero como los guarda SgHermes en `terceros.tipnit`:
 * el código DIAN ("13" cédula, "31" NIT…), no una letra. El formulario web
 * mandaba "C"/"N"; esas letras se siguen leyendo y se traducen.
 */

export const TIPNIT_CEDULA = "13";
export const TIPNIT_NIT = "31";
export const TIPNIT_CEDULA_EXTRANJERIA = "22";

export type TipoDocumento =
  | typeof TIPNIT_CEDULA
  | typeof TIPNIT_NIT
  | typeof TIPNIT_CEDULA_EXTRANJERIA;

export const TIPOS_DOCUMENTO: ReadonlyArray<{
  value: TipoDocumento;
  label: string;
  corto: string;
}> = [
  { value: TIPNIT_CEDULA, label: "Cédula de ciudadanía", corto: "CC" },
  { value: TIPNIT_NIT, label: "NIT (con dígito de verificación)", corto: "NIT" },
  { value: TIPNIT_CEDULA_EXTRANJERIA, label: "Cédula de extranjería", corto: "CE" },
];

const LETRAS_ANTIGUAS: Record<string, TipoDocumento> = {
  N: TIPNIT_NIT,
  C: TIPNIT_CEDULA,
};

/** Código DIAN del tipo de documento; lo desconocido queda como cédula. */
export function normalizarTipnit(valor: string | null | undefined): TipoDocumento {
  const texto = (valor ?? "").trim().toUpperCase();
  const antiguo = LETRAS_ANTIGUAS[texto];
  if (antiguo) return antiguo;
  const conocido = TIPOS_DOCUMENTO.find((tipo) => tipo.value === texto);
  return conocido ? conocido.value : TIPNIT_CEDULA;
}

/** El NIT lleva dígito de verificación; la cédula no. */
export function esNit(tipnit: string | null | undefined): boolean {
  return normalizarTipnit(tipnit) === TIPNIT_NIT;
}

/** "CC", "NIT", "CE" para mostrar junto al número. */
export function etiquetaTipnit(tipnit: string | null | undefined): string {
  const codigo = normalizarTipnit(tipnit);
  return TIPOS_DOCUMENTO.find((tipo) => tipo.value === codigo)?.corto ?? "Doc.";
}
