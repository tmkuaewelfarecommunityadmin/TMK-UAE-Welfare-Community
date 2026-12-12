import { describe, expect, it } from 'vitest';
import {
  buildRequestNumberFromDateAndSequence,
  formatAssistanceRequestNumber,
  getUtcDatePrefix,
  parseSimpleRequestNumber,
} from '../../src/shared/assistanceNumber.ts';

describe('Assistance request number <YEAR><MONTH><DATE><sixdigitsequencenumber> helpers', () => {
  it('formats YYYYMMDD plus zero-padded 6-digit sequence number', () => {
    const dt = new Date('2026-12-12T08:30:00.000Z');
    const prefix = getUtcDatePrefix(dt);
    expect(prefix).toBe('20261212');
    expect(formatAssistanceRequestNumber(prefix, 1)).toBe('20261212000001');
    expect(formatAssistanceRequestNumber(prefix, 42)).toBe('20261212000042');
    expect(formatAssistanceRequestNumber(prefix, 123456)).toBe('20261212123456');
  });

  it('builds valid tracking number from requestDate + 1..6 digit sequence and rejects invalid inputs', () => {
    expect(buildRequestNumberFromDateAndSequence('2026-12-12', '1')).toBe('20261212000001');
    expect(buildRequestNumberFromDateAndSequence('2026-12-12', '000099')).toBe('20261212000099');
    expect(buildRequestNumberFromDateAndSequence('2026-02-30', '000001')).toBeNull();
    expect(buildRequestNumberFromDateAndSequence('2026-13-01', '000001')).toBeNull();
    expect(buildRequestNumberFromDateAndSequence('2026-12-12', '0')).toBeNull();
    expect(buildRequestNumberFromDateAndSequence('2026-12-12', '000000')).toBeNull();
    expect(buildRequestNumberFromDateAndSequence('2026-12-12', '1234567')).toBeNull();
    expect(buildRequestNumberFromDateAndSequence('2026-12-12', '12A')).toBeNull();
  });

  it('parses valid 14-digit YYYYMMDDNNNNNN tracking numbers cleanly', () => {
    expect(parseSimpleRequestNumber('20261212000007')).toEqual({
      requestDate: '2026-12-12',
      sequenceNumber: '000007',
    });
    expect(parseSimpleRequestNumber('REQ-202612-ABCDEF')).toBeNull();
    expect(parseSimpleRequestNumber('20260230000001')).toBeNull();
  });
});
