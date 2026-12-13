"use client";
import type { ReactNode } from "react";
import { Icon } from "@/cala/components/ui/primitives";

/** Loading and error of a view, in one line. */
export function Pending({ error, reload }: { error: string; reload: () => Promise<void> }) {
  return error ? (
    <div className="notice error" role="alert">
      <span>{error}</span>
      <button className="button secondary" onClick={() => void reload()}>
        Reintentar
      </button>
    </div>
  ) : (
    <p className="muted" role="status">
      Cargando…
    </p>
  );
}

export function Panel({ title, action, children, empty }: { title: string; action?: ReactNode; children?: ReactNode; empty?: string | false }) {
  return (
    <section className="panel platform-panel">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {empty ? <p className="muted">{empty}</p> : children}
    </section>
  );
}

export function Filters({ options, value, onChange, label }: { options: [string, string][]; value: string; onChange: (value: string) => void; label: string }) {
  return (
    <div className="platform-filters" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} aria-pressed={value === key} className={value === key ? "active" : ""} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Health({ ok, label, detail }: { ok: boolean | "warn"; label: string; detail?: ReactNode }) {
  return (
    <li className={`platform-health ${ok === true ? "ok" : ok === "warn" ? "warn" : "bad"}`}>
      <Icon name={ok === true ? "success-circle" : ok === "warn" ? "warning" : "error-circle"} size={19} />
      <span>
        <strong>{label}</strong>
        {detail && <small>{detail}</small>}
      </span>
    </li>
  );
}
