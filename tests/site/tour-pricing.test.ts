import { test, expect } from 'vitest';
import { pricingLines, tourTotal, type TourPricing } from '../../src/lib/tourPricing';
import { verifyAddon } from '../../src/lib/bookingPolicy';

const group: TourPricing = { enabled: true, basePrice: 1000, basePeople: 2, extraPrice: 500, note: { es: '', en: '' } };
const money = (n: number) => `$${n.toLocaleString('en-US')} MXN`;

test('group price: $1,000 for the first two people, $500 for each additional one', () => {
  expect([1, 2, 3, 4, 5].map(n => tourTotal(group, 700, n))).toEqual([1000, 1000, 1500, 2000, 2500]);
  expect(tourTotal(group, 700, 0)).toBe(0);
});

test('switched off (or not migrated) each tour keeps its price per person', () => {
  expect(tourTotal({ ...group, enabled: false }, 700, 3)).toBe(2100);
  expect(tourTotal(null, 700, 3)).toBe(2100);
  expect(pricingLines(null, 'en', money)).toEqual([]);
});

test('the Pricing box reads naturally in both languages', () => {
  expect(pricingLines(group, 'en', money)).toEqual(['$1,000 MXN for the first 2 people', '+ $500 MXN for each additional person']);
  expect(pricingLines({ ...group, note: { es: 'Precio por tour', en: 'Price per tour' } }, 'es', money)).toEqual([
    '$1,000 MXN por las primeras 2 personas',
    '+ $500 MXN por cada persona adicional',
    'Precio por tour',
  ]);
});

test('checkout charges the group total, not price × people', () => {
  const tour = { id: 7, name: 'Ojo de Agua', price: 700, isActive: true, totalFor: (n: number) => tourTotal(group, 700, n) };
  const item = verifyAddon({ type: 'TOUR_7_2027-01-02', quantity: 3 }, [], [tour]);
  expect(item).toMatchObject({ price: 1500, quantity: 3, flat: true });
  const perPerson = verifyAddon({ type: 'TOUR_7_2027-01-02', quantity: 3 }, [], [{ ...tour, totalFor: undefined }]);
  expect(perPerson).toMatchObject({ price: 2100, unitPrice: 700 });
  expect(perPerson.flat).toBeUndefined();
});
