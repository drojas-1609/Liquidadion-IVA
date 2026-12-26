import { COUNTRY_NAMES, treatyHint } from "@/lib/income-tax/treaties";

export function CountryField({ value, onChange }: { value: string | undefined; onChange: (v: string | undefined) => void }) {
    return (
        <>
            <label className="field"><span>País</span><select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}><option value="">Elegí el país</option>{COUNTRY_NAMES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
            {value && <p style={{ flexBasis: "100%", margin: 0 }}>{treatyHint(value)}</p>}
        </>
    );
}
