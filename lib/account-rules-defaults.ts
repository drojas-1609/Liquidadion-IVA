/**
 * Tabla PREDETERMINADA para sugerir cuentas en la ficha de proveedores y
 * clientes: actividad de ARCA → cuenta de los planes de cuentas modelo del
 * estudio (doc «Planes de cuentas modelo — aprobados», 19/11/2026).
 *
 * Actividades: Clasificador de Actividades Económicas (CLAE, F.883, RG AFIP
 * 3537/2013), basado en el CLANAE 2010 (CIIU rev. 4). Las reglas usan el
 * prefijo de la división (2 dígitos) o del grupo/clase (3–4 dígitos); gana el
 * prefijo más largo.
 *
 * Cada regla lista cuentas candidatas POR NOMBRE (no por código: el mismo
 * código tiene otra cuenta en cada modelo, p. ej. 5.01.01.02 es «Fletes y
 * acarreos sobre compras» en el A y «Cargas sociales (personal operativo)» en
 * el B). Se usa la primera candidata cuyo nombre sea el comienzo del nombre de
 * una cuenta imputable y activa del cliente (sin tildes ni mayúsculas); si hay
 * varias, la de código menor. Si ninguna existe, la regla no sugiere nada.
 * Las reglas del cliente (ClientAccountRule) tienen prioridad.
 *
 * PROPUESTA PARA REVISIÓN DEL ESTUDIO: no es norma; es un criterio contable
 * por defecto que el estudio aprueba o corrige.
 */

export interface DefaultRule {
    /** Prefijo del código de actividad de ARCA (2 a 6 dígitos). */
    prefix: string;
    /** Descripción del rubro, para la pantalla. */
    label: string;
    /** Nombres (comienzo) de las cuentas candidatas, en orden de preferencia. */
    accounts: string[];
}

/** Cuenta de compras (imputación de las facturas del proveedor) según su actividad. */
export const DEFAULT_PURCHASE_RULES: readonly DefaultRule[] = [
    { prefix: "35", label: "Suministro de electricidad, gas y vapor", accounts: ["Servicios públicos"] },
    { prefix: "36", label: "Captación, depuración y distribución de agua", accounts: ["Servicios públicos"] },
    { prefix: "61", label: "Telecomunicaciones (telefonía, internet)", accounts: ["Servicios públicos"] },
    { prefix: "64", label: "Servicios financieros (bancos y otras entidades)", accounts: ["Gastos y comisiones bancarias"] },
    { prefix: "66", label: "Servicios auxiliares financieros (procesadoras de pago)", accounts: ["Comisiones de tarjetas", "Comisiones de medios de pago", "Gastos y comisiones bancarias"] },
    { prefix: "65", label: "Seguros", accounts: ["Seguros"] },
    { prefix: "68", label: "Servicios inmobiliarios (alquileres)", accounts: ["Alquileres"] },
    { prefix: "77", label: "Alquiler de maquinaria, equipos y bienes", accounts: ["Alquileres"] },
    { prefix: "69", label: "Servicios jurídicos y de contabilidad", accounts: ["Honorarios profesionales"] },
    { prefix: "70", label: "Consultoría de gestión empresarial", accounts: ["Honorarios profesionales"] },
    { prefix: "71", label: "Arquitectura, ingeniería y ensayos técnicos", accounts: ["Honorarios profesionales"] },
    { prefix: "73", label: "Publicidad y estudios de mercado", accounts: ["Publicidad"] },
    { prefix: "49", label: "Transporte terrestre (fletes)", accounts: ["Fletes y acarreos sobre compras", "Fletes sobre ventas", "Gastos varios"] },
    { prefix: "52", label: "Almacenamiento y servicios de apoyo al transporte", accounts: ["Fletes y acarreos sobre compras", "Fletes sobre ventas", "Gastos varios"] },
    { prefix: "53", label: "Correo y mensajería", accounts: ["Fletes sobre ventas", "Gastos varios"] },
    { prefix: "473", label: "Venta al por menor de combustible", accounts: ["Combustibles y lubricantes", "Gastos varios"] },
    { prefix: "452", label: "Mantenimiento y reparación de vehículos", accounts: ["Mantenimiento de equipos y rodados", "Mantenimiento y reparaciones"] },
    { prefix: "95", label: "Reparación de equipos y efectos personales", accounts: ["Mantenimiento y reparaciones"] },
    { prefix: "55", label: "Alojamiento", accounts: ["Viáticos y movilidad", "Gastos varios"] },
    { prefix: "56", label: "Servicios de expendio de comidas y bebidas", accounts: ["Viáticos y movilidad", "Gastos varios"] },
    { prefix: "84", label: "Administración pública (tasas)", accounts: ["Tasas municipales"] },
    { prefix: "46", label: "Comercio al por mayor (mercaderías / insumos)", accounts: ["Mercaderías de reventa", "Materiales e insumos"] },
    { prefix: "47", label: "Comercio al por menor (mercaderías / insumos)", accounts: ["Mercaderías de reventa", "Materiales e insumos"] },
];

/** Contrapartida por defecto según el libro, para cualquier actividad. */
export const DEFAULT_COUNTERPART: Readonly<Record<"SALES" | "PURCHASES", { label: string; accounts: string[] }>> = {
    PURCHASES: { label: "Proveedores", accounts: ["Proveedores"] },
    SALES: { label: "Deudores por ventas", accounts: ["Deudores por ventas"] },
};

const norm = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Primera candidata (por nombre) que exista en el plan; a igual nombre, la de código menor. */
export function resolveCandidate<A extends { code: string; name: string }>(candidates: readonly string[], accounts: readonly A[]): A | null {
    for (const c of candidates) {
        const want = norm(c);
        const hits = accounts.filter((a) => norm(a.name).startsWith(want)).sort((x, y) => x.code.localeCompare(y.code, "es", { numeric: true }));
        if (hits.length > 0) return hits[0];
    }
    return null;
}
