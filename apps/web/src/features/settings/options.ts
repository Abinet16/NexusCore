/** Select options shared by the organization and personal settings forms. */
export const LOCALES = [
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'Français' },
  { value: 'de', label: 'Deutsch' },
  { value: 'es', label: 'Español' },
  { value: 'pt', label: 'Português' },
  { value: 'am', label: 'አማርኛ' },
  { value: 'ar', label: 'العربية' },
] as const;

/** Locale options plus the current value when it is not one of the known tags. */
export function localeOptions(current: unknown): { value: string; label: string }[] {
  const options: { value: string; label: string }[] = LOCALES.map((l) => ({ ...l }));
  if (typeof current === 'string' && !options.some((o) => o.value === current))
    options.push({ value: current, label: current });
  return options;
}

export function timezoneOptions(current: unknown): { value: string; label: string }[] {
  const supported = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['UTC'];
  const zones = supported.includes('UTC') ? [...supported] : ['UTC', ...supported];
  if (typeof current === 'string' && !zones.includes(current)) zones.push(current);
  return zones.map((z) => ({ value: z, label: z }));
}

export const THEMES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;
