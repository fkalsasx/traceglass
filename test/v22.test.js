import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  analyzeHar,
  sanitizeHar,
  compileQuery,
  createCsv,
  createReport,
  createHtmlReport,
  buildSafeCurl,
  answerQuestion,
  VERSION,
} from '../lib/index.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = (...args) => spawnSync(process.execPath, ['bin/traceglass.mjs', ...args], { cwd: root, encoding: 'utf8' });

function makeEntry(overrides = {}) {
  return {
    startedDateTime: '2026-01-01T00:00:00.000Z',
    time: 120,
    request: { method: 'GET', url: 'https://api.example.com/v1/feed', httpVersion: 'HTTP/2', headers: [] },
    response: {
      status: 200,
      httpVersion: 'HTTP/2',
      headers: [{ name: 'content-type', value: 'application/json' }],
      bodySize: 1200,
      headersSize: 100,
      _transferSize: 1300,
      content: { size: 1200, mimeType: 'application/json' },
      redirectURL: '',
    },
    timings: { blocked: 2, dns: 10, connect: 20, ssl: 12, send: 2, wait: 70, receive: 16 },
    ...overrides,
  };
}

test('detects duplicate GETs, uncompressed text payloads, redirects, slow handshakes and full percentiles', () => {
  const entries = [
    makeEntry({ startedDateTime: '2026-01-01T00:00:00.000Z', time: 100 }),
    makeEntry({ startedDateTime: '2026-01-01T00:00:00.050Z', time: 110 }), // duplicate GET
    makeEntry({
      startedDateTime: '2026-01-01T00:00:00.100Z',
      time: 240,
      request: { method: 'GET', url: 'https://cdn.example.com/bundle.js', httpVersion: 'HTTP/1.1', headers: [] },
      response: {
        status: 200,
        httpVersion: 'HTTP/1.1',
        headers: [{ name: 'content-type', value: 'application/javascript' }],
        bodySize: 45_000,
        headersSize: 200,
        _transferSize: 45_200,
        content: { size: 45_000, mimeType: 'application/javascript' },
      },
      timings: { blocked: 0, dns: 140, connect: 210, ssl: 110, send: 5, wait: 60, receive: 30 },
    }),
    makeEntry({
      startedDateTime: '2026-01-01T00:00:00.200Z',
      time: 180,
      request: { method: 'GET', url: 'https://old.example.com/go', httpVersion: 'HTTP/2', headers: [] },
      response: {
        status: 301,
        httpVersion: 'HTTP/2',
        headers: [],
        bodySize: 0,
        headersSize: 120,
        _transferSize: 120,
        content: { size: 0, mimeType: 'text/plain' },
        redirectURL: 'https://new.example.com/go?token=SECRET',
      },
    }),
  ];

  const model = analyzeHar({ log: { version: '1.2', entries } }, 'v22.har');
  const ids = new Set(model.findings.map(f => f.id));
  assert.ok(ids.has('duplicates'), 'flags duplicate GET requests');
  assert.ok(ids.has('compression'), 'flags uncompressed >=10kB text/JS payload');
  assert.ok(ids.has('connections'), 'flags slow >=300ms DNS+connect handshake');
  assert.ok(ids.has('redirects'), 'flags slow redirect');
  assert.equal(model.summary.duplicates, 2);
  assert.equal(model.summary.uncompressed, 1);
  assert.equal(model.summary.redirects, 1);
  assert.equal(model.summary.p50, 110);
  assert.equal(model.summary.p90, 240);
  assert.equal(model.summary.p99, 240);
  assert.ok(model.overview.protocols.some(p => p.name === 'HTTP/1.1'));
  assert.equal(model.entries[3].redirectUrl, 'https://new.example.com/go?token=REDACTED');

  // Expanded query operators
  assert.equal(model.entries.filter(compileQuery('is:duplicate')).length, 2);
  assert.equal(model.entries.filter(compileQuery('is:uncompressed')).length, 1);
  assert.equal(model.entries.filter(compileQuery('is:redirect')).length, 1);
  assert.equal(model.entries.filter(compileQuery('protocol:1.1 encoding:none')).length, 1);
  assert.equal(model.entries.filter(compileQuery('wait:>=70ms')).length, 3);

  // Reports & CSV include new metadata
  const md = createReport(model);
  assert.match(md, /p50 \/ p95 \/ p99/);
  const html = createHtmlReport(model);
  assert.ok(html.includes(`Traceglass ${VERSION}`));
  assert.ok(html.includes('p99:'));
  const csv = createCsv(model);
  assert.ok(csv.includes('"content_encoding","protocol"'));

  // Local assistant handles all 4 new topics
  assert.equal(answerQuestion({ question: 'Tekrar eden istek var mı?', analysis: model }).topic, 'duplicates');
  assert.equal(answerQuestion({ question: 'Sıkıştırma eksik mi?', analysis: model }).topic, 'compression');
  assert.equal(answerQuestion({ question: 'Yönlendirme var mı?', analysis: model }).topic, 'redirects');
  assert.equal(answerQuestion({ question: 'DNS ve TLS bağlantısı nasıl?', analysis: model }).topic, 'connections');
});

test('buildSafeCurl produces shell-safe, redacted commands with no secrets', () => {
  const curl = buildSafeCurl({ method: 'POST', url: "https://api.example.com/it's?key=REDACTED" });
  assert.equal(curl, "curl -i -X POST 'https://api.example.com/it'\\''s?key=REDACTED'");
  const fallback = buildSafeCurl({ method: 'GET; rm -rf /', url: 'https://example.com' });
  assert.equal(fallback, "curl -i -X GET 'https://example.com'");
});

test('sanitizer preserves anonymized multi-page grouping and stays idempotent', () => {
  const doc = {
    log: {
      version: '1.2',
      entries: [
        makeEntry({ pageref: 'https://secret-tenant.example/page-a' }),
        makeEntry({ pageref: 'https://secret-tenant.example/page-b' }),
      ],
    },
  };
  const first = sanitizeHar(doc);
  assert.ok(!JSON.stringify(first.har).includes('secret-tenant'));
  assert.equal(first.har.log.entries[0].pageref, 'page_1');
  assert.equal(first.har.log.entries[1].pageref, 'page_2');
  assert.deepEqual(sanitizeHar(first.har).har, first.har, 'multi-page sanitize is idempotent');
});

test('CLI supports --fail-on-new-failures and reports centralized version', () => {
  assert.equal(cli('--version').stdout.trim(), VERSION);
  assert.equal(cli('analyze', 'examples/checkout.har', '--fail-on-new-failures').status, 1);
  assert.equal(
    cli('analyze', 'examples/checkout.har', '--baseline', 'examples/checkout-before.har', '--fail-on-new-failures').status,
    2
  );
  assert.match(cli('analyze', 'examples/checkout.har').stdout, /Latency\s+p50 .*p90 .*p95 .*p99/);
});
