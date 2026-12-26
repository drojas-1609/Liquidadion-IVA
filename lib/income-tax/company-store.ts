import "server-only";
import type { Prisma } from "@prisma/client";
import { openingSourceKey } from "../accounting/opening";
import { D, sum, ZERO } from "../decimal";
import { axiSourceKey } from "../eecc/axi-service";
import { ASSET_GROUPS, isEquityGroup, LIABILITY_GROUPS, type EspGroup } from "../eecc/catalog";
import type { FaPaper } from "../eecc/fixed-assets";
import type { SalePeriod } from "./asset-sales";
import { autoSales, disposedAsset, type SoldAsset } from "./asset-sales-auto";
import { applyCompanyAuto, type BookMovement } from "./company-auto";
import { computeCompany, defaultExposure, parseCompanyData } from "./company";
import { planAdvances, type PriorYear } from "./company-advances";
import { addMonths, EMPTY_COMPANY, isBankTax, looksLikeCar, type CompanyData } from "./company-types";
import { loadCreditBooks } from "./credits-store";
import { settleCap } from "./monotributo-cap";
import { loadPurchases } from "./purchases";
import type { PartnerShare } from "./shares";

type Db = Prisma.TransactionClient;
interface Scope { organizationId: string; clientId: string }
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const isClosed = (status: string) => status === "CLOSED" || status === "ISSUED";

/** En la fila del año de cierre, un papel por ejercicio: dos cierres en el mismo año no se pisan. */
export const companyPapers = (json: unknown) => ((json as { company?: Record<string, unknown> } | null)?.company ?? {});

/** Ventas de bienes de uso de los ejercicios anteriores, del más viejo al más nuevo: un reemplazo sigue teniendo efecto. */
async function loadPriorSales(db: Db, scope: Scope, start: Date): Promise<SalePeriod[]> {
    const [years, papers] = await Promise.all([
        db.fiscalYear.findMany({ where: { ...scope, endDate: { lt: start } }, select: { id: true, startDate: true, endDate: true }, orderBy: { endDate: "asc" } }),
        db.clientIncomeTaxYear.findMany({ where: { ...scope, year: { lte: start.getUTCFullYear() } }, select: { data: true } }),
    ]);
    const byId: Record<string, unknown> = Object.assign({}, ...papers.map((p) => companyPapers(p.data)));
    return years.flatMap((y) => {
        if (!byId[y.id]) return [];
        const r = parseCompanyData(byId[y.id]);
        if (!r.ok) throw new Error("Papel de Ganancias de sociedades inválido");
        return r.value.sales.length > 0 ? [{ start: iso(y.startDate), end: iso(y.endDate), sales: r.value.sales }] : [];
    });
}

/** La base de los anticipos y el saldo a favor salen del papel guardado del ejercicio anterior, si duró un año (RG 5211, anexo). */
async function loadPriorYear(db: Db, scope: Scope, start: Date): Promise<PriorYear | null> {
    const fy = await db.fiscalYear.findFirst({ where: { ...scope, endDate: new Date(start.getTime() - 86_400_000) }, select: { id: true } });
    const view = fy && await loadCompanyTax(db, scope, fy.id, false);
    if (!view?.saved || view.unclassified.length > 0 || view.tax.advanceBase === null || view.tax.balance === null) return null;
    const { name, startDate, endDate, closed } = view.fiscalYear;
    if (addMonths(startDate.slice(0, 7), 11) !== endDate.slice(0, 7)) return null;
    return { name, closed, base: view.tax.advanceBase, favor: view.tax.balance.startsWith("-") ? view.tax.balance.slice(1) : "0.00" };
}

/** Papel de trabajo de Ganancias de un ejercicio, a partir de los libros contables. */
export async function loadCompanyTax(db: Db, scope: Scope, fiscalYearId: string, withPrior = true) {
    const fy = await db.fiscalYear.findFirst({ where: { id: fiscalYearId, ...scope }, select: { id: true, name: true, startDate: true, endDate: true, status: true } });
    if (!fy) return null;
    const close = iso(fy.endDate).slice(0, 7);
    const movements = { ...scope, ledger: "HISTORIC", kind: { not: "OPENING" }, date: { gte: fy.startDate, lte: fy.endDate } } satisfies Prisma.JournalEntryWhereInput;
    const [saved, plan, totals, special, indexRows, corporate, partners, run, client, disposed, priorSales, purchases, depreciable, capRows] = await Promise.all([
        db.clientIncomeTaxYear.findFirst({ where: { ...scope, year: fy.endDate.getUTCFullYear() }, select: { data: true, updatedAt: true } }),
        db.chartAccount.findMany({ where: scope, select: { id: true, code: true, name: true, role: true, eeccEspGroup: true, eeccErGroup: true, eeccRelatedParty: true, eeccPartnerId: true } }),
        db.journalLine.groupBy({ by: ["accountId"], where: { entry: movements }, _sum: { debit: true, credit: true } }),
        db.journalEntry.findMany({ where: { ...scope, sourceKey: { in: [openingSourceKey(fy.id, "HISTORIC"), axiSourceKey(fy.id)] } }, select: { sourceKey: true, lines: { select: { accountId: true, debit: true, credit: true } } } }),
        db.facpceIndex.findMany({ where: { month: { gte: "2017-12", lte: close } }, select: { month: true, value: true } }),
        db.clientCorporate.findFirst({ where: scope, select: { legalForm: true, nonProfit: true, incomeTaxExempt: true } }),
        db.clientPartner.findMany({ where: scope, select: { cuit: true, fullName: true, sharePercent: true }, orderBy: { fullName: "asc" } }),
        db.eeccFixedAssetRun.findFirst({ where: { fiscalYearId: fy.id, organizationId: scope.organizationId, status: "POSTED" }, select: { paper: true } }),
        db.client.findFirst({ where: { id: scope.clientId, organizationId: scope.organizationId }, select: { cuit: true } }),
        db.fixedAsset.findMany({ where: { ...scope, annex: "I", usefulLifeYears: { gt: 0 }, disposalDate: { gte: fy.startDate, lte: fy.endDate } }, select: { id: true, category: true, description: true, acquisitionDate: true, cost: true, usefulLifeYears: true, disposalDate: true, disposalPrice: true } }),
        loadPriorSales(db, scope, fy.startDate),
        loadPurchases(db, scope, fy.startDate, fy.endDate),
        db.fixedAsset.count({ where: { ...scope, annex: "I", usefulLifeYears: { gt: 0 }, acquisitionDate: { lte: fy.endDate }, OR: [{ disposalDate: null }, { disposalDate: { gt: fy.endDate } }] } }),
        db.fixedAsset.findMany({ where: { ...scope, carCap: { not: null } }, select: { id: true, carCap: true } }),
    ]);
    const byId = new Map(plan.map((a) => [a.id, a])), group = (id: string) => (byId.get(id)?.eeccEspGroup ?? null) as EspGroup | null;
    const net = (l: { debit: Prisma.Decimal | null; credit: Prisma.Decimal | null }) => D(l.debit ?? 0).minus(l.credit ?? 0);
    const lines = (key: string) => special.find((e) => e.sourceKey === key)?.lines;
    const historicLines = totals.map((t) => ({ accountId: t.accountId, amount: net(t._sum) }));
    const axiLines = (lines(axiSourceKey(fy.id)) ?? []).map((l) => ({ accountId: l.accountId, amount: net(l) }));
    // Resultado: haber menos debe. El impuesto va aparte, como gasto positivo.
    const resultOf = (ls: { accountId: string; amount: Prisma.Decimal }[]) => {
        const own = ls.filter((l) => group(l.accountId) === "RESULT"), isTax = (l: { accountId: string }) => byId.get(l.accountId)?.eeccErGroup === "INCOME_TAX";
        return { preTax: sum(own.filter((l) => !isTax(l)).map((l) => l.amount)).negated().toFixed(2), tax: sum(own.filter(isTax).map((l) => l.amount)).toFixed(2) };
    };

    const bankTax = (g: EspGroup) => totals.filter((t) => group(t.accountId) === g && (byId.get(t.accountId)!.role === "IDCB_COMPUTABLE" || isBankTax(byId.get(t.accountId)!.name)));

    const openingTotals = new Map<string, Prisma.Decimal>();
    for (const l of lines(openingSourceKey(fy.id, "HISTORIC")) ?? []) openingTotals.set(l.accountId, (openingTotals.get(l.accountId) ?? ZERO).plus(net(l)));
    const opening = lines(openingSourceKey(fy.id, "HISTORIC")) ? [...openingTotals].flatMap(([id, amount]) => {
        const a = byId.get(id)!, g = group(id);
        return amount.isZero() || !g || !(ASSET_GROUPS.includes(g) || LIABILITY_GROUPS.includes(g)) ? [] : [{ id, code: a.code, name: a.name, group: g, related: a.eeccRelatedParty || a.eeccPartnerId !== null, amount: amount.toFixed(2) }];
    }).sort((a, b) => a.code.localeCompare(b.code, "es", { numeric: true })) : null;
    const unclassified = [...new Set([...historicLines.filter((l) => !l.amount.isZero()).map((l) => l.accountId), ...openingTotals.keys()])].filter((id) => !group(id)).map((id) => `${byId.get(id)?.code} ${byId.get(id)?.name}`);

    // Movimientos para el ajuste dinámico: por asiento, para que un pase dentro del patrimonio no cuente.
    const tracked = plan.filter((a) => { const g = a.eeccEspGroup as EspGroup | null; return !!g && (isEquityGroup(g) || (ASSET_GROUPS.includes(g) && !defaultExposure({ group: g, name: "", related: false }).exposed)); }).map((a) => a.id);
    const rows = tracked.length === 0 ? [] : await db.journalLine.findMany({ where: { accountId: { in: tracked }, entry: movements }, select: { entryId: true, accountId: true, debit: true, credit: true, entry: { select: { date: true, description: true } } } });
    // Un asiento que mueve patrimonio y resultados puede ser el cierre del ejercicio: no es un aporte ni un retiro.
    const ids = (match: (g: EspGroup) => boolean) => plan.filter((a) => a.eeccEspGroup && match(a.eeccEspGroup as EspGroup)).map((a) => a.id);
    const mixed = new Set((await db.journalLine.findMany({ where: { accountId: { in: ids((g) => g === "RESULT") }, entry: { ...movements, lines: { some: { accountId: { in: ids(isEquityGroup) } } } } }, select: { entryId: true }, distinct: ["entryId"] })).map((l) => l.entryId));
    const suggested: BookMovement[] = [];
    for (const [entryId, ls] of Map.groupBy(rows, (r) => r.entryId)) {
        const base = { month: iso(ls[0].entry.date).slice(0, 7), note: ls[0].entry.description };
        const equity = sum(ls.filter((l) => isEquityGroup(group(l.accountId)!)).map(net)), assets = sum(ls.filter((l) => !isEquityGroup(group(l.accountId)!)).map(net));
        if (!equity.isZero()) suggested.push({ ...base, key: `E:${entryId}`, review: mixed.has(entryId), kind: equity.isPositive() ? "DIVIDEND" : "CONTRIBUTION", amount: equity.abs().toFixed(2) });
        if (assets.greaterThan(0)) suggested.push({ ...base, key: `A:${entryId}`, review: false, kind: "PURCHASE", amount: assets.toFixed(2) });
    }
    suggested.sort((a, b) => a.month.localeCompare(b.month));

    // Amortización impositiva: costo actualizado por IPC en los bienes comprados desde 2018 (arts. 87, 88 y 93).
    const capOf = new Map(capRows.map((c) => [c.id, c.carCap]));
    const details = (run?.paper as unknown as FaPaper | undefined)?.details ?? [];
    const assets = details.filter((d) => d.annex === "I").map((d) => ({
        id: d.assetId, name: d.description, cap: capOf.get(d.assetId) ?? null, car: capOf.get(d.assetId) ?? looksLikeCar(`${d.category} ${d.description}`), years: d.usefulLifeYears, depreciation: D(d.historic.depreciation).toFixed(2),
        update: (d.acquisitionDate >= "2018-01-01" && d.restated ? D(d.restated.depreciation).minus(d.historic.depreciation) : ZERO).toFixed(2),
        noIndex: d.acquisitionDate >= "2018-01-01" && !d.restated,
    })).filter((a) => Number(a.depreciation) > 0);
    const booked = (pattern: RegExp) => sum(totals.filter((t) => group(t.accountId) === "RESULT" && pattern.test(byId.get(t.accountId)!.name)).map((t) => net(t._sum))).toFixed(2);

    // Por el nombre de la cuenta, con el signo del resultado: decide el estudio.
    const securities = totals.filter((t) => group(t.accountId) === "RESULT" && /\bacciones\b|t[ií]tulos|bonos\b|fondos? com[uú]n|\bfci\b|cripto|monedas? digital|derivados|futuros/i.test(byId.get(t.accountId)!.name) && !/dividendo/i.test(byId.get(t.accountId)!.name)).map((t) => ({ note: byId.get(t.accountId)!.name.trim(), booked: net(t._sum).negated().toFixed(2) })).filter((x) => Number(x.booked) !== 0);

    const raw = companyPapers(saved?.data)[fy.id];
    let data: CompanyData = EMPTY_COMPANY;
    if (raw) { const r = parseCompanyData(raw); if (!r.ok) throw new Error("Papel de Ganancias de sociedades inválido"); data = r.value; }
    // Lo indicado en cada bien de uso entra solo; lo que cargó el estudio en este papel manda.
    const sold = disposed.map((a): SoldAsset => ({ id: a.id, name: a.description, rubro: a.category, acquired: iso(a.acquisitionDate), cost: a.cost.toFixed(2), years: a.usefulLifeYears, sold: iso(a.disposalDate!), price: a.disposalPrice?.toFixed(2) ?? null, invoiced: "0.00", otherYear: false }));
    const autoSold = autoSales(sold, data.sales, { categoryOf: () => 3, person: false, replaced: priorSales.some((p) => p.sales.some((s) => s.replace)) });
    const free = assets.filter((a) => !data.uncapped.includes(a.id) && !data.cars.some((c) => c.assetId === a.id));
    const effective: CompanyData = { ...data, sales: [...data.sales, ...autoSold.sales], uncapped: [...data.uncapped, ...free.filter((a) => a.cap === false).map((a) => a.id)], cars: [...data.cars, ...free.filter((a) => a.cap).map((a) => ({ assetId: a.id, name: a.name, depreciation: a.depreciation, years: a.years, expenses: "0.00" }))] };
    // Del activo, sólo los débitos: los créditos son lo ya usado.
    const bankTaxBooked = { expense: sum(bankTax("RESULT").map((t) => net(t._sum))).toFixed(2), asset: sum(bankTax("TAX_CREDITS").map((t) => D(t._sum.debit ?? 0))).toFixed(2) };
    const section = corporate?.legalForm === "SECTION_IV", cap = settleCap(purchases, data.monotributistas), representation = booked(/representaci[oó]n/i), wages = booked(/sueldos|jornales|remuneraciones/i);
    // Nueve anticipos mensuales desde el sexto mes (RG 5211, arts. 4 y 5); hasta el sexto del ejercicio siguiente, los atrasados.
    const start = iso(fy.startDate).slice(0, 7), lastDay = new Date(Date.parse(`${addMonths(start, 17)}-01T00:00:00Z`) - 86_400_000);
    const credits = await loadCreditBooks(db, scope, plan.map((a) => ({ id: a.id, name: a.name, role: a.role, group: a.eeccEspGroup })), { from: iso(fy.startDate), to: iso(fy.endDate) }, { from: `${addMonths(start, 5)}-01`, to: iso(lastDay) });
    const auto = applyCompanyAuto(effective, { credits, movements: suggested, assets, capExcess: cap.excess, bankTax: bankTaxBooked, representation, wages, simple: section && !data.opted, withoutDepreciation: !run && depreciable > 0 });
    auto.view.missing.push(...autoSold.missing);
    const tax = computeCompany({
        startDate: iso(fy.startDate), endDate: iso(fy.endDate), simple: section,
        adjusted: resultOf([...historicLines, ...axiLines]), historic: resultOf(historicLines), opening,
        indexes: Object.fromEntries(indexRows.map((r) => [r.month, r.value.toString()])),
        partners: partners.map((p) => ({ cuit: p.cuit, name: p.fullName, percent: p.sharePercent?.toString() ?? null })),
        priorSales,
    }, auto.full);
    const advances = tax.simple ? null : planAdvances({
        startDate: iso(fy.startDate), endDate: iso(fy.endDate), cuit: client?.cuit ?? "", bankTax: bankTaxBooked, nextBase: tax.advanceBase,
        prior: withPrior ? await loadPriorYear(db, scope, fy.startDate) : null,
    }, auto.full);
    return {
        fiscalYear: { id: fy.id, name: fy.name, startDate: iso(fy.startDate), endDate: iso(fy.endDate), closed: isClosed(fy.status) },
        legalForm: corporate?.legalForm ?? null, exempt: !!corporate?.nonProfit && corporate.incomeTaxExempt,
        cap, data, auto: auto.view, saved: !!raw, version: saved?.updatedAt.toISOString() ?? null, tax, advances, unclassified, axiPosted: axiLines.length > 0,
        suggested: { movements: suggested, assets, securities, disposed: sold.map((a) => disposedAsset(a, iso(fy.startDate), autoSold.sales.some((s) => s.id === a.id))), representation, wages },
    };
}
export type CompanyTaxView = NonNullable<Awaited<ReturnType<typeof loadCompanyTax>>>;

/**
 * Lo que le toca a una persona por las sociedades simples de las que es socia (art. 54), según los papeles
 * guardados de los ejercicios que cierran en el año. visible: clientes a los que llega quien consulta.
 */
export async function loadPartnerShares(db: Db, organizationId: string, cuit: string, year: number, visible: Prisma.ClientWhereInput) {
    const companies = await db.clientPartner.findMany({ where: { organizationId, cuit, client: { corporate: { legalForm: "SECTION_IV" } } }, select: { clientId: true, client: { select: { name: true } } } });
    if (companies.length === 0) return { shares: [] as PartnerShare[], alerts: [] as string[] };
    const seen = new Set((await db.client.findMany({ where: { AND: [visible, { id: { in: companies.map((c) => c.clientId) } }] }, select: { id: true } })).map((c) => c.id));
    const shares: PartnerShare[] = [], alerts: string[] = [];
    if (companies.some((c) => !seen.has(c.clientId))) alerts.push("Es parte de una sociedad simple a la que no tenés acceso: el resultado de esa participación no está sumado.");
    for (const c of companies.filter((c) => seen.has(c.clientId))) {
        const years = await db.fiscalYear.findMany({ where: { organizationId, clientId: c.clientId, endDate: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } }, select: { id: true } });
        if (years.length === 0) alerts.push(`${c.client.name}: no tiene un ejercicio que cierre en ${year}.`);
        for (const { id } of years) {
            const view = (await loadCompanyTax(db, { organizationId, clientId: c.clientId }, id, false))!;
            if (view.saved && !view.tax.simple) continue; // Optó por tributar como sociedad: la persona no declara su parte.
            const share = view.tax.shares?.find((s) => s.cuit === cuit);
            if (!view.saved || !share || view.unclassified.length > 0) { alerts.push(`${c.client.name}: falta completar y guardar su Ganancias del ejercicio «${view.fiscalYear.name}» para sumar la participación.`); continue; }
            if (!view.fiscalYear.closed) alerts.push(`${c.client.name}: el ejercicio «${view.fiscalYear.name}» no está cerrado; la participación es provisoria.`);
            shares.push({ note: `${c.client.name} · ${view.fiscalYear.name}`.slice(0, 300), amount: share.total, foreign: share.foreign, foreignSales: share.foreignSales, foreignTax: share.foreignTax, withholding: share.withholding, perception: share.perception, bankTax: share.bankTax, donations: share.donations });
        }
    }
    return { shares, alerts };
}
