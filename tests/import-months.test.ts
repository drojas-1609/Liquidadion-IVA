import {it,expect} from "vitest";
import {calendar} from "../lib/libro-iva-import/months";
import {parsePortalDownload} from "../lib/libro-iva-import/portal-csv";
import {buildImportPreview} from "../lib/libro-iva-import/build";
import {cuit,portalCsv} from "./helpers/libro-iva-synth";
import {DEFAULT_PERIOD_VAT_SETTINGS as settings} from "../lib/invoice-model";
const period={month:11,year:2026};
const monthFor=calendar([{...period,id:"nov",status:"OPEN",vatSettings:null},{...period,month:10,id:"oct",status:"CLOSED",vatSettings:null}]);
it.each(["SALES","PURCHASES"] as const)("distribuye filas mixtas de %s",category=>{
 const raw=[9,10,11,12].map(m=>({date:"2026-"+String(m).padStart(2,"0")+"-03",code:1,pos:7,number:m,doc:cuit("3072222222"),name:"EMPRESA SA",total:"1210.00",computableCredit:"210.00",rates:{"21":["1000.00","210.00"] as [string,string]}}));
 const f=parsePortalDownload(portalCsv(category,raw),category);
 const result=buildImportPreview({category,period,settings,monthFor,existingKeys:new Set(),source:"PORTAL_CSV"},f.vouchers,f.aliquots);
 expect(result.rows.map(r=>[r.status,r.destination?.status])).toEqual([["REVIEW","review"],["REVIEW","closed"],["OK","use"],["OK","create"]]);
});
