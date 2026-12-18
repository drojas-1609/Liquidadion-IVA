import { describe, it, expect } from "vitest";
import type { PdfRow } from "@/lib/bank-statements/pdf-rows";
import { findDate, readEntityFromPdf, trimLegalName } from "@/lib/eecc/entity-pdf";
import { legalFormFromName, suggestCorporate } from "@/lib/eecc/corporate-suggest";

// Carátulas SINTÉTICAS con los rótulos de los EECC de otros estudios.
const rows = (page: number, lines: string[]): PdfRow[] => lines.map((text, i) => ({ page, y: 800 - i * 12, cells: [{ x: 50, text }], text }));
const A = [
    ...rows(1, ["Denominación del Ente:", "EMPRESA SINTETICA S.A.S", "Domicilio Legal:", "Calle Falsa 123"]),
    ...rows(2, [
        "Actividad principal: Servicios sintéticos / Venta de pruebas", "CUIT N°: 30-70000000-1",
        "Domicilio legal: Calle Falsa 123, Pueblo Sintético, Santa Cruz", "Duración de la entidad: 99 años",
        "Fecha de inscripción en el Registro del Organismo de Control: 24 de mayo de 2019",
        "N° correlativo de la unidad de registro de la provincia de Santa Cruz:", "Ejercicio regular N° 7",
        "- De la última modificación del Estatuto: 3/2/2021",
        "- Identificación de Registro en el Organismo de Control: Tomo XI, número 6, folios 31/35",
        "Ejercicio Económico Nº 6: Iniciado el 1 de enero de 2024",
    ]),
];
const B = rows(2, ["Denominación de la Empresa: OTRA SINTETICA S.R.L.  ACTIVIDADES VARIAS", "C.U.I.T: 30-70000000-1", "Inscripta en RPC 24 de octubre de 2023", "Inscripción RPC 24/10/2023 Tomo XV número 32 folios 175/178", "Modificaciones: no posee"]);

describe("datos de la sociedad desde el PDF del EECC anterior", () => {
    it("lee rótulos con el valor en la misma fila o en la siguiente", () => {
        const r = readEntityFromPdf(A);
        expect(r).toMatchObject({
            legalName: "EMPRESA SINTETICA S.A.S", cuit: "30700000001",
            legalAddress: "Calle Falsa 123", legalLocality: "Pueblo Sintético", legalProvince: "Santa Cruz",
            mainActivity: "Servicios sintéticos", secondaryActivities: "Venta de pruebas", duration: "99 años",
            statuteRegisteredOn: "2019-05-24", lastAmendmentOn: "2021-02-03", registryReference: "Tomo XI, número 6, folios 31/35",
            registryCorrelative: null, fyNumber: 6,
        });
    });
    it("otra redacción: inscripta en RPC, tomo y folios sueltos, sin modificaciones; corta el texto de la columna vecina", () => {
        const r = readEntityFromPdf(B);
        expect(r).toMatchObject({ legalName: "OTRA SINTETICA S.R.L.", statuteRegisteredOn: "2023-10-24", registryReference: "Tomo XV número 32 folios 175/178", noAmendments: true, lastAmendmentOn: null });
    });
    it("fechas en números y en palabras; inválidas no", () => {
        expect(findDate("el 3 de marzo de 2022")).toBe("2022-03-03");
        expect(findDate("1° de setiembre de 2020")).toBe("2020-09-01");
        expect(findDate("31/02/2020")).toBeNull();
        expect(findDate("05-07-21")).toBe("2021-07-05");
        expect(trimLegalName("ACME S.A. Actividad: comercio")).toBe("ACME S.A.");
    });
});

describe("propuesta para «Datos de la sociedad»", () => {
    const base = { client: { name: "EMPRESA SINTETICA SAS", cuit: "30-70000000-1", address: "Calle Falsa 123" }, arcaActivities: [{ code: "551010", description: "Alojamiento sintético" }, { code: "477000", description: "Venta sintética" }], lastFyEnd: "2024-06-30" };
    it("primero la ficha del cliente, lo que falta del PDF, y nunca pisa lo cargado", () => {
        const { suggestions, warnings } = suggestCorporate({ ...base, current: { duration: "50 años", legalProvince: "" }, pdf: { reading: readEntityFromPdf(A), sourceName: "anterior.pdf" } });
        const by = Object.fromEntries(suggestions.map((s) => [s.field, [s.value, s.source]]));
        expect(by.legalName).toEqual(["EMPRESA SINTETICA SAS", "PROFILE"]);
        expect(by.legalForm).toEqual(["SAS", "PROFILE"]);
        expect(by.legalAddress).toEqual(["Calle Falsa 123", "PROFILE"]);
        expect(by.mainActivity).toEqual(["Alojamiento sintético (551010)", "PROFILE"]);
        expect(by.secondaryActivities).toEqual(["Venta sintética (477000)", "PROFILE"]);
        expect(by.fiscalCloseDay).toEqual([30, "PROFILE"]);
        expect(by.fiscalCloseMonth).toEqual(["6", "PROFILE"]);
        expect(by.legalProvince).toEqual(["Santa Cruz", "PDF"]);
        expect(by.statuteRegisteredOn).toEqual(["2019-05-24", "PDF"]);
        expect(by.duration).toBeUndefined();
        expect(warnings).toEqual([]);
    });
    it("un PDF de otro CUIT no se usa", () => {
        const { suggestions, warnings } = suggestCorporate({ ...base, client: { ...base.client, cuit: "20-70000001-0" }, current: null, pdf: { reading: readEntityFromPdf(A), sourceName: "otro.pdf" } });
        expect(suggestions.every((s) => s.source === "PROFILE")).toBe(true);
        expect(warnings[0]).toMatch(/otro CUIT/);
    });
    it("tipo societario por la denominación", () => {
        expect(legalFormFromName("Hope S.A.S")).toBe("SAS");
        expect(legalFormFromName("EISA SRL")).toBe("SRL");
        expect(legalFormFromName("Asociación Civil Sintética")).toBe("CIVIL_ASSOCIATION");
        expect(legalFormFromName("Juan Sintético")).toBeNull();
    });
});
