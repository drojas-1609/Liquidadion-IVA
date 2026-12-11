/**
 * Importar el plan de cuentas de otro estudio o sistema (decisiones del estudio
 * del 30/11/2026), funciones puras:
 *  · se lee la planilla (código y nombre; «imputable» opcional);
 *  · la jerarquía sale de los códigos (por segmentos «1.1.01» o por prefijo
 *    «110101»); una cuenta sin hijas es imputable;
 *  · los códigos se RENUMERAN a la estructura de la app respetando el orden:
 *    capítulo (1 a 5) → rubro «1.01» → cuenta imputable «1.01.GG.NN», donde GG
 *    es el grupo intermedio del sistema anterior (o 01) y NN el orden dentro de
 *    él; cada cuenta guarda su código anterior;
 *  · si los códigos ya tienen la estructura de la app, se conservan;
 *  · los «usos automáticos» se sugieren por nombre comparando con el plan modelo.
 */
import { ACCOUNT_ROLES, ACCOUNT_ROLE_LABEL, chartModelAccounts, isAccountCode, isImputableCode, isSubaccountCode, type AccountRole } from "./chart-models";
import { resolveCandidate } from "../account-rules-defaults";

export interface SourceAccount { legacyCode: string; name: string; imputable: boolean | null; row: number }
export interface ImportedAccount { code: string; name: string; imputable: boolean; legacyCode: string | null; role: AccountRole | null }
export interface ImportIssue { row: number | null; message: string }

const norm = (v: unknown) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

function parseImputable(v: unknown): boolean | null {
    const t = norm(v);
    if (t === "") return null;
    if (/^(si|s|yes|y|true|1|x|imputable|i|t|a|analitica)$/.test(t)) return true;
    if (/^(no|n|false|0|sintetica|titulo|r|rubro)$/.test(t)) return false;
    return null;
}

const isCodeHeader = (h: string) => /^(codigo|cod\.?|cuenta nro|nro de cuenta|numero|nro|codigo de cuenta)$/.test(h);
const isNameHeader = (h: string) => /^(cuenta|nombre|descripcion|denominacion|nombre de la cuenta)$/.test(h);

/** Lee la planilla: la primera fila con «Código» y «Cuenta/Nombre/Descripción» es el encabezado. */
export function parseChartSheet(rows: readonly (readonly unknown[])[]): { accounts: SourceAccount[]; issues: ImportIssue[] } {
    const at = rows.findIndex((r) => r.some((c) => isCodeHeader(norm(c))) && r.some((c) => isNameHeader(norm(c))));
    if (at < 0) return { accounts: [], issues: [{ row: null, message: "No se encontró el encabezado: la planilla debe tener las columnas «Código» y «Cuenta» (o «Nombre» / «Descripción»)." }] };
    const head = rows[at].map(norm);
    const cCode = head.findIndex(isCodeHeader);
    const cName = head.findIndex((h, i) => i !== cCode && isNameHeader(h));
    const cImp = head.findIndex((h) => /^(imputable|imp\.?|recibe asientos|tipo)$/.test(h));
    const issues: ImportIssue[] = [];
    const seen = new Set<string>();
    const accounts: SourceAccount[] = [];
    for (let i = at + 1; i < rows.length; i++) {
        const r = rows[i];
        const code = String(r[cCode] ?? "").trim();
        const name = String(r[cName] ?? "").trim().replace(/\s+/g, " ");
        if (code === "" && name === "") continue;
        if (!/^[0-9][0-9.\- ]{0,38}$/.test(code)) { issues.push({ row: i + 1, message: `Código inválido «${code.slice(0, 30)}».` }); continue; }
        if (name === "") { issues.push({ row: i + 1, message: `La cuenta ${code} no tiene nombre.` }); continue; }
        if (seen.has(code)) { issues.push({ row: i + 1, message: `El código ${code} está repetido.` }); continue; }
        seen.add(code);
        accounts.push({ legacyCode: code, name: name.slice(0, 120), imputable: cImp >= 0 ? parseImputable(r[cImp]) : null, row: i + 1 });
    }
    return { accounts, issues };
}

const segments = (code: string) => code.split(/[.\- ]+/).filter(Boolean);

/** Padre de cada cuenta: el código más largo de la planilla que es prefijo propio (por segmentos o por dígitos). */
export function buildHierarchy(accounts: readonly SourceAccount[]): Map<string, string | null> {
    const separated = accounts.some((a) => /[.\- ]/.test(a.legacyCode));
    const parent = new Map<string, string | null>();
    for (const a of accounts) {
        const s = segments(a.legacyCode);
        let best: string | null = null;
        let bestLen = -1;
        for (const c of accounts) {
            if (c.legacyCode === a.legacyCode) continue;
            let len = -1;
            if (separated) {
                const p = segments(c.legacyCode);
                if (p.length < s.length && p.every((x, i) => x === s[i])) len = p.length;
            } else if (a.legacyCode.startsWith(c.legacyCode) && c.legacyCode.length < a.legacyCode.length) {
                len = c.legacyCode.length;
            }
            if (len > bestLen) { best = c.legacyCode; bestLen = len; }
        }
        parent.set(a.legacyCode, best);
    }
    return parent;
}

const CHAPTER_BY_NAME: [RegExp, number][] = [
    [/^activo/, 1], [/^pasivo/, 2], [/^patrimonio/, 3],
    [/^(ingreso|venta|ganancia|resultados? positivo)/, 4],
    [/^(egreso|gasto|costo|perdida|resultados? negativo)/, 5],
];
const pad = (n: number) => String(n).padStart(2, "0");

/** Renumera el plan a la estructura de la app (o conserva los códigos si ya la tienen). */
export function mapToAppStructure(accounts: readonly SourceAccount[]): { accounts: ImportedAccount[]; issues: ImportIssue[]; renumbered: boolean } {
    const issues: ImportIssue[] = [];
    if (accounts.length === 0) return { accounts: [], issues: [{ row: null, message: "La planilla no tiene cuentas." }], renumbered: false };
    // Ya en la estructura de la app: se conservan los códigos.
    if (accounts.every((a) => isAccountCode(a.legacyCode) || isSubaccountCode(a.legacyCode))) {
        return { accounts: accounts.map((a) => ({ code: a.legacyCode, name: a.name, imputable: isImputableCode(a.legacyCode) || isSubaccountCode(a.legacyCode), legacyCode: null, role: null })), issues, renumbered: false };
    }
    const parent = buildHierarchy(accounts);
    const children = new Map<string | null, SourceAccount[]>();
    for (const a of accounts) {
        const p = parent.get(a.legacyCode) ?? null;
        children.set(p, [...(children.get(p) ?? []), a]);
    }
    const kidsOf = (a: SourceAccount) => children.get(a.legacyCode) ?? [];
    const leavesUnder = (node: SourceAccount): SourceAccount[] => (kidsOf(node).length === 0 ? [node] : kidsOf(node).flatMap(leavesUnder));
    const out: ImportedAccount[] = [];
    const used = new Set<number>();
    for (const root of children.get(null) ?? []) {
        if (kidsOf(root).length === 0) {
            issues.push({ row: root.row, message: `«${root.legacyCode} ${root.name}» no tiene capítulo padre ni cuentas hijas: no se importa.` });
            continue;
        }
        const digit = Number(segments(root.legacyCode)[0]?.[0]);
        const byName = CHAPTER_BY_NAME.find(([re]) => re.test(norm(root.name)))?.[1] ?? 0;
        const chapter = byName && !used.has(byName) ? byName : digit >= 1 && digit <= 5 && !used.has(digit) ? digit : 0;
        if (chapter === 0) {
            issues.push({ row: root.row, message: `No se pudo ubicar «${root.legacyCode} ${root.name}» en un capítulo (1 Activo, 2 Pasivo, 3 Patrimonio neto, 4 Ingresos, 5 Egresos).` });
            continue;
        }
        used.add(chapter);
        out.push({ code: String(chapter), name: root.name, imputable: false, legacyCode: root.legacyCode, role: null });
        // Rubros = hijos con hijos; las imputables colgadas directo del capítulo van a un rubro «General».
        const rubros = kidsOf(root).filter((r) => kidsOf(r).length > 0);
        const direct = kidsOf(root).filter((r) => kidsOf(r).length === 0);
        const rubroList: { rubro: SourceAccount | null; groups: SourceAccount[][] }[] = rubros.map((r) => {
            const leafKids = kidsOf(r).filter((k) => kidsOf(k).length === 0);
            const groupKids = kidsOf(r).filter((k) => kidsOf(k).length > 0);
            return { rubro: r, groups: [...(leafKids.length ? [leafKids] : []), ...groupKids.map(leavesUnder)] };
        });
        if (direct.length) rubroList.push({ rubro: null, groups: [direct] });
        if (rubroList.length > 99) issues.push({ row: root.row, message: `El capítulo ${root.name} tiene más de 99 rubros: se toman los primeros 99.` });
        rubroList.slice(0, 99).forEach((rb, ri) => {
            const rubroCode = `${chapter}.${pad(ri + 1)}`;
            out.push({ code: rubroCode, name: rb.rubro?.name ?? `${root.name} - General`, imputable: false, legacyCode: rb.rubro?.legacyCode ?? null, role: null });
            if (rb.groups.length > 99) issues.push({ row: rb.rubro?.row ?? null, message: `El rubro ${rb.rubro?.name ?? ""} tiene más de 99 grupos: se toman los primeros 99.` });
            rb.groups.slice(0, 99).forEach((leaves, gi) => {
                if (leaves.length > 99) issues.push({ row: leaves[0].row, message: `Un grupo del rubro ${rb.rubro?.name ?? ""} tiene más de 99 cuentas: se toman las primeras 99.` });
                leaves.slice(0, 99).forEach((leaf, li) => {
                    if (leaf.imputable === false) issues.push({ row: leaf.row, message: `«${leaf.legacyCode} ${leaf.name}» figura como no imputable pero no tiene cuentas hijas: se importa como imputable.` });
                    out.push({ code: `${rubroCode}.${pad(gi + 1)}.${pad(li + 1)}`, name: leaf.name, imputable: true, legacyCode: leaf.legacyCode, role: null });
                });
            });
        });
    }
    return { accounts: out, issues, renumbered: true };
}

/** Sugiere los usos automáticos por nombre (contra las cuentas del plan modelo que tienen cada uso), dentro del mismo capítulo. */
export function suggestRoles(accounts: readonly ImportedAccount[]): ImportedAccount[] {
    const model = [...chartModelAccounts("SERVICES"), ...chartModelAccounts("COMMERCIAL")];
    const taken = new Set<string>();
    const roleOf = new Map<string, AccountRole>();
    for (const role of ACCOUNT_ROLES) {
        const withRole = model.filter((m) => m.role === role);
        if (withRole.length === 0) continue;
        const chapter = withRole[0].code[0];
        const names = [...new Set([...withRole.map((m) => m.name), ACCOUNT_ROLE_LABEL[role]])];
        const pool = accounts.filter((a) => a.imputable && !taken.has(a.code) && a.code.startsWith(chapter));
        const hit = resolveCandidate(names, pool);
        if (hit) { taken.add(hit.code); roleOf.set(hit.code, role); }
    }
    return accounts.map((a) => ({ ...a, role: a.role ?? roleOf.get(a.code) ?? null }));
}

// ── Plan de aplicación (puro) ────────────────────────────────────────────────

export interface ExistingAccount { id: string; code: string; name: string; imputable: boolean; role: string | null; legacyCode: string | null }
export type ImportMode = "REPLACE" | "ADD";
export interface ChartImportPlan {
    mode: ImportMode;
    /** Por qué no se reemplaza (modo ADD con plan existente). */
    reason: string | null;
    create: ImportedAccount[];
    /** Cuentas existentes a las que se asigna el código anterior y, si cambió, el nombre. */
    update: { id: string; code: string; name: string; newName: string | null; legacyCode: string | null; role: AccountRole | null }[];
    /** Cuentas actuales que se borran (sólo modo REPLACE). */
    remove: number;
    issues: ImportIssue[];
}

const nameKey = (s: string) => norm(s).replace(/[^a-z0-9]+/g, " ").trim();
const chapterOf = (code: string) => code.split(".")[0];
const rubroOf = (code: string) => code.split(".").slice(0, 2).join(".");

/**
 * Decide qué se crea, actualiza o borra.
 *  · REPLACE: el cliente no tiene asientos ni otras referencias a códigos del plan
 *    → se borra el plan actual y se carga el importado (con usos sugeridos).
 *  · ADD: se conserva el plan; cada cuenta importada se vincula a una existente
 *    (por código anterior, por código si no se renumeró, o por nombre dentro del
 *    mismo capítulo) o se agrega en un código libre del rubro correspondiente.
 */
export function planChartImport(imported: readonly ImportedAccount[], existing: readonly ExistingAccount[], blockers: readonly string[], renumbered: boolean): ChartImportPlan {
    const issues: ImportIssue[] = [];
    if (existing.length === 0 || blockers.length === 0) {
        return { mode: "REPLACE", reason: null, create: suggestRoles(imported), update: [], remove: existing.length, issues };
    }
    const reason = `El cliente ya usa su plan (${blockers.join(", ")}): se agregan las cuentas que faltan y no se borra ninguna.`;
    const taken = new Set(existing.map((e) => e.code));
    const usedRoles = new Set(existing.map((e) => e.role).filter((r): r is string => !!r));
    const matched = new Set<string>();
    const byLegacy = new Map(existing.filter((e) => e.legacyCode).map((e) => [e.legacyCode!, e]));
    const byCode = new Map(existing.map((e) => [e.code, e]));
    const update: ChartImportPlan["update"] = [];
    const create: ImportedAccount[] = [];
    const target = new Map<string, string>(); // código importado de capítulo/rubro → código en el plan del cliente

    const nextFree = (prefix: string, segs: number): string | null => {
        // segs = 1: rubro «C.RR»; segs = 2: cuenta «C.RR.GG.NN» empezando por el grupo sugerido.
        if (segs === 1) {
            for (let r = 1; r <= 99; r++) { const c = `${prefix}.${pad(r)}`; if (!taken.has(c)) return c; }
            return null;
        }
        const [rubro, g0] = [prefix.split(".").slice(0, 2).join("."), Number(prefix.split(".")[2])];
        for (let g = g0; g <= 99; g++) for (let n = 1; n <= 99; n++) { const c = `${rubro}.${pad(g)}.${pad(n)}`; if (!taken.has(c)) return c; }
        return null;
    };
    const link = (e: ExistingAccount, a: ImportedAccount, renameAllowed: boolean) => {
        matched.add(e.id);
        const newName = renameAllowed && e.name !== a.name ? a.name : null;
        if (newName || (a.legacyCode && e.legacyCode !== a.legacyCode)) update.push({ id: e.id, code: e.code, name: e.name, newName, legacyCode: a.legacyCode ?? e.legacyCode, role: null });
    };
    const findByName = (a: ImportedAccount, chapter: string, level: (c: string) => boolean) =>
        existing.find((e) => !matched.has(e.id) && chapterOf(e.code) === chapter && level(e.code) && nameKey(e.name) === nameKey(a.name));

    for (const a of imported) {
        const segs = a.code.split(".").length;
        const legacyHit = a.legacyCode ? byLegacy.get(a.legacyCode) : undefined;
        if (legacyHit && !matched.has(legacyHit.id)) {
            link(legacyHit, a, true);
            // Sólo capítulos y rubros sirven de destino para las cuentas que cuelgan de ellos.
            if (!a.imputable && legacyHit.code.split(".").length <= 2) target.set(a.code, legacyHit.code);
            continue;
        }
        if (!renumbered) {
            const e = byCode.get(a.code);
            if (e) { link(e, a, true); continue; }
            create.push(a); taken.add(a.code); continue;
        }
        if (segs === 1) {
            // Capítulo: siempre el mismo número (1 a 5).
            const e = byCode.get(a.code);
            if (e) { matched.add(e.id); if (a.legacyCode && !e.legacyCode) update.push({ id: e.id, code: e.code, name: e.name, newName: null, legacyCode: a.legacyCode, role: null }); }
            else { create.push(a); taken.add(a.code); }
            target.set(a.code, a.code);
            continue;
        }
        if (segs === 2) {
            const chapter = target.get(chapterOf(a.code)) ?? chapterOf(a.code);
            const e = findByName(a, chapter, (c) => c.split(".").length === 2);
            if (e) { link(e, a, false); target.set(a.code, e.code); continue; }
            const code = nextFree(chapter, 1);
            if (!code) { issues.push({ row: null, message: `No hay códigos de rubro libres en el capítulo ${chapter} para «${a.name}».` }); continue; }
            create.push({ ...a, code }); taken.add(code); target.set(a.code, code);
            continue;
        }
        // Cuenta imputable.
        const rubro = target.get(rubroOf(a.code));
        if (!rubro) { issues.push({ row: null, message: `«${a.legacyCode ?? a.code} ${a.name}»: no se pudo ubicar su rubro.` }); continue; }
        const e = findByName(a, chapterOf(rubro), (c) => isImputableCode(c) || isSubaccountCode(c));
        if (e) { link(e, a, false); continue; }
        const code = nextFree(`${rubro}.${a.code.split(".")[2]}`, 2);
        if (!code) { issues.push({ row: null, message: `No hay códigos libres en el rubro ${rubro} para «${a.name}».` }); continue; }
        create.push({ ...a, code }); taken.add(code);
    }
    // Usos sugeridos sólo para cuentas nuevas y usos que el cliente todavía no tiene asignados.
    const suggested = suggestRoles(create);
    const finalCreate = suggested.map((a) => (a.role && usedRoles.has(a.role) ? { ...a, role: null } : a));
    return { mode: "ADD", reason, create: finalCreate, update, remove: 0, issues };
}
