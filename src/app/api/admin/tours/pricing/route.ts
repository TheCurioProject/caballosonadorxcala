import { NextResponse } from 'next/server';
import { getSession } from '@/lib/auth';
import { revalidatePublicSite } from '@/lib/revalidatePublic';
import { getTourPricing, saveTourPricing, tourPricingInput } from '@/lib/tours.server';

export const dynamic = 'force-dynamic';

const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

/** The price shared by every tour (CALA → ATV Tours → Precio de los tours). */
export async function GET() {
  if (!(await getSession())) return unauthorized();
  try {
    const pricing = await getTourPricing();
    if (!pricing) return NextResponse.json({ error: 'El precio por grupo aún no está activado en la base de datos.', code: 'PRICING_PENDING' }, { status: 503 });
    return NextResponse.json(pricing);
  } catch (error) {
    console.error('Error fetching tour pricing:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  if (!(await getSession())) return unauthorized();
  try {
    const parsed = tourPricingInput.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: 'Revisa los precios.' }, { status: 400 });
    if (!(await getTourPricing())) return NextResponse.json({ error: 'El precio por grupo aún no está activado en la base de datos.', code: 'PRICING_PENDING' }, { status: 503 });
    await saveTourPricing(parsed.data);
    revalidatePublicSite();
    return NextResponse.json(await getTourPricing());
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
    console.error('Error saving tour pricing:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
