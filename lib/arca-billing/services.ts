/** Servicios de emisión de ARCA que puede delegar un cliente. Sin `server-only`: lo usa la pantalla. */
export const BILLING_SERVICES = ["WSFE", "WSFEX"] as const;
export type BillingService = (typeof BILLING_SERVICES)[number];
export const isBillingService = (value: unknown): value is BillingService => (BILLING_SERVICES as readonly unknown[]).includes(value);
