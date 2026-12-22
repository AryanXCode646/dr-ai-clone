import { describe, it, expect } from 'vitest';
import { resolveEmergencyConfig } from './config/emergency';

describe('Emergency Localization Configuration (Frontend)', () => {
  it('resolves India (IN) to official emergency number 112', () => {
    const cfg = resolveEmergencyConfig('IN');
    expect(cfg.regionCode).toBe('IN');
    expect(cfg.primaryNumber).toBe('112');
    expect(cfg.shortButtonLabel).toBe('112 ER');
    expect(cfg.instruction).toContain('112');
    expect(cfg.instruction).not.toContain('911');
  });

  it('resolves US explicitly to 911 and GB explicitly to 999', () => {
    expect(resolveEmergencyConfig('US').primaryNumber).toBe('911');
    expect(resolveEmergencyConfig('GB').primaryNumber).toBe('999');
  });

  it('does not invent a telephone number for unknown or unset regions', () => {
    const unset = resolveEmergencyConfig('');
    expect(unset.primaryNumber).toBeNull();
    expect(unset.hotlines).toHaveLength(0);
    expect(unset.instruction).toContain('Contact your local emergency services immediately');
    expect(unset.instruction).not.toMatch(/\b(911|112|999)\b/);

    const unknown = resolveEmergencyConfig('XX');
    expect(unknown.primaryNumber).toBeNull();
    expect(unknown.hotlines).toHaveLength(0);
  });
});
