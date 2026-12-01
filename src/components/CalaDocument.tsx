import "@/app/globals.css";
import type { ReactNode } from "react";
import { fontVariables } from "@/lib/fonts";

/**
 * <html>/<body> for the private CALA routes (/admin, /cala). The public site has
 * its own root layout in src/app/[lang]/layout.tsx so it can be served static;
 * crossing between the two is a full page load, which the CSP header needs anyway.
 */
export function CalaDocument({ lang, children }: { lang: "es" | "en"; children: ReactNode }) {
  return (
    <html lang={lang} className={fontVariables}>
      <body className="cala-admin">{children}</body>
    </html>
  );
}
