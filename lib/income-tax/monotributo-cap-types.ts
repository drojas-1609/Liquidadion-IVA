/** Qué le vende al cliente un proveedor monotributista. Sin elección, la app decide por la cantidad de facturas y la ficha. */
export const CAP_CHOICE = { GOODS: "Bienes", SERVICES: "Servicios o alquileres", NONE: "Sin tope: no es monotributista" } as const;
export type CapChoice = keyof typeof CAP_CHOICE;
export type CapChoices = Record<string, CapChoice>;
export const CAP_STATUS = {
    CAPPED: "Con tope",
    PENDING: "Con tope, falta indicar qué vende",
    RECURRENT: "Recurrente, sin tope",
    SOCIAL: "Monotributo social, sin tope",
    EXEMPT: "Exento en IVA, sin tope",
    NONE: "Sin tope",
} as const;
/** Detalle del ajuste que se propone en sociedades. */
export const CAP_NOTE = "Compras a monotributistas por encima del tope";

export const isCapChoices = (v: unknown): v is CapChoices => typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length <= 5000
    && Object.entries(v).every(([k, c]) => /^(-|\d{1,3}\|\w{1,20})$/.test(k) && typeof c === "string" && Object.hasOwn(CAP_CHOICE, c));
