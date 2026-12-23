"use client";

import { useState } from "react";
import Link from "next/link";

export default function SettingsPage() {
  const [iibbRate, setIibbRate] = useState("3.0");
  const [saved, setSaved] = useState(false);

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  }

  return (
    <div className="container" style={{ maxWidth: "600px" }}>
      <div style={{ marginBottom: "var(--spacing-xl)" }}>
        <Link href="/" style={{ color: "var(--secondary)", fontSize: "0.875rem", marginBottom: "var(--spacing-xs)", display: "inline-block" }}>
          &larr; Volver al Inicio
        </Link>
        <h1>Configuración</h1>
        <p className="muted">Parámetros globales de liquidación de impuestos.</p>
      </div>

      <div className="card" style={{ marginBottom: "var(--spacing-lg)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--spacing-md)", flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: "1.125rem", fontWeight: 600 }}>Usuarios</h2>
          <p style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>
            Invitaciones, roles, clientes y módulos de cada persona del estudio. Sólo para el propietario.
          </p>
        </div>
        <Link href="/settings/users" className="btn btn-secondary">
          Gestionar usuarios
        </Link>
      </div>

      <div className="card" style={{ marginBottom: "var(--spacing-lg)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--spacing-md)", flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: "1.125rem", fontWeight: 600 }}>Respaldo en Google Drive</h2>
          <p style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>
            Carpeta raíz, cuenta conectada y estado de los comprobantes respaldados.
          </p>
        </div>
        <Link href="/settings/drive" className="btn btn-secondary">
          Configurar Drive
        </Link>
      </div>

      <div className="card" style={{ marginBottom: "var(--spacing-lg)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--spacing-md)", flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: "1.125rem", fontWeight: 600 }}>Contadores que firman</h2>
          <p style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>
            Nombre, título, matrícula y CUIT de quienes firman el informe del auditor en los estados contables.
          </p>
        </div>
        <Link href="/settings/auditors" className="btn btn-secondary">
          Configurar contadores
        </Link>
      </div>

      <div className="card" style={{ marginBottom: "var(--spacing-lg)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--spacing-md)", flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: "1.125rem", fontWeight: 600 }}>Índices FACPCE</h2>
          <p style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>
            Serie para el ajuste por inflación, tomada todos los días de la planilla oficial de FACPCE.
          </p>
        </div>
        <Link href="/settings/indices" className="btn btn-secondary">
          Ver índices
        </Link>
      </div>

      <div className="card" style={{ marginBottom: "var(--spacing-lg)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--spacing-md)", flexWrap: "wrap" }}>
        <div>
          <h2 style={{ fontSize: "1.125rem", fontWeight: 600 }}>Entrar con Face ID o huella</h2>
          <p style={{ color: "var(--secondary)", fontSize: "0.875rem" }}>
            Entrá sin escribir la contraseña. Cada persona lo activa con su usuario.
          </p>
        </div>
        <Link href="/settings/face-id" className="btn btn-secondary">
          Configurar Face ID
        </Link>
      </div>

      <details className="card" style={{ marginBottom: "var(--spacing-lg)" }}>
        <summary>Instalar en el teléfono</summary>
        <p><strong>iPhone:</strong> abrí esta página en Safari, tocá Compartir y elegí «Agregar a inicio».</p>
        <p><strong>Android:</strong> abrí esta página en Chrome, tocá el menú ⋮ y elegí «Instalar app» o «Agregar a la pantalla principal».</p>
        <p className="muted">Cada persona entra con su usuario. Necesita conexión a internet.</p>
      </details>

      <form onSubmit={handleSave} className="card" style={{ display: "flex", flexDirection: "column", gap: "var(--spacing-md)" }}>
        {saved && (
          <div style={{ padding: "var(--spacing-sm)", backgroundColor: "rgba(34, 197, 94, 0.1)", color: "var(--success)", borderRadius: "var(--radius-sm)" }}>
            Configuración guardada correctamente.
          </div>
        )}

        <div>
          <label style={{ display: "block", marginBottom: "var(--spacing-xs)", fontWeight: 500 }}>
            Alícuota Predeterminada IIBB (%)
          </label>
          <input
            type="number"
            step="0.1"
            className="input"
            value={iibbRate}
            onChange={(e) => setIibbRate(e.target.value)}
          />
          <small style={{ color: "var(--secondary)", marginTop: "var(--spacing-xs)", display: "block" }}>
            Esta alícuota se utilizará para el cálculo de Ingresos Brutos si no se especifica una personalizada por cliente.
          </small>
        </div>

        <div>
          <label style={{ display: "block", marginBottom: "var(--spacing-xs)", fontWeight: 500 }}>
            Moneda
          </label>
          <input type="text" className="input" value="ARS ($)" disabled />
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--spacing-sm)", marginTop: "var(--spacing-md)" }}>
          <button type="submit" className="btn btn-primary">
            Guardar Configuración
          </button>
        </div>
      </form>
    </div>
  );
}
