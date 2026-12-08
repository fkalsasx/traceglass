import { formatBytes, formatDuration, VERSION } from './har.js';

export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const display = budget => budget.unit === 'bytes' ? [formatBytes(budget.actual), formatBytes(budget.limit)] : budget.unit === 'ms' ? [formatDuration(budget.actual), formatDuration(budget.limit)] : [budget.actual, budget.limit];

/** Build a redacted, shell-safe cURL command from an analyzed entry (no cookies, auth headers, or query values). */
export function buildSafeCurl(entry) {
  const method = /^[A-Z]+$/.test(String(entry?.method ?? '')) ? entry.method : 'GET';
  const url = String(entry?.url ?? '').replaceAll("'", "'\\''");
  return `curl -i -X ${method} '${url}'`;
}

/** Passive, standalone HTML. No scripts, remote assets or raw HAR JSON are embedded. */
export function createHtmlReport(analysis, comparison = null) {
  const s = analysis.summary, e = escapeHtml;
  const slow = [...analysis.entries].sort((a, b) => b.duration - a.duration).slice(0, 20);
  const chart = analysis.overview.concurrency;
  const peak = Math.max(1, analysis.overview.peakConcurrency);
  const points = chart.map((bin, i) => `${i * 8},${110 - bin.active / peak * 95}`).join(' ');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Traceglass report · ${e(analysis.name)}</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f5f7f2;color:#223d31;font:14px/1.7 system-ui,sans-serif}main{max-width:1080px;margin:auto;padding:48px 28px}header{border-bottom:1px solid #dce5d5;padding-bottom:25px}small,.muted{color:#697e5b}h1{font-size:38px;letter-spacing:-1.4px;line-height:1.2}h2{font-size:21px;letter-spacing:-.5px;margin-top:38px}.metrics{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:24px 0}.metric,article,.chart{background:#fff;border:1px solid #dfe7d7;border-radius:10px;padding:20px}.metric strong{display:block;font-size:29px;font-weight:550}.metric span{font-size:11px;color:#718365}article{margin:10px 0}article h3{margin:0;font-size:15px}article p{margin:8px 0 0;color:#6a7f5e;font-size:12px}.chart svg{width:100%;height:140px}table{width:100%;border-collapse:collapse;background:#fff;font-size:12px}th{text-align:left;background:#eaf0e3;font-size:10px;letter-spacing:.5px}td,th{padding:12px;border-bottom:1px solid #e6ecdf;overflow-wrap:anywhere}td:first-child{max-width:470px}.table-wrap{overflow:auto}.notice{padding:15px 19px;background:#e8efdc;border-radius:8px;font-size:12px}.fail{color:#ab6143}.pass{color:#507c3c}.unknown{color:#957b43}footer{margin-top:35px;border-top:1px solid #dce5d5;padding-top:20px;font-size:11px;color:#7b8e6d}@media(max-width:650px){.metrics{grid-template-columns:1fr 1fr}main{padding:25px 16px}h1{font-size:29px}table{min-width:550px}}@media print{body{background:white}main{padding:0}.metrics,article,.chart{break-inside:avoid}th{background:#eee}h2{break-after:avoid}.table-wrap{overflow:visible}table{font-size:9px}td,th{padding:6px}}
  </style></head><body><main><header><small>TRACEGLASS · NETWORK INVESTIGATION REPORT</small><h1>See the whole request.</h1><p>${e(analysis.name)}${analysis.pageId !== null ? ` · Page: ${e(analysis.pageId)}` : ''}</p><small>${new Date(s.start).toISOString()} · ${s.domains} domains · ${analysis.overview.peakConcurrency} peak concurrent requests</small></header>
  <div class="metrics">${[['Requests', s.count], ['Failed', s.failed], ['Capture span', formatDuration(s.duration)], ['Known transfer', (s.unknownTransfer ? '≥ ' : '') + formatBytes(s.totalTransfer)]].map(([label, value]) => `<div class="metric"><span>${label}</span><strong>${e(value)}</strong></div>`).join('')}</div>
  <p class="notice">Query values, URL credentials and fragments are hidden. Bodies and headers are excluded. Paths, domains, query names and timestamps remain and may be sensitive. Review before sharing. This report contains no scripts or external assets.</p>
  ${analysis.warnings.length ? `<article><h3>Capture limitations</h3>${analysis.warnings.map(w => `<p>${e(w)}</p>`).join('')}</article>` : ''}
  <h2>Network activity</h2><div class="chart"><svg viewBox="0 0 800 120" role="img" aria-label="Concurrent requests over the capture"><path d="M0 110H800" stroke="#d9e4cf"/><polygon points="0,110 ${points} 800,110" fill="#e0edce"/><polyline points="${points}" stroke="#527d3f" stroke-width="2" fill="none"/></svg><small>Each time bin shows its peak concurrency. Capture span: ${formatDuration(s.duration)}. Idle time: ${formatDuration(analysis.overview.idleMs)}.</small></div>
  <h2>Performance budgets</h2><div class="table-wrap"><table><thead><tr><th>BUDGET</th><th>ACTUAL</th><th>LIMIT</th><th>RESULT</th></tr></thead><tbody>${analysis.budgets.map(b => `<tr><td>${e(b.label)}</td><td>${e(display(b)[0])}</td><td>${e(display(b)[1])}</td><td class="${b.status}">${b.status}</td></tr>`).join('')}</tbody></table></div>
  <h2>Findings</h2>${analysis.findings.length ? analysis.findings.map(f => `<article><small>${e(f.severity.toUpperCase())}</small><h3>${e(f.title)}</h3><p>${e(f.detail)}</p></article>`).join('') : '<article>No configured threshold was crossed. This is not a complete performance or security audit.</article>'}
  <h2>Domains by transfer</h2><div class="table-wrap"><table><thead><tr><th>DOMAIN</th><th>REQUESTS</th><th>KNOWN TRANSFER</th><th>MEDIAN</th><th>FAILED</th></tr></thead><tbody>${analysis.overview.domains.slice(0, 30).map(d => `<tr><td>${e(d.name)}</td><td>${d.count}</td><td>${d.unknownTransfer ? '≥ ' : ''}${formatBytes(d.transfer)}</td><td>${formatDuration(d.median)}</td><td>${d.failed}</td></tr>`).join('')}</tbody></table></div>
  <h2>Slowest requests</h2><div class="table-wrap"><table><thead><tr><th>REQUEST</th><th>STATUS</th><th>DURATION</th><th>TRANSFER</th></tr></thead><tbody>${slow.map(row => `<tr><td>${e(row.method)} ${e(row.url)}</td><td>${row.status || 'ERR'}</td><td>${formatDuration(row.duration)}</td><td>${formatBytes(row.transfer)}</td></tr>`).join('')}</tbody></table></div>
  ${comparison ? `<h2>Before / after</h2><p>${e(comparison.baseline)} → ${e(comparison.current)}</p><p>${comparison.regressions} regressions · ${comparison.improved} improvements · ${comparison.newFailures} new failing endpoints.</p><div class="table-wrap"><table><thead><tr><th>ENDPOINT</th><th>BASELINE</th><th>CURRENT</th><th>STATE</th></tr></thead><tbody>${comparison.endpoints.filter(r => r.state !== 'stable' || r.newFailure).slice(0, 50).map(r => `<tr><td>${e(r.key)}</td><td>${r.beforeCount ? formatDuration(r.previous) : '—'}</td><td>${r.afterCount ? formatDuration(r.current) : '—'}</td><td>${e(r.state)}${r.newFailure ? ' · new failure' : ''}</td></tr>`).join('')}</tbody></table></div><p class="muted">Endpoint medians; regression threshold ≥${comparison.config.regressionMs} ms and ≥${comparison.config.regressionPercent}%. Network, cache and workload can affect results.</p>` : ''}
  <footer>Generated locally by Traceglass ${VERSION} · Latency percentiles — p50: ${formatDuration(s.p50 ?? s.median)}, p90: ${formatDuration(s.p90 ?? s.p95)}, p95: ${formatDuration(s.p95)}, p99: ${formatDuration(s.p99 ?? s.p95)} · Timings follow HAR 1.2; SSL is included in connect. Lists are limited to 20 slow requests, 30 domains and 50 changed endpoints. Print this page to save it as a PDF.</footer></main></body></html>`;
}

function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
export function createCsv(analysis) {
  const rows = [['method', 'url', 'status', 'type', 'start_offset_ms', 'duration_ms', 'wait_ms', 'transfer_bytes', 'content_encoding', 'protocol', 'page'],
    ...analysis.entries.map(e => [e.method, e.url, e.status, e.type, e.offset, e.duration, e.wait, e.transfer, e.contentEncoding ?? '', e.protocol ?? '', e.page])];
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
