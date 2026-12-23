import { getNotificationType, type NotificationChannelKey } from '@nexuscore/contracts';

export interface PreferenceRow {
  type: string;
  channel: NotificationChannelKey;
  enabled: boolean;
}

/** Whether `type` may be delivered on `channel` at all (unknown types: any channel the producer asked for). */
export function supportsChannel(type: string, channel: NotificationChannelKey): boolean {
  const def = getNotificationType(type);
  return def ? def.channels.includes(channel) : true;
}

/** exact (type, channel) row > channel default row (`type = '*'`) > enabled. */
export function isChannelEnabled(
  type: string,
  channel: NotificationChannelKey,
  rows: readonly PreferenceRow[],
): boolean {
  const exact = rows.find((r) => r.type === type && r.channel === channel);
  if (exact) return exact.enabled;
  const fallback = rows.find((r) => r.type === '*' && r.channel === channel);
  return fallback ? fallback.enabled : true;
}
