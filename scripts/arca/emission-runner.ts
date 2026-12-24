import { randomBytes, X509Certificate } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { authorize, RejectedError, reserve, UncertainError, type Authorization, type EmitDeps } from "../../lib/arca-billing/emit";
import { DOC_TYPE_CUIT } from "../../lib/arca/catalogs";
import { argentinaDay, buildVoucher, VoucherError, type Voucher, type VoucherInput } from "../../lib/arca-billing/voucher";
import { renderVoucherPdf } from "../../lib/arca-billing/voucher-pdf";
import { readArcaConfig } from "../../lib/arca-padron/config";
import { LookupFailure } from "../../lib/arca-padron/http";
import { issueTicket, type LookupDeps } from "../../lib/arca-padron/service";
import { ticketUsable, type WsaaTicket } from "../../lib/arca-padron/wsaa";
import { ask, hidden, MANUAL_EXAMPLE_CUIT } from "./homologation-runner";

/** Ensayo de emisión en homologación, desde la terminal del titular. Ver docs/arca/EMISION-HOMOLOGACION.md. */
async function main() {
    const folder = process.argv.at(-1)!;
    if (!process.stdin.isTTY) throw new Error("Abrí una terminal para correr el ensayo.");
    const root = await realpath(join(homedir(), ".tax-liquidator-arca")), dir = await realpath(resolve(folder));
    if (!dir.startsWith(root + sep) || ((await lstat(dir)).mode & 0o077) !== 0) throw new Error("La carpeta del certificado tiene que ser privada y estar en ~/.tax-liquidator-arca.");
    const certPem = await readFile(join(dir, "certificado.pem"), "utf8"), keyPem = await readFile(join(dir, "privada-cifrada.key"), "utf8");
    const cuit = /serialNumber\s*=\s*CUIT\s*(\d{11})/i.exec(new X509Certificate(certPem).subject)?.[1];
    if (!cuit) throw new Error("El certificado no informa el CUIT.");

    console.log("Ambiente de PRUEBA de ARCA: los comprobantes no tienen validez fiscal. No usa bases de datos.");
    const password = await hidden("Contraseña LOCAL de la clave privada (no se muestra): ");
    const config = readArcaConfig({ ARCA_PADRON_ENABLED: "true", ARCA_PADRON_ENV: "homologacion", ARCA_PADRON_CUIT_REPRESENTADA: cuit, ARCA_WSAA_CERT_PEM: certPem, ARCA_WSAA_KEY_PEM: keyPem, ARCA_WSAA_KEY_PASSWORD: password,
        // La configuración la exige para la caché en base de datos, que acá no se usa.
        ARCA_WSAA_CACHE_KEY: randomBytes(32).toString("base64") });
    if (!config.configured || config.environment !== "homologacion") throw new Error(!config.configured && config.reason === "SIGNER_UNAVAILABLE" ? "La contraseña no abre la clave privada, o la clave no es la del certificado." : "La configuración del ensayo está incompleta: es un error del programa.");
    const kind = (await ask("Emisor: 1 Responsable Inscripto, 2 Monotributo [1]: ")).trim() || "1";
    if (kind !== "1" && kind !== "2") throw new Error("Elegí 1 o 2.");
    const ri = kind === "1";
    const point = Number((await ask("Punto de venta de prueba [1]: ")).trim() || "1");
    const buyer = (await ask(`CUIT del cliente de prueba [${MANUAL_EXAMPLE_CUIT}, ejemplo del manual]: `)).trim() || MANUAL_EXAMPLE_CUIT;
    const cbu = (await ask("CBU de prueba para la factura MiPyME (Enter = no probarla): ")).trim();
    const big = cbu ? (await ask(`CUIT de la empresa grande para la factura MiPyME [${buyer}]: `)).trim() || buyer : buyer;
    if ((await ask("Escribí EMITIR-PRUEBA para seguir: ")) !== "EMITIR-PRUEBA") throw new Error("Cancelado.");

    // ARCA entrega un permiso por servicio cada 12 horas: se guarda en la misma carpeta privada para poder repetir el ensayo.
    const tickets = new Map<string, WsaaTicket>();
    const deps: EmitDeps = {
        environment: "homologacion", fetchImpl: fetch, timeoutMs: 30_000, nowMs: Date.now,
        ticket: async (service) => {
            const path = join(dir, `ticket-${service}-homologacion.json`);
            const saved = tickets.get(service) ?? await readFile(path, "utf8").then((s) => JSON.parse(s) as WsaaTicket).catch(() => null);
            const ticket = saved && ticketUsable(saved, Date.now()) ? saved : await issueTicket({ fetchImpl: fetch, timeoutMs: 30_000, nowMs: Date.now } as LookupDeps, config, service);
            if (ticket !== saved) await writeFile(path, JSON.stringify(ticket), { mode: 0o600 });
            tickets.set(service, ticket);
            return ticket;
        },
    };

    const today = argentinaDay(Date.now()), out = join(dir, `emision-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`);
    await mkdir(out, { mode: 0o700 });
    const vat = ri ? ("21" as const) : undefined;
    const base: VoucherInput = {
        issuer: { cuit, condition: ri ? "Responsable Inscripto" : "Monotributo" },
        receiver: { condition: 1, docType: 80, doc: buyer, name: "Cliente de prueba", address: "Domicilio de prueba 123" },
        kind: "FACTURA", point, date: today, concept: 2, service: { from: `${today.slice(0, 7)}-01`, to: today }, due: today, currency: "PES", payment: "Transferencia",
        lines: [{ description: "Servicio de prueba", quantity: "1", price: "1000", vat }],
    };
    const consumer = { condition: 5, docType: 99, doc: "", name: "Consumidor final", address: "" };
    // 212 = Estados Unidos en la tabla de países de ARCA.
    const abroad: Partial<VoucherInput> = { receiver: { condition: 9, docType: 80, doc: "55000002126", name: "Test Client LLC", address: "1 Main St", country: 212, taxId: "98-7654321" }, currency: "DOL", lines: [{ description: "Servicio de prueba", quantity: "1", price: "100" }] };
    const inTwoMonths = new Date(Date.parse(today) + 60 * 86_400_000).toISOString().slice(0, 10);
    const products: Partial<VoucherInput> = { concept: 1, service: undefined, due: undefined, lines: [{ description: "Producto de prueba", quantity: "2", price: "500", vat }] };
    const fce: Partial<VoucherInput> = { ...products, due: inTwoMonths, fce: { cbu, transfer: "SCA" }, receiver: { ...base.receiver, docType: DOC_TYPE_CUIT, doc: big }, lines: [{ description: "Producto de prueba", quantity: "1", price: "6000000", vat }] };
    const cases: [string, Partial<VoucherInput>, boolean][] = [
        ["pesos", {}, true], ["productos", products, true], ["productos-y-servicios", { ...products, concept: 3, service: base.service, due: base.due }, false], ["dolares", { currency: "DOL" }, false], ["dolares-misma-moneda", { currency: "DOL", paidInCurrency: true }, true], ["euros", { currency: "060" }, false],
        ["consumidor-final", { receiver: consumer }, true], ["exportacion-dolares", abroad, true], ["exportacion-euros", { ...abroad, currency: "060" }, false],
        ...(cbu ? [["mipyme", fce, true] as [string, Partial<VoucherInput>, boolean]] : []),
    ];

    const summary: Record<string, string>[] = [];
    async function run(name: string, over: Partial<VoucherInput>): Promise<{ v: Voucher; auth: Authorization } | null> {
        try {
            const v = buildVoucher({ ...base, ...over }, today), r = await reserve(deps, v);
            const auth = await authorize(deps, v, r).catch((e) => { if (e instanceof UncertainError) return authorize(deps, v, e.reservation); throw e; });
            await writeFile(join(out, `${name}-${v.letter}.pdf`), await renderVoucherPdf(v, auth, { name: "EMISOR DE PRUEBA", address: "Domicilio de prueba 456", grossIncome: "000-000000-0", activityStart: "2020-01-01" }, "homologacion"), { mode: 0o600 });
            summary.push({ caso: name, letra: v.letter, resultado: auth.recovered ? "AUTORIZADO (recuperado)" : "AUTORIZADO", cotizacion: auth.rate });
            return { v, auth };
        } catch (e) {
            const known = e instanceof RejectedError || e instanceof UncertainError || e instanceof VoucherError || e instanceof LookupFailure;
            // El CUIT del emisor no sale en el resumen: se puede compartir.
            summary.push({ caso: name, resultado: (known ? `${e.name}: ${e.message}` : "Error no previsto").replaceAll(cuit!, "[CUIT]").replaceAll(buyer, "[CUIT cliente]").replaceAll(big, "[CUIT cliente]").replaceAll(cbu || cuit!, "[CBU]") });
            return null;
        }
    }
    for (const [name, over, withNotes] of cases) {
        const first = await run(name, over);
        if (!first || !withNotes) continue;
        const associated = { code: first.v.code, point, number: first.auth.number, date: first.v.date };
        // Una nota de ajuste MiPyME no puede llegar al saldo de la factura.
        const note = over.fce ? { ...over, fce: { annuls: false }, due: undefined, lines: base.lines } : over;
        await run(`${name}-nota-debito`, { ...note, kind: "DEBITO", associated });
        await run(`${name}-nota-credito`, { ...note, kind: "CREDITO", associated });
    }
    console.table(summary);
    console.log(`PDF en ${out}`);
    if (summary.some((s) => !s.resultado.startsWith("AUTORIZADO"))) process.exitCode = 1;
}
main().catch((e) => { console.error(`DETENIDO: ${e instanceof Error ? e.message : "error"}`); process.exitCode = 1; });
