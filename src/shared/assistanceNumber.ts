const ISO_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const SIMPLE_REQUEST_NUMBER_REGEX = /^(\d{4})(\d{2})(\d{2})(\d{6})$/;

export function getUtcDatePrefix(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10).replace(/-/g, '');
}

export function getUtcDateIso(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function formatAssistanceRequestNumber(datePrefix: string, sequence: number): string {
  const normalizedPrefix = datePrefix.replace(/\D/g, '').slice(0, 8);
  const seqInt = Math.max(1, Math.floor(sequence));
  return `${normalizedPrefix}${String(seqInt).padStart(6, '0')}`;
}

export function isValidCalendarIsoDate(value: string): boolean {
  const m = ISO_DATE_ONLY_REGEX.exec(value.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

export function buildRequestNumberFromDateAndSequence(
  requestDate: string,
  sequenceInput: string
): string | null {
  const trimmedDate = String(requestDate || '').trim();
  if (!isValidCalendarIsoDate(trimmedDate)) return null;

  const trimmedSeq = String(sequenceInput || '').trim();
  if (!/^\d{1,6}$/.test(trimmedSeq)) return null;
  const seqNum = Number(trimmedSeq);
  if (!Number.isInteger(seqNum) || seqNum < 1 || seqNum > 999999) return null;

  return `${trimmedDate.replace(/-/g, '')}${String(seqNum).padStart(6, '0')}`;
}

export function parseSimpleRequestNumber(
  requestNumber: string
): { requestDate: string; sequenceNumber: string } | null {
  const m = SIMPLE_REQUEST_NUMBER_REGEX.exec(String(requestNumber || '').trim());
  if (!m) return null;
  const requestDate = `${m[1]}-${m[2]}-${m[3]}`;
  if (!isValidCalendarIsoDate(requestDate)) return null;
  return {
    requestDate,
    sequenceNumber: m[4],
  };
}
