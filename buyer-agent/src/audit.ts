import type { Audit } from '@poc/shared';

export const auditLog: Audit[] = [];

export function writeAudit(event: string, data: unknown): void {
  auditLog.unshift({
    timestamp: new Date().toISOString(),
    request_id: `aud_${event}`,
    correlation_id: (data as any)?.campaign_id || '',
    agent: 'buyer',
    task: event,
    payload: data,
    response: null,
    decision: 'logged',
    latency_ms: 0,
  });
}

export function clearAudit(): void {
  auditLog.length = 0;
}
