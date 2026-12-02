import { describe, expect, it } from 'vitest';
import { formatMoney } from '../../src/shared/components/StatusText.tsx';
import { translations } from '../../src/shared/i18n/translations.ts';
import {
  DEFAULT_VILLAGE_EN,
  DEFAULT_VILLAGE_TA,
  isDefaultVillageName,
} from '../../src/shared/location.ts';

describe('shared helpers & i18n integrity', () => {
  it('recognizes default Thirumangalakudi village names in English, Tamil, and blank input', () => {
    expect(isDefaultVillageName('')).toBe(true);
    expect(isDefaultVillageName(null)).toBe(true);
    expect(isDefaultVillageName(DEFAULT_VILLAGE_EN)).toBe(true);
    expect(isDefaultVillageName('  thirumangalakudi  ')).toBe(true);
    expect(isDefaultVillageName(DEFAULT_VILLAGE_TA)).toBe(true);
    expect(isDefaultVillageName('Dubai')).toBe(false);
    expect(isDefaultVillageName('Chennai')).toBe(false);
  });

  it('formats INR and AED currency values consistently', () => {
    expect(formatMoney(25000, 'INR')).toBe('INR 25,000.00');
    expect(formatMoney('125.5', 'AED')).toBe('AED 125.50');
    expect(formatMoney(null, 'INR')).toBe('INR 0.00');
    expect(formatMoney(undefined, 'AED')).toBe('AED 0.00');
  });

  it('maintains parity between English and Tamil translation keys', () => {
    const enKeys = Object.keys(translations.en).sort();
    const taKeys = Object.keys(translations.ta).sort();
    expect(taKeys).toEqual(enKeys);

    const enRoleKeys = Object.keys(translations.en.roles).sort();
    const taRoleKeys = Object.keys(translations.ta.roles).sort();
    expect(taRoleKeys).toEqual(enRoleKeys);
  });
});
