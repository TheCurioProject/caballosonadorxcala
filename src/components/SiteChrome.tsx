"use client";
import { useEffect, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import Navigation from "@/components/Navigation";
import { BookingProvider } from "@/context/BookingContext";
import { LoadingScreen } from "@/components/ui/LoadingScreen";
import { CookieConsent } from "@/components/ui/CookieConsent";
import { DictionaryProvider } from "@/i18n/DictionaryContext";
import type { getDictionary } from "@/i18n/dictionaries";

/** Public-site chrome (navigation, booking state, cookie banner). CALA has its own root layout. */
export function SiteChrome({
  children,
  dict,
}: {
  children: ReactNode;
  dict: Awaited<ReturnType<typeof getDictionary>>;
}) {
  const pathname = usePathname();
  useEffect(() => {
    const lang = pathname.split("/")[1];
    if (lang !== "es" && lang !== "en") return;
    // The proxy no longer runs on cached public pages: remember the language here,
    // so a later visit to "/" opens it (same cookie the proxy reads).
    if (!document.cookie.split("; ").includes(`NEXT_LOCALE=${lang}`))
      document.cookie = `NEXT_LOCALE=${lang}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
    // Old Stripe return links (/es/?success=true&session_id=…): the cached home page
    // no longer reads the query, so hand them to the success page that verifies payment.
    const query = new URLSearchParams(location.search);
    const session = query.get("session_id");
    if (pathname === `/${lang}/` && query.get("success") === "true" && session) {
      const target = new URLSearchParams({ session_id: session });
      const booking = query.get("booking_id");
      if (booking) target.set("booking_id", booking);
      location.replace(`/${lang}/checkout/success/?${target}`);
    }
  }, [pathname]);
  return (
    <DictionaryProvider dict={dict}>
      <BookingProvider>
        <LoadingScreen />
        <Navigation />
        <main className="min-h-screen">{children}</main>
        <CookieConsent />
      </BookingProvider>
    </DictionaryProvider>
  );
}
