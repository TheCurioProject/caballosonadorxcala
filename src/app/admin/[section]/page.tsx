import {notFound} from "next/navigation";
const sections = ["inicio", "calendario", "reservas", "inbox", "huespedes", "inventario", "tarifas", "precios", "canales", "limpieza", "mantenimiento", "finanzas", "plantillas", "mercado", "automatizaciones", "actividad", "equipo", "ajustes", "sistema", "onboarding"];
export default async function Page({params}:{params:Promise<{section:string}>}) {if(!sections.includes((await params).section))notFound();return null;}
