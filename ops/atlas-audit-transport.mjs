// Defense in depth for scheduled audits. No write-capable transport is exposed.
import { randomUUID } from 'node:crypto';
const brokerPaths = new Set([
  '/api/v0/equity/account/summary', '/api/v0/equity/positions',
  '/api/v0/equity/orders', '/api/v0/equity/history/orders',
  '/api/v0/equity/metadata/instruments', '/api/v0/equity/metadata/exchanges'
]);
const brokerHosts = new Set(['live.trading212.com','demo.trading212.com']);
const publicHosts = new Set(['query1.finance.yahoo.com','www.gettex.de']);

export function auditTransport(transport = fetch) {
  return async (input, options = {}) => {
    if (typeof input !== 'string' && !(input instanceof URL)) throw Error('AUDIT_URL_REQUIRED');
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash)
      throw Error('AUDIT_UNSAFE_URL');
    if ((options.method ?? 'GET').toUpperCase() !== 'GET' || options.body != null)
      throw Error('AUDIT_GET_ONLY');
    const headers = new Headers(options.headers);
    if (brokerHosts.has(url.hostname)) {
      if (!brokerPaths.has(url.pathname)) throw Error('AUDIT_BROKER_PATH_DENIED');
    } else {
      if (!publicHosts.has(url.hostname)) throw Error('AUDIT_HOST_DENIED');
      if (headers.has('authorization') || headers.has('cookie') || headers.has('proxy-authorization'))
        throw Error('AUDIT_PUBLIC_CREDENTIALS_DENIED');
    }
    return transport(url.href, {...options, method:'GET', redirect:'error', headers});
  };
}

export function auditContext(write = console.log, runId = randomUUID()) {
  const startedAt = Date.now();
  const emit = (event, details = {}) => write(JSON.stringify({
    ...details, event, runId, entryPoint:'scheduled-broker-audit', ordersSubmitted:0,
    executionAllowed:false
  }));
  return {
    emit,
    forward: line => {
      const {event, ...details} = JSON.parse(line);
      emit(event, details);
    },
    finish: ({failures, riskFindings, liveChecked, marketChecked}) => {
      const status = failures ? 'FAILED' : !liveChecked ? 'BLOCKED' :
        riskFindings ? 'REVIEW_REQUIRED' : !marketChecked ? 'PARTIAL' : 'COMPLETED';
      emit('atlas_audit_terminal', {status, failures, riskFindings,
        liveChecked, marketChecked, elapsedMs:Date.now()-startedAt,
        liveAutoTradingReady:false});
    }
  };
}
