import {calaConfiguration} from '@/lib/cala/config';
import { Prisma } from '@prisma/client';
import { CHECKOUT_SECONDS, activeBookingWhere, hotelToday, parseCalendarDate, validGuest, verifyAddon, validateAddonDates } from '@/lib/bookingPolicy';
export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { stripe } from '@/lib/stripe';
import prisma from '@/lib/prisma';
import { getBilingualText } from '@/lib/bilingual';
import { expandRecurringPricing } from '@/lib/pricing';
import { lodgingSelectionSchema, type LodgingSelection, lodgingDisplayName } from '@/lib/lodgings';
import { getLodgings, quoteLodging } from '@/lib/lodgings.server';
import { CouponError, couponsReady, stripeCouponFor, usableCoupon, type SiteCoupon } from '@/lib/coupons.server';
import { couponMessage } from '@/lib/coupons';
import { checkoutCancelUrl } from '@/lib/checkoutHolds.server';
import { getTourPricing } from '@/lib/tours.server';
import { activePricing, tourTotal } from '@/lib/tourPricing';

// ─── Simple in-memory rate limiter (per serverless instance) ───
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const RATE_LIMIT_MAX = 5; // max 5 checkout attempts per minute per IP

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  if (rateLimitMap.size > 10000) {
    for (const [key, value] of rateLimitMap) if (value.resetAt <= now) rateLimitMap.delete(key);
    if (rateLimitMap.size > 10000) return true;
  }
  const entry = rateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return false;
  }
  entry.count++;
  return entry.count > RATE_LIMIT_MAX;
}

export async function POST(req: Request) {
  try {
    // Rate limiting
    const clientIp = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() 
      || req.headers.get('x-real-ip') 
      || 'unknown';
    if (isRateLimited(clientIp)) {
      return NextResponse.json({ error: 'Demasiados intentos. Por favor, espera un momento.' }, { status: 429 });
    }

    const body = await req.json();
    const { checkIn, checkOut, guestName, guestEmail, guestPhone, totalPrice, accommodationTotal, addons = [], currency = 'mxn', lang = 'es' } = body;

    // ─── Input Validation ───
    if (!validGuest(guestName, guestEmail, guestPhone) || !guestPhone || !Array.isArray(addons) || addons.length > 100 ||
        currency !== 'mxn' || !['es', 'en'].includes(lang)) {
      return NextResponse.json({ error: 'Faltan datos requeridos' }, { status: 400 });
    }

    const checkInDate = parseCalendarDate(checkIn);
    const checkOutDate = parseCalendarDate(checkOut);
    if (!checkInDate || !checkOutDate || checkOutDate <= checkInDate || checkIn < hotelToday() ||
        checkOutDate.getTime() - checkInDate.getTime() > 366 * 86400000) {
      return NextResponse.json({ error: 'Fechas inválidas' }, { status: 400 });
    }

    // Validate totalPrice is a positive number
    if (typeof totalPrice !== 'number' || totalPrice <= 0 || !isFinite(totalPrice)) {
      return NextResponse.json({ error: 'Precio total inválido' }, { status: 400 });
    }

    if(!calaConfiguration().ready)return NextResponse.json({error:"Las reservas están en preparación. Contacta al alojamiento."},{status:503});
    const catalog = await getLodgings();
    // One or more lodgings: `rooms` (several rooms in one checkout) or the
    // single `lodgingId` older clients send.
    const requested: unknown[] = Array.isArray(body.rooms) ? body.rooms
      : body.lodgingId !== undefined ? [{lodgingId: body.lodgingId, adults: body.adults, children: body.children}] : [];
    const selections: LodgingSelection[] = [];
    if (catalog.length || requested.length) {
      for (const item of requested) {
        const parsed = lodgingSelectionSchema.safeParse(item);
        if (!parsed.success || !catalog.some(l => l.id === parsed.data.lodgingId)) return NextResponse.json({error: 'Selecciona un alojamiento y un número válido de huéspedes.'}, {status: 400});
        selections.push(parsed.data);
      }
      const kinds = selections.map(s => catalog.find(l => l.id === s.lodgingId)!.kind);
      if (!selections.length || selections.length > 12 || new Set(selections.map(s => s.lodgingId)).size !== selections.length || (selections.length > 1 && kinds.includes('whole_home')))
        return NextResponse.json({error: 'La combinación de habitaciones no es válida.'}, {status: 400});
    }
    const selection: LodgingSelection | null = selections[0] ?? null;
    const selectedLodging = selection ? catalog.find(l => l.id === selection.lodgingId) : undefined;
    const group = selections.length > 1;
    if (group && process.env.DATA_BACKEND === 'supabase') {
      const ready = await prisma.$queryRaw<Array<{ok: boolean}>>`SELECT to_regprocedure('site.accept_stripe_group_payment(integer[],text,text,bigint,text)') IS NOT NULL AS ok`;
      if (!ready[0]?.ok) return NextResponse.json({error: 'La reserva de varias habitaciones en un solo pago aún no está activa. Reserva cada habitación por separado o contacta al alojamiento.'}, {status: 503});
    }
    if (!process.env.STRIPE_SECRET_KEY?.trim()) return NextResponse.json({error: 'Los pagos están en preparación. Contacta al alojamiento para confirmar tu estancia.'}, {status: 503});
    let booking;
    
    // 1. Create a "PENDING" booking in the database inside a transaction (VULN-09: atomic check+create)
    try {
      const property = await prisma.property.findFirst({
        where: { isActive: true },
        include: { pricingRules: true }
      });
      if (!property) {
        return NextResponse.json({ error: 'Property not found' }, { status: 404 });
      }

      // ─── SERVER-SIDE PRICE VALIDATION (VULN-04) ───
      // Recalculate accommodation total from the database pricing rules
      const allPricingRules = expandRecurringPricing(property.pricingRules || []);
      let serverAccommodationTotal = 0;
      const current = new Date(checkInDate);
      const end = new Date(checkOutDate);
      while (current < end) {
        const rule = allPricingRules.find(r => {
          const d = new Date(r.date);
          return d.getUTCFullYear() === current.getUTCFullYear() &&
                 d.getUTCMonth() === current.getUTCMonth() &&
                 d.getUTCDate() === current.getUTCDate();
        });
        serverAccommodationTotal += rule ? rule.priceOverride : (property.basePrice || 15000);
        current.setUTCDate(current.getUTCDate() + 1);
      }

      let roomTotalsMinor: number[] = [];
      if (selection) {
        roomTotalsMinor = await Promise.all(selections.map(s => quoteLodging(s, checkInDate, checkOutDate)));
        serverAccommodationTotal = roomTotalsMinor.reduce((sum, value) => sum + value, 0) / 100;
      } else if(process.env.DATA_BACKEND==='supabase') {
        const quoted=await prisma.$queryRaw<Array<{total:bigint}>>`SELECT site.cala_quote(${property.id}::integer,${checkInDate}::date,${checkOutDate}::date) AS total`;
        if(!quoted[0])throw new Error('CALA_MAPPING_MISSING');
        serverAccommodationTotal=Number(quoted[0].total)/100;
      }
      // Validate accommodation price (allow 1% tolerance for rounding)
      const clientAccommodationTotal = accommodationTotal ?? totalPrice;
      if (typeof clientAccommodationTotal !== 'number' || !Number.isFinite(clientAccommodationTotal)) {
        return NextResponse.json({ error: 'Precio inválido' }, { status: 400 });
      }
      if (Math.abs(serverAccommodationTotal - clientAccommodationTotal) > serverAccommodationTotal * 0.01 + 1) {
        console.warn('[Checkout] Price mismatch detected:', { server: serverAccommodationTotal, client: clientAccommodationTotal });
        return NextResponse.json({ 
          error: 'Los precios han cambiado. Por favor, recarga la página e intenta de nuevo.' 
        }, { status: 409 });
      }

      // Use server-calculated price for the actual charge
      const verifiedAccommodationTotal = serverAccommodationTotal;

      const [food, tours, tourPricing] = await Promise.all([
        prisma.servicePricing.findMany({ where: { isActive: true } }),
        prisma.tourDestination.findMany({ where: { isActive: true } }),
        getTourPricing(),
      ]);
      let verifiedAddons;
      try {
        verifiedAddons = addons.map(addon => verifyAddon(addon, food, tours.map(tour => ({
          ...tour, price: tour.pricePerPax,
          ...(activePricing(tourPricing) ? { totalFor: (people: number) => tourTotal(tourPricing, tour.pricePerPax, people) } : {}),
        }))));
        if(selection)validateAddonDates(verifiedAddons,checkIn,checkOut);
      } catch {
        return NextResponse.json({ error: 'Servicios adicionales inválidos' }, { status: 400 });
      }
      if (verifiedAddons.some(addon => addon.type.startsWith('TOUR_') && (addon.quantity < property.minTourPax || addon.quantity > property.maxTourPax))) {
        return NextResponse.json({ error: 'Número de pasajeros inválido' }, { status: 400 });
      }
      const serverAddonTotal = verifiedAddons.reduce((sum, addon) => sum + addon.price, 0);

      const serverGrandTotal = verifiedAccommodationTotal + serverAddonTotal;
      if (Math.abs(serverGrandTotal - totalPrice) > 0.01) {
        return NextResponse.json({ error: 'Los precios han cambiado. Recarga la página.' }, { status: 409 });
      }

      // ─── COUPON (CALA → Cupones) ───
      // Validated here against the server total; Stripe applies the discount.
      const couponCode = typeof body.couponCode === 'string' && body.couponCode.trim() ? body.couponCode : null;
      const orderMinor = Math.round(serverGrandTotal * 100);
      // Order as a per-night coupon sees it: stay only, nights and rooms.
      const couponOrder = {
        totalMinor: orderMinor,
        lodgingMinor: Math.round(verifiedAccommodationTotal * 100),
        nights: Math.round((checkOutDate.getTime() - checkInDate.getTime()) / 86400000),
        rooms: Math.max(1, selections.length),
      };
      let applied: { coupon: SiteCoupon; discountMinor: number } | null = null;
      if (couponCode) {
        try {
          if (!(await couponsReady())) throw new CouponError('INVALID');
          applied = await usableCoupon(couponCode, couponOrder);
        } catch (error) {
          if (error instanceof CouponError) return NextResponse.json({ error: couponMessage(error.reason, lang, error.detail), coupon: error.reason }, { status: 400 });
          throw error;
        }
      }
      const couponNote = applied ? `Cupón ${applied.coupon.code} aplicado: -$${(applied.discountMinor / 100).toLocaleString('en-US')} MXN.` : '';

      // VULN-09: Use transaction to atomically check availability + create booking
      booking = await prisma.$transaction(async (tx) => {
        if(process.env.DATA_BACKEND==='supabase')await tx.$queryRaw`SELECT site.lock_property(${property.id}::integer)`;
        // Serialize all availability checks for this property, including concurrent checkouts.
        if(process.env.DATA_BACKEND==='supabase') await tx.$queryRaw`SELECT id FROM site.properties WHERE id = ${property.id} FOR UPDATE`;
        else await tx.$queryRaw`SELECT id FROM properties WHERE id = ${property.id} FOR UPDATE`;

        if (selection) {
          for (const [i, s] of selections.entries())
            if ((await quoteLodging(s, checkInDate, checkOutDate, tx)) !== roomTotalsMinor[i]) throw new Error('PRICE_CHANGED');
        } else if(process.env.DATA_BACKEND==='supabase') {
          const quoted=await tx.$queryRaw<Array<{total:bigint}>>`SELECT site.cala_quote(${property.id}::integer,${checkInDate}::date,${checkOutDate}::date) AS total`;
          if(Number(quoted[0]?.total)/100!==verifiedAccommodationTotal)throw new Error('PRICE_CHANGED');
        }
        // Checkouts are serialized by the lock above, so a coupon cannot exceed its limit of uses.
        if (applied) applied = await usableCoupon(applied.coupon.code, couponOrder, tx);
        // Check for overlapping bookings or blocks (inside transaction for atomicity)
        const overlappingBookings = selection ? [] : await tx.booking.findMany({
          where: {
            propertyId: property.id,
            ...activeBookingWhere(),
            checkIn: { lte: checkOutDate },
            checkOut: { gte: checkInDate }
          }
        });

        const overlappingBlocks = selection ? [] : await tx.blockedDate.findMany({
          where: {
            propertyId: property.id,
            startDate: { lte: checkOutDate },
            endDate: { gte: checkInDate }
          }
        });

        if (overlappingBookings.length > 0 || overlappingBlocks.length > 0) {
          throw new Error('DATES_UNAVAILABLE');
        }

        const groupNote = group ? `Reserva web de ${selections.length} habitaciones (un solo pago): ${selections.map(s => `${lodgingDisplayName(catalog.find(l => l.id === s.lodgingId)!, 'es')} (${s.adults} adultos, ${s.children} menores)`).join('; ')}.` : '';
        const created = await tx.booking.create({
          data: {
            propertyId: property.id,
            checkIn: checkInDate,
            checkOut: checkOutDate,
            guestName,
            guestEmail,
            guestPhone,
            // Each room is its own booking; extras stay with the first one.
            totalPrice: group ? roomTotalsMinor[0] / 100 + serverAddonTotal : serverGrandTotal,
            payment_status: 'PENDING',
            origin: 'WEBSITE',
            // Language of the invoice, the e-mails and the CALA guest profile.
            invoiceLanguage: lang,
            ...(selectedLodging ? {notes: [`Alojamiento: ${lodgingDisplayName(selectedLodging, lang)}. Huéspedes: ${selection!.adults} adultos, ${selection!.children} menores.`, groupNote, couponNote].filter(Boolean).join('\n')} : couponNote ? {notes: couponNote} : {}),
            addons: {
              create: verifiedAddons.map((a: any) => ({
                type: a.type,
                quantity: a.quantity,
                details: a.details || null,
                price: a.price
              }))
            }
          }
        });
        if (selection) await tx.$executeRaw`INSERT INTO site.booking_lodging(booking_id,lodging_id,adults,children) VALUES(${created.id}::integer,${selection.lodgingId}::uuid,${selection.adults}::integer,${selection.children}::integer)`;
        const linked: number[] = [];
        for (const [i, s] of selections.entries()) {
          if (i === 0) continue;
          const lodging = catalog.find(l => l.id === s.lodgingId)!;
          const room = await tx.booking.create({data: {
            propertyId: property.id, checkIn: checkInDate, checkOut: checkOutDate, guestName, guestEmail, guestPhone,
            totalPrice: roomTotalsMinor[i] / 100, payment_status: 'PENDING', origin: 'WEBSITE', invoiceLanguage: lang,
            notes: `Alojamiento: ${lodgingDisplayName(lodging, lang)}. Huéspedes: ${s.adults} adultos, ${s.children} menores.\nParte de la reserva web #${created.id}. ${groupNote}`,
          }});
          await tx.$executeRaw`INSERT INTO site.booking_lodging(booking_id,lodging_id,adults,children) VALUES(${room.id}::integer,${s.lodgingId}::uuid,${s.adults}::integer,${s.children}::integer)`;
          linked.push(room.id);
        }
        // Holds one use of the coupon until the checkout is paid or expires.
        if (applied) await tx.$executeRaw`INSERT INTO site.coupon_redemptions(coupon_id,code,booking_id,session_id,discount_minor) VALUES(${applied.coupon.id}::integer,${applied.coupon.code},${created.id}::integer,${'booking:' + created.id},${applied.discountMinor}::bigint)`;
        return {...created, linked};
      }, { isolationLevel: process.env.DATA_BACKEND==='supabase' ? Prisma.TransactionIsolationLevel.ReadCommitted : Prisma.TransactionIsolationLevel.Serializable });

      // 2. Create Stripe Checkout Session
      try {
        const origin = new URL(req.url).origin;
        
        const session = await stripe.checkout.sessions.create({
          // A CALA coupon is applied as a Stripe discount; otherwise Stripe's own promotion codes stay available.
          ...(applied ? { discounts: [{ coupon: await stripeCouponFor(applied.coupon, applied.discountMinor) }] } : { allow_promotion_codes: true }),
          expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_SECONDS,
          payment_method_types: ['card'],
          line_items: [
            ...(selections.length ? selections.map((s, i) => ({ lodging: catalog.find(l => l.id === s.lodgingId)!, amount: roomTotalsMinor[i] })) : [{ lodging: undefined, amount: Math.round(verifiedAccommodationTotal * 100) }]).map(({ lodging, amount }) => ({
              price_data: {
                currency: currency.toLowerCase(),
                product_data: {
                  name: lodging ? `${lodgingDisplayName(lodging, lang)} · Casa Caballo Soñador` : 'Reserva / Booking - Casa Caballo Soñador',
                  description: `Fechas / Dates: ${checkInDate.toLocaleDateString('es-MX', { timeZone: 'UTC' })} al / to ${checkOutDate.toLocaleDateString('es-MX', { timeZone: 'UTC' })}`,
                },
                unit_amount: amount, // Stripe expects cents
              },
              quantity: 1,
            })),
            ...verifiedAddons.filter(a => a.price > 0).map((a) => ({
              price_data: {
                currency: currency.toLowerCase(),
                product_data: {
                  // A group-priced tour is one line: "<tour> · 3 personas".
                  name: (a.name ? getBilingualText(a.name) : `Extra: ${getBilingualText(a.type)}`) + (a.flat ? ` · ${a.quantity} ${lang === 'en' ? (a.quantity === 1 ? 'person' : 'people') : (a.quantity === 1 ? 'persona' : 'personas')}` : ''),
                },
                unit_amount: Math.round((a.flat ? a.price : a.unitPrice) * 100),
              },
              quantity: a.flat ? 1 : a.quantity || 1,
            }))
          ],
          mode: 'payment',
          success_url: `${origin}/${lang}/checkout/success/?session_id={CHECKOUT_SESSION_ID}&booking_id=${booking.id}`,
          cancel_url: checkoutCancelUrl(origin, 'b', booking.id, `/${lang}/`),
          customer_email: guestEmail,
          metadata: {
            bookingId: booking.id.toString(),
            ...(selection ? {lodgingId: selection.lodgingId} : {}),
            ...(booking.linked.length ? {groupBookingIds: [booking.id, ...booking.linked].join(',')} : {}),
            ...(applied ? {couponCode: applied.coupon.code, couponId: String(applied.coupon.id)} : {}),
          },
        });
        if (applied) await prisma.$executeRaw`UPDATE site.coupon_redemptions SET session_id=${session.id} WHERE session_id=${'booking:' + booking.id}`;

        if (booking.linked.length) {
          // The group payment matches every room by its external id; without them it could not be confirmed.
          await prisma.$transaction([
            prisma.booking.update({ where: { id: booking.id }, data: { externalId: session.id } }),
            ...booking.linked.map(id => prisma.booking.update({ where: { id }, data: { externalId: `${session.id}#${id}` } })),
          ]);
        } else try {
          await prisma.booking.update({ where: { id: booking.id }, data: { externalId: session.id } });
        } catch (error) {
          console.error('[Checkout] Could not persist session identifier; webhook metadata will reconcile it', error);
        }
        return NextResponse.json({ url: session.url });
      } catch (stripeError: any) {
        console.error('[Checkout Stripe Error]:', stripeError);
        // Retain failed checkout details for the administrator.
        try {
          await prisma.booking.updateMany({ where: { id: { in: [booking.id, ...booking.linked] }, payment_status: 'PENDING' }, data: { payment_status: 'FAILED' } });
        } catch (e) {
          console.error('Failed to cleanup booking after stripe error', e);
        }
        if (applied) await prisma.$executeRaw`UPDATE site.coupon_redemptions SET status='expired' WHERE session_id=${'booking:' + booking.id}`.catch(() => undefined);
        return NextResponse.json({ error: 'Error al inicializar el pago con Stripe.' }, { status: 502 });
      }
    } catch (dbError: any) {
      // The coupon ran out (or was switched off) while this checkout was being prepared.
      if (dbError instanceof CouponError) return NextResponse.json({ error: couponMessage(dbError.reason, lang, dbError.detail), coupon: dbError.reason }, { status: 400 });
      if (/DATES_UNAVAILABLE|UNIT_CONFLICT|NO_AVAILABILITY|LODGING_RULES|LODGING_SALES_CLOSED|RATE_RESTRICTION|PRICE_CHANGED|DEPARTURE_CLOSED/.test(String(dbError.meta?.message || dbError.message))) {
        return NextResponse.json({ 
          error: 'La estancia ya no está disponible con esas fechas, reglas o precio. Revisa tu selección.'
        }, { status: 409 });
      }
      console.error('[Checkout DB Error]', /^P\d{4}$/.test(dbError.code || '') ? dbError.code : 'DATABASE_OPERATION_FAILED');
      return NextResponse.json({ 
        error: 'Error al conectar con la base de datos. Por favor, inténtalo de nuevo en unos minutos.' 
      }, { status: 503 });
    }
    
  } catch (err: any) {
    if (err instanceof SyntaxError) return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
    console.error('[Checkout General Error]:', err);
    return NextResponse.json({ error: 'Ocurrió un error inesperado.' }, { status: 500 });
  }
}
