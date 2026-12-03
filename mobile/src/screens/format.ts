import type { Tier } from '../api/client';

export function tierLabel(tier: Tier | null): string {
  if (tier === 'writes') return 'Writes (needs confirmation)';
  if (tier === 'drafts') return 'Drafts';
  if (tier === 'read_only') return 'Read only';
  return 'Unknown tier';
}

export function formatTime(unixSeconds: number | null): string {
  return unixSeconds ? new Date(unixSeconds * 1000).toLocaleString() : 'unknown time';
}
