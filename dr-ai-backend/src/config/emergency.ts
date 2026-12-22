/**
 * Single Authoritative Source for Region-Aware Emergency Guidance (Backend).
 *
 * - Never infers a user's country from IP address or uncertain location.
 * - Uses explicit EMERGENCY_REGION environment configuration only.
 * - Unknown or unset regions instruct users to contact local emergency services
 *   without inventing a telephone number.
 */

export interface EmergencyRegionConfig {
  regionCode: string | null;
  regionLabel: string;
  primaryNumber: string | null;
  instruction: string;
  verifiedSource: string | null;
}

const REGION_REGISTRY: Record<string, Omit<EmergencyRegionConfig, 'regionCode'>> = {
  IN: {
    regionLabel: 'India',
    primaryNumber: '112',
    instruction:
      'Call 112 (India Emergency Response Support System) or proceed immediately to the nearest Emergency Department.',
    verifiedSource: 'https://www.mha.gov.in/scheme/dial-112-emergency-response-support-system-erss',
  },
  US: {
    regionLabel: 'United States',
    primaryNumber: '911',
    instruction:
      'Call 911 (US Emergency Services) or proceed immediately to the nearest Emergency Department.',
    verifiedSource: 'https://www.911.gov/',
  },
  GB: {
    regionLabel: 'United Kingdom',
    primaryNumber: '999',
    instruction:
      'Call 999 (UK Emergency Services) or proceed immediately to the nearest Emergency Department.',
    verifiedSource: 'https://www.nhs.uk/nhs-services/urgent-and-emergency-care-services/',
  },
  EU: {
    regionLabel: 'European Union',
    primaryNumber: '112',
    instruction:
      'Call 112 (European Emergency Number) or proceed immediately to the nearest Emergency Department.',
    verifiedSource: 'https://digital-strategy.ec.europa.eu/en/policies/112',
  },
};

export const UNKNOWN_REGION_CONFIG: EmergencyRegionConfig = {
  regionCode: null,
  regionLabel: 'Unspecified Region',
  primaryNumber: null,
  instruction:
    'Contact your local emergency services immediately or proceed to the nearest Emergency Department.',
  verifiedSource: null,
};

export function resolveEmergencyConfig(regionOverride?: string): EmergencyRegionConfig {
  const raw =
    regionOverride !== undefined
      ? regionOverride
      : process.env.EMERGENCY_REGION || '';
  const normalized = raw.trim().toUpperCase();

  if (!normalized || !REGION_REGISTRY[normalized]) {
    return { ...UNKNOWN_REGION_CONFIG };
  }

  return {
    regionCode: normalized,
    ...REGION_REGISTRY[normalized],
  };
}

export function getEmergencyConfig(): EmergencyRegionConfig {
  return resolveEmergencyConfig();
}
