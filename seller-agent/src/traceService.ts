import type { Response } from 'express';
import { DecisionLogger } from '@poc/shared';
export const traceService = new DecisionLogger();
const clients = new Set<Response>();
export function trace(event: Parameters<DecisionLogger['record']>[0]) { const recorded = traceService.record(event); const payload = `data: ${JSON.stringify(recorded)}\n\n`; clients.forEach((client) => client.write(payload)); return recorded; }
export function subscribe(response: Response) { response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); clients.add(response); response.write(': connected\n\n'); response.on('close', () => clients.delete(response)); }
