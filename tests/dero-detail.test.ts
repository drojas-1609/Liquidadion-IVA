import {it,expect} from "vitest";
import {classifyDetail} from "../lib/dero-detail";
const activity={code:"692000",description:"Servicios de contabilidad",nomenclator:"NAES",nomenclatorJurisdiction:""};
const profile={activities:[activity],jurisdictions:[],iibbRegistration:"CONVENIO_MULTILATERAL",posActivities:[]};
it("asigna cuando todos los conceptos coinciden",()=>expect(classifyDetail(["Liquidación de IVA","Honorarios contables"],profile,5)?.code).toBe("692000"));
it("no clasifica con CLAE",()=>expect(classifyDetail(["Honorarios contables"],{...profile,activities:[{...activity,nomenclator:"CLAE"}]},5)?.code).toBeNull());
it("no fuerza conceptos mixtos ni genéricos",()=>expect(classifyDetail(["Honorarios contables","Servicio profesional"],profile,5)?.code).toBeNull());
it("no pisa un PDV contradictorio",()=>expect(classifyDetail(["Honorarios contables"],{...profile,posActivities:[{pointOfSale:5,activityCode:"682091"}]},5)?.code).toBeNull());
