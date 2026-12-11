export const baseDemoFleet = {
  active: { make: 'Ford', model: 'Transit', initialOdometer: 67_420, currentOdometer: 67_420 },
  assigned: { make: 'Mercedes-Benz', model: 'Sprinter', initialOdometer: 91_680, currentOdometer: 92_315 },
  archived: { make: 'Volkswagen', model: 'Crafter', initialOdometer: 184_200, currentOdometer: 184_660 },
} as const;

export const baseDemoService = {
  overdue: 'Engine oil and filter replacement',
  inspection: 'Inspect sliding cargo door latch',
  booked: 'Inspect front pads and brake discs',
  underway: 'Diagnose intermittent tail-light fault',
  recent: 'Replace starter battery and test charging system',
  earlier: 'Replace rear tyres and check alignment',
  electricalNote: 'Insulation has chafed near the left rear light connector. Repair the loom and verify both rear lights before release.',
} as const;
