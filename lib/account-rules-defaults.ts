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
 * el B). Se usa la primera candidata que exista en el plan del cliente (cuentas
 * imputables y activas, sin tildes ni mayúsculas): primero por nombre EXACTO y,
 * si no hay, por comienzo del nombre (la de código menor). Así «Tasas
 * municipales» va al gasto 5.03.01.09 y no al pasivo «Tasas municipales a
 * pagar» (2.04.04.01), que también empieza igual y tiene código menor.
 * Si ninguna existe, la regla no sugiere nada.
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

/** Costo del servicio que el cliente revende o contrata a terceros (plan de servicios). */
export const SUBCONTRACT_ACCOUNT = "Subcontratación de servicios";
const THIRD_PARTY = [SUBCONTRACT_ACCOUNT, "Gastos varios"];
/** Proveedor que produce bienes: lo que vende es insumo o mercadería del cliente. */
const GOODS_INPUTS = ["Materiales e insumos", "Mercaderías de reventa"];
const divisions = (from: number, to: number, label: string, skip: number[] = []): DefaultRule[] =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((d) => !skip.includes(d)).map((d) => ({ prefix: String(d).padStart(2, "0"), label, accounts: GOODS_INPUTS }));
const TRANSPORT = ["Fletes y acarreos sobre compras", SUBCONTRACT_ACCOUNT, "Fletes sobre ventas", "Gastos varios"];

/** Cuenta de compras (imputación de las facturas del proveedor) según su actividad. */
export const DEFAULT_PURCHASE_RULES: readonly DefaultRule[] = [
    { prefix: "35", label: "Suministro de electricidad, gas y vapor", accounts: ["Servicios públicos"] },
    { prefix: "36", label: "Captación, depuración y distribución de agua", accounts: ["Servicios públicos"] },
    { prefix: "61", label: "Telecomunicaciones (telefonía, internet)", accounts: ["Servicios públicos"] },
    { prefix: "64", label: "Servicios financieros (bancos y otras entidades)", accounts: ["Gastos y comisiones bancarias"] },
    { prefix: "66", label: "Servicios auxiliares financieros (procesadoras de pago)", accounts: ["Comisiones de tarjetas", "Comisiones de medios de pago", "Gastos y comisiones bancarias"] },
    { prefix: "65", label: "Seguros", accounts: ["Seguros"] },
    // Tres dígitos a propósito: le gana al comercio (46/47) aunque ARCA la informe como secundaria.
    { prefix: "651", label: "Aseguradoras", accounts: ["Seguros"] },
    { prefix: "68", label: "Servicios inmobiliarios (alquileres)", accounts: ["Alquileres"] },
    { prefix: "77", label: "Alquiler de maquinaria, equipos y bienes", accounts: ["Alquileres"] },
    { prefix: "69", label: "Servicios jurídicos y de contabilidad", accounts: ["Honorarios profesionales"] },
    { prefix: "70", label: "Consultoría de gestión empresarial", accounts: ["Honorarios profesionales"] },
    { prefix: "71", label: "Arquitectura, ingeniería y ensayos técnicos", accounts: ["Honorarios profesionales"] },
    { prefix: "73", label: "Publicidad y estudios de mercado", accounts: ["Publicidad"] },
    { prefix: "49", label: "Transporte terrestre (pasajeros y fletes)", accounts: TRANSPORT },
    { prefix: "50", label: "Transporte por agua", accounts: TRANSPORT },
    { prefix: "51", label: "Transporte aéreo", accounts: TRANSPORT },
    { prefix: "52", label: "Almacenamiento y servicios de apoyo al transporte", accounts: TRANSPORT },
    { prefix: "53", label: "Correo y mensajería", accounts: ["Fletes sobre ventas", "Gastos varios"] },
    { prefix: "473", label: "Venta al por menor de combustible", accounts: ["Combustibles y lubricantes", "Gastos varios"] },
    { prefix: "452", label: "Mantenimiento y reparación de vehículos", accounts: ["Mantenimiento de equipos y rodados", "Mantenimiento y reparaciones"] },
    { prefix: "95", label: "Reparación de equipos y efectos personales", accounts: ["Mantenimiento y reparaciones"] },
    { prefix: "55", label: "Alojamiento", accounts: ["Viáticos y movilidad", "Gastos varios"] },
    { prefix: "56", label: "Servicios de expendio de comidas y bebidas", accounts: ["Viáticos y movilidad", "Gastos varios"] },
    // Resto de los servicios: sin regla caían en la cuenta general de mercaderías o insumos.
    { prefix: "33", label: "Reparación e instalación de maquinaria y equipos", accounts: ["Mantenimiento de equipos y rodados", "Mantenimiento y reparaciones"] },
    { prefix: "37", label: "Servicios de cloacas", accounts: ["Servicios públicos"] },
    { prefix: "38", label: "Recolección y tratamiento de residuos", accounts: THIRD_PARTY },
    { prefix: "39", label: "Descontaminación y gestión de residuos", accounts: THIRD_PARTY },
    { prefix: "58", label: "Edición", accounts: THIRD_PARTY },
    { prefix: "59", label: "Cine, video y sonido", accounts: THIRD_PARTY },
    { prefix: "60", label: "Radio y televisión", accounts: ["Publicidad"] },
    { prefix: "6022", label: "Televisión por suscripción", accounts: ["Servicios públicos"] },
    { prefix: "62", label: "Servicios de informática", accounts: ["Honorarios profesionales"] },
    { prefix: "63", label: "Procesamiento de datos y servicios de información", accounts: THIRD_PARTY },
    { prefix: "72", label: "Investigación y desarrollo", accounts: ["Honorarios profesionales"] },
    { prefix: "74", label: "Otros servicios profesionales y técnicos", accounts: ["Honorarios profesionales"] },
    { prefix: "75", label: "Servicios veterinarios", accounts: ["Honorarios profesionales"] },
    { prefix: "78", label: "Provisión de personal", accounts: THIRD_PARTY },
    { prefix: "79", label: "Agencias de viajes y servicios turísticos", accounts: THIRD_PARTY },
    { prefix: "80", label: "Seguridad", accounts: THIRD_PARTY },
    { prefix: "81", label: "Limpieza y servicios a edificios", accounts: THIRD_PARTY },
    { prefix: "82", label: "Servicios administrativos y de apoyo a empresas", accounts: THIRD_PARTY },
    { prefix: "85", label: "Enseñanza", accounts: THIRD_PARTY },
    { prefix: "86", label: "Salud", accounts: THIRD_PARTY },
    { prefix: "87", label: "Atención a personas con alojamiento", accounts: THIRD_PARTY },
    { prefix: "88", label: "Servicios sociales sin alojamiento", accounts: THIRD_PARTY },
    { prefix: "90", label: "Servicios artísticos y espectáculos", accounts: THIRD_PARTY },
    { prefix: "91", label: "Bibliotecas, museos y parques", accounts: THIRD_PARTY },
    { prefix: "92", label: "Juegos de azar", accounts: THIRD_PARTY },
    { prefix: "93", label: "Deporte y esparcimiento", accounts: THIRD_PARTY },
    { prefix: "94", label: "Asociaciones y cámaras (cuotas)", accounts: ["Gastos varios"] },
    { prefix: "96", label: "Servicios personales", accounts: THIRD_PARTY },
    { prefix: "84", label: "Administración pública (tasas)", accounts: ["Tasas municipales"] },
    // Productores de bienes: si su actividad principal es esta, manda sobre una secundaria de servicios (p. ej. una heladería que fabrica y expende).
    // Maquinaria y vehículos (28 a 30) quedan sin regla: suelen ser bienes de uso.
    ...divisions(1, 3, "Agro, ganadería, silvicultura y pesca (insumos)"),
    ...divisions(5, 9, "Minería (insumos)"),
    ...divisions(10, 32, "Industria manufacturera (insumos y mercaderías)", [28, 29, 30]),
    { prefix: "46", label: "Comercio al por mayor (mercaderías / insumos)", accounts: ["Mercaderías de reventa", "Materiales e insumos"] },
    { prefix: "47", label: "Comercio al por menor (mercaderías / insumos)", accounts: ["Mercaderías de reventa", "Materiales e insumos"] },
];

/** Contrapartida por defecto según el libro, para cualquier actividad. */
export const DEFAULT_COUNTERPART: Readonly<Record<"SALES" | "PURCHASES", { label: string; accounts: string[] }>> = {
    PURCHASES: { label: "Proveedores", accounts: ["Proveedores"] },
    SALES: { label: "Deudores por ventas", accounts: ["Deudores por ventas"] },
};

const norm = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

const byCode = (x: { code: string }, y: { code: string }) => x.code.localeCompare(y.code, "es", { numeric: true });

/**
 * Primera candidata (por nombre) que exista en el plan: gana el nombre exacto;
 * si no hay, el que empieza con la candidata. A igual criterio, la de código menor.
 */
export function resolveCandidate<A extends { code: string; name: string }>(candidates: readonly string[], accounts: readonly A[]): A | null {
    for (const c of candidates) {
        const want = norm(c);
        const exact = accounts.filter((a) => norm(a.name) === want).sort(byCode);
        if (exact.length > 0) return exact[0];
        const prefix = accounts.filter((a) => norm(a.name).startsWith(want)).sort(byCode);
        if (prefix.length > 0) return prefix[0];
    }
    return null;
}
