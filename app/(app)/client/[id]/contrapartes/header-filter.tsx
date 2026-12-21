"use client";

/** Filtro en el título de una columna: al elegir, envía el formulario de búsqueda (GET). */
export function HeaderFilter({ form, name, label, value, options }: { form: string; name: string; label: string; value: string; options: { value: string; label: string }[] }) {
    return (
        <select form={form} name={name} defaultValue={value} aria-label={`Filtrar por ${label}`} style={{ display: "block", marginTop: "var(--spacing-xs)", maxWidth: "100%", fontWeight: "normal" }}
            onChange={(e) => e.currentTarget.form?.requestSubmit()}>
            <option value="">Todas</option>
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
    );
}
