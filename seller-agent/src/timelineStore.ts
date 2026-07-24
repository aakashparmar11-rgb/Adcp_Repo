import type { BidDecision } from '@poc/shared';
export const timelineStore = new Map<string, BidDecision[]>();
export function setTimeline(correlation: string, entries: BidDecision[]) { timelineStore.set(correlation, entries); }
export function getTimeline(correlation: string) { return timelineStore.get(correlation) || []; }
