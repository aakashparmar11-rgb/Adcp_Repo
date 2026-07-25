import type { Audit } from '@poc/shared';
export const auditService: Audit[] = [];
export function addAudit(entry: Audit) { auditService.unshift(entry); return entry; }
