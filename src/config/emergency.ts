/**
 * Single Authoritative Source for Region-Aware Emergency Guidance (Frontend).
 *
 * - Never infers a user's country from IP address, browser locale, or geolocation.
 * - Uses explicit VITE_EMERGENCY_REGION build/runtime configuration only.
 * - Unknown or unset regions render generic emergency guidance without inventing a number.
 */

export interface EmergencyRegionConfig {
  regionCode: string | null;
  regionLabel: string;
  primaryNumber: string | null;
  shortButtonLabel: string;
  instruction: string;
  hotlines: Array<{
    title: string;
    number: string;
    sub: string;
    action: string;
  }>;
}

const REGION_REGISTRY: Record<string, Omit<EmergencyRegionConfig, 'regionCode'>> = {
  IN: {
    regionLabel: 'India',
    primaryNumber: '112',
    shortButtonLabel: '112 ER',
    instruction:
      'Call 112 (India Emergency Response Support System) or proceed immediately to the nearest Emergency Department.',
    hotlines: [
      {
        title: 'Emergency Response Support System',
        number: '112',
        sub: 'Official India national emergency number (MHA ERSS)',
        action: 'tel:112',
      },
    ],
  },
  US: {
    regionLabel: 'United States',
    primaryNumber: '911',
    shortButtonLabel: '911 ER',
    instruction:
      'Call 911 (US Emergency Services) or proceed immediately to the nearest Emergency Department.',
    hotlines: [
      {
        title: 'Emergency Medical Services',
        number: '911',
        sub: 'US Emergency dispatch',
        action: 'tel:911',
      },
    ],
  },
  GB: {
    regionLabel: 'United Kingdom',
    primaryNumber: '999',
    shortButtonLabel: '999 ER',
    instruction:
      'Call 999 (UK Emergency Services) or proceed immediately to the nearest Emergency Department.',
    hotlines: [
      {
        title: 'Emergency Medical Services',
        number: '999',
        sub: 'UK Emergency dispatch',
        action: 'tel:999',
      },
    ],
  },
  EU: {
    regionLabel: 'European Union',
    primaryNumber: '112',
    shortButtonLabel: '112 ER',
    instruction:
      'Call 112 (European Emergency Number) or proceed immediately to the nearest Emergency Department.',
    hotlines: [
      {
        title: 'European Emergency Hotline',
        number: '112',
        sub: 'EU-wide emergency dispatch',
        action: 'tel:112',
      },
    ],
  },
};

export function resolveEmergencyConfig(regionInput?: string): EmergencyRegionConfig {
  const raw =
    regionInput !== undefined
      ? regionInput
      : (import.meta.env.VITE_EMERGENCY_REGION as string | undefined) || '';
  const normalized = raw.trim().toUpperCase();

  if (!normalized || !REGION_REGISTRY[normalized]) {
    return {
      regionCode: null,
      regionLabel: 'Unspecified Region',
      primaryNumber: null,
      shortButtonLabel: 'Emergency',
      instruction:
        'Contact your local emergency services immediately or proceed to the nearest Emergency Department.',
      hotlines: [],
    };
  }

  return {
    regionCode: normalized,
    ...REGION_REGISTRY[normalized],
  };
}

export const emergencyConfig = resolveEmergencyConfig();
