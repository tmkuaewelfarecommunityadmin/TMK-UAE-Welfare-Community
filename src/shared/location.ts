export const DEFAULT_VILLAGE_EN = 'Thirumangalakudi';
export const DEFAULT_VILLAGE_TA = 'திருமங்கலக்குடி';

export interface StreetOption {
  id: string;
  nameEn: string;
  nameTa: string;
  status: 'active' | 'inactive';
}

export function isDefaultVillageName(value?: string | null): boolean {
  const normalized = (value || '').trim().toLowerCase();
  return (
    normalized === '' ||
    normalized === DEFAULT_VILLAGE_EN.toLowerCase() ||
    normalized === DEFAULT_VILLAGE_TA
  );
}
