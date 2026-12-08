/** HAR analysis shared by the browser worker and the CLI. No network or DOM access. */
import { normalizeConfig, evaluateBudgets } from './config.js';
import { createOverview } from './overview.js';
import { median, percentile } from './stats.js';
import { compileQuery } from './query.js';
export { median, percentile } from './stats.js';

export const VERSION = '2.2.0';
export const MAX_BYTES = 50 * 1024 * 1024;
export const MAX_ENTRIES = 50_000;
const COMPRESSIBLE_MIME = /text\/|javascript|ecmascript|json|xml|svg|graphql/;
const COMPRESSED_ENCODING = /\b(gzip|br|zstd|deflate)\b/i;
const positive = (value, fallback = 0) => Number.isFinite(value) && value >= 0 ? value : fallback;

export function parseHar(input) {
  let doc = input;
  if (typeof input === 'string') {
    if (new TextEncoder().encode(input).byteLength > MAX_BYTES) throw new Error('HAR exceeds the 50 MiB limit. Export a shorter capture.');
    try { doc = JSON.parse(input.replace(/^\uFEFF/, '')); }
    catch { throw new Error('This file is not valid JSON. Export a HAR from your browser’s Network panel.'); }
  }
  if (!doc || !Array.isArray(doc.log?.entries)) throw new Error('Expected a HAR object with a log.entries array.');
  if (doc.log.entries.length > MAX_ENTRIES) throw new Error('HAR exceeds 50,000 requests. Export a shorter capture.');
  if (!doc.log.entries.length) throw new Error('This HAR has no requests. Record some network activity first.');
  return doc;
}

export function safeUrl(input) {
  try {
    const url = new URL(input);
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return '[non-HTTP URL omitted]';
    url.username = '';
    url.password = '';
    url.hash = '';
    for (const key of [...new Set(url.searchParams.keys())]) url.searchParams.set(key, 'REDACTED');
    return url.href;
  } catch { return '[invalid URL omitted]'; }
}

export function resourceType(mime = '', url = '') {
  const type = mime.toLowerCase().split(';')[0];
  if (/html/.test(type)) return 'document';
  if (/javascript|ecmascript/.test(type)) return 'script';
  if (/css/.test(type)) return 'stylesheet';
  if (type.startsWith('image/')) return 'image';
  if (/font|woff/.test(type)) return 'font';
  if (/audio|video/.test(type)) return 'media';
  if (/json|xml|graphql/.test(type)) return 'fetch';
  if (/\/api\//.test(url)) return 'fetch';
  return 'other';
}

function headerValue(headers, name) {
  return Array.isArray(headers) ? headers.find(h => typeof h?.name === 'string' && h.name.toLowerCase() === name)?.value ?? '' : '';
}

export function analyzeHar(input, name = 'capture.har', options = {}) {
  const doc = parseHar(input);
  const config = normalizeConfig(options.config);
  const pageCounts = new Map();
  for (const entry of doc.log.entries) if (entry?.request) {
    const id = String(entry.pageref ?? '');
    pageCounts.set(id, (pageCounts.get(id) ?? 0) + 1);
  }
  const pages = [...pageCounts].map(([id, count], index) => ({ id, label: id ? `Page ${index + 1} · ${id.slice(0, 80)}` : 'Unassigned requests', count }));
  const warnings = [];
  let entries = [];
  let invalid = 0;
  for (const [index, raw] of doc.log.entries.entries()) {
    if (options.pageId !== undefined && String(raw?.pageref ?? '') !== options.pageId) continue;
    const start = Date.parse(raw?.startedDateTime);
    if (!raw?.request || !raw?.response || typeof raw.request.url !== 'string' || !Number.isFinite(start)) { invalid++; continue; }
    const url = safeUrl(raw.request.url);
    let parsed;
    try { parsed = new URL(url); } catch { invalid++; continue; }
    const timings = raw.timings ?? {};
    // SSL is already included in connect in HAR 1.2. Do not count it twice.
    const phases = ['blocked', 'dns', 'connect', 'send', 'wait', 'receive'].map(key => ({ key, value: positive(timings[key]) }));
    const duration = positive(raw.time, phases.reduce((sum, p) => sum + p.value, 0));
    const transfer = positive(raw.response._transferSize, null) ??
      (positive(raw.response.bodySize, null) !== null ? raw.response.bodySize + positive(raw.response.headersSize) : null);
    const mime = typeof raw.response.content?.mimeType === 'string' ? raw.response.content.mimeType : '';
    const method = typeof raw.request.method === 'string' ? raw.request.method.toUpperCase() : 'GET';
    const status = positive(raw.response.status);
    const contentEncoding = String(headerValue(raw.response.headers, 'content-encoding')).trim().toLowerCase();
    const decoded = positive(raw.response.content?.size, null);
    const handshakeMs = positive(timings.dns) + positive(timings.connect);
    const redirectUrl = typeof raw.response.redirectURL === 'string' && raw.response.redirectURL ? safeUrl(raw.response.redirectURL) : '';
    const isRedirect = status >= 300 && status < 400 && status !== 304;
    const uncompressed = status === 200 && transfer !== null && transfer >= 10_000
      && COMPRESSIBLE_MIME.test(mime) && !COMPRESSED_ENCODING.test(contentEncoding)
      && (decoded === null || decoded <= 0 || transfer >= decoded * 0.9);
    entries.push({
      id: index, url, host: parsed.host, path: parsed.pathname + parsed.search,
      method, status, start, duration, transfer, decoded,
      mime, type: resourceType(mime, url), phases, ssl: positive(timings.ssl),
      wait: positive(timings.wait, null), handshakeMs, contentEncoding, redirectUrl,
      cacheControl: String(headerValue(raw.response.headers, 'cache-control')),
      protocol: String(raw.response.httpVersion ?? ''), page: String(raw.pageref ?? ''),
      failed: status === 0 || status >= 400, isRedirect, uncompressed, duplicate: false,
      // Keep only redacted metadata in the view model; raw bodies never enter the UI.
    });
  }
  const seenGetUrls = new Map();
  for (const e of entries) {
    if (e.method === 'GET' || e.method === 'HEAD') {
      const key = `${e.method} ${e.url}`;
      seenGetUrls.set(key, (seenGetUrls.get(key) ?? 0) + 1);
    }
  }
  for (const e of entries) {
    if ((e.method === 'GET' || e.method === 'HEAD') && (seenGetUrls.get(`${e.method} ${e.url}`) ?? 0) > 1) e.duplicate = true;
  }
  if (options.query) entries = entries.filter(compileQuery(options.query));
  if (!entries.length) throw new Error(options.query || options.pageId !== undefined ? 'No requests match the selected page or query.' : 'No readable requests. Entries need request, response and a valid startedDateTime.');
  entries.sort((a, b) => a.start - b.start || a.id - b.id);
  const start = entries[0].start;
  for (const entry of entries) entry.offset = entry.start - start;
  const duration = entries.reduce((max, e) => Math.max(max, e.offset + e.duration), 0);
  const durations = entries.map(e => e.duration).sort((a, b) => a - b);
  const totalTransfer = entries.reduce((sum, e) => sum + (e.transfer ?? 0), 0);
  const unknownTransfer = entries.filter(e => e.transfer === null).length;
  if (invalid) warnings.push(`${invalid} malformed or non-HTTP request${invalid === 1 ? '' : 's'} skipped.`);
  if (unknownTransfer) warnings.push(`Transfer size unavailable for ${unknownTransfer} request${unknownTransfer === 1 ? '' : 's'}; totals include known sizes only.`);
  const failures = entries.filter(e => e.failed);
  const slow = entries.filter(e => e.wait !== null && e.wait >= config.slowWaitMs && e.wait / Math.max(e.duration, 1) >= config.slowWaitRatio);
  const large = entries.filter(e => e.transfer !== null && e.transfer >= config.largeTransferBytes);
  const uncached = entries.filter(e => e.method === 'GET' && e.status === 200 && ['script', 'stylesheet', 'font', 'image'].includes(e.type) && !e.cacheControl);
  const duplicates = entries.filter(e => e.duplicate);
  const uncompressed = entries.filter(e => e.uncompressed);
  const redirects = entries.filter(e => e.isRedirect);
  const slowConnections = entries.filter(e => e.handshakeMs >= 300);
  const findings = [];
  if (failures.length) findings.push({ id: 'errors', severity: 'error', title: `${failures.length} failed request${failures.length === 1 ? '' : 's'}`, detail: 'Inspect HTTP errors and requests with status 0. A status of 0 may indicate a cancelled, blocked or failed request.', entryIds: failures.map(e => e.id) });
  if (slow.length) findings.push({ id: 'waiting', severity: 'warning', title: `${slow.length} long server wait${slow.length === 1 ? '' : 's'}`, detail: `At least ${formatDuration(config.slowWaitMs)} and ${Math.round(config.slowWaitRatio * 100)}% of the request spent waiting for the first byte. Check backend traces, cache misses and network latency.`, entryIds: slow.map(e => e.id) });
  if (large.length) findings.push({ id: 'large', severity: 'warning', title: `${large.length} large transfer${large.length === 1 ? '' : 's'}`, detail: `At least ${formatBytes(config.largeTransferBytes)} transferred per request. Check compression, code splitting and image dimensions.`, entryIds: large.map(e => e.id) });
  if (uncompressed.length) findings.push({ id: 'compression', severity: 'warning', title: `${uncompressed.length} uncompressed text payload${uncompressed.length === 1 ? '' : 's'}`, detail: 'Text, JSON, JS, CSS or SVG responses at least 10 kB without gzip, Brotli or zstd Content-Encoding. Enabling compression typically reduces transfer size substantially.', entryIds: uncompressed.map(e => e.id) });
  if (slowConnections.length) findings.push({ id: 'connections', severity: 'warning', title: `${slowConnections.length} slow connection setup${slowConnections.length === 1 ? '' : 's'}`, detail: 'At least 300 ms spent in DNS lookup and TCP/TLS handshake. Consider preconnect hints, HTTP/2+ connection reuse or CDN edge routing.', entryIds: slowConnections.map(e => e.id) });
  if (duplicates.length) findings.push({ id: 'duplicates', severity: 'info', title: `${duplicates.length} duplicate GET/HEAD request${duplicates.length === 1 ? '' : 's'}`, detail: 'Identical GET/HEAD URLs were fetched multiple times during this capture. Check client state hooks, polling intervals or missing request deduplication.', entryIds: duplicates.map(e => e.id) });
  if (redirects.length >= 2 || redirects.some(e => e.duration >= 150)) findings.push({ id: 'redirects', severity: 'info', title: `${redirects.length} HTTP redirect${redirects.length === 1 ? '' : 's'}`, detail: 'Redirect responses add extra network round-trips before content arrives. Update links and API calls to target the final URL directly.', entryIds: redirects.map(e => e.id) });
  if (uncached.length) findings.push({ id: 'cache', severity: 'info', title: `${uncached.length} static asset${uncached.length === 1 ? '' : 's'} without Cache-Control`, detail: 'No Cache-Control response header was captured. Verify caching policy; HAR metadata alone cannot determine browser cache behavior.', entryIds: uncached.map(e => e.id) });
  const domains = [...new Set(entries.map(e => e.host))];
  const summary = {
    count: entries.length, failed: failures.length, duration, totalTransfer, unknownTransfer,
    median: median(durations), p50: percentile(durations, .50), p90: percentile(durations, .90),
    p95: percentile(durations, .95), p99: percentile(durations, .99),
    domains: domains.length, start, slow: slow.length,
    duplicates: duplicates.length, uncompressed: uncompressed.length, redirects: redirects.length,
  };
  return { name, entries, findings, warnings, summary, config, pages, pageId: options.pageId ?? null,
    overview: createOverview(entries, duration), budgets: evaluateBudgets(summary, config.budgets) };
}

export function formatDuration(ms) { return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`; }
export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return 'unknown';
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(2)} MB`;
  if (bytes >= 1000) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${bytes} B`;
}
