/**
 * ICCPR Article 4(3) Derogation Notifications corpus (Corpus #3 in mcp-unhrdb).
 *
 * Strictly separate from the UNHRDB paragraph corpus and the UHRI recommendations
 * corpus (never blended). Reads the prebuilt, SHA-256-pinned gzipped JSON snapshot
 * produced by scripts/build_derogations_data.py from iccpr_lean/data/derogations.json.
 *
 * Key domain invariants preserved in every response:
 *   1. UNTC entries (1976–2026) and UN Depositary Notification PDFs (2015–2026) are
 *      merged into 976 canonical notification events so events are never double-counted.
 *   2. Extracted provisions are explicitly labelled "Provisions named" — never
 *      "articles derogated" — because notices also name articles to withdraw or exclude them.
 *   3. Article filtering across pre-2015 years emits an explicit coverage warning because
 *      pre-2015 relies on abridged UNTC summaries (116/311 without extracted articles).
 *   4. Register (a) [ICCPR art. 4(2)] and Register (b) [General Comment No. 29] flags
 *      match the Lean 4 formal model (M1 + M2) exactly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DATA_PATH = path.resolve(__dirname, '..', 'data', 'iccpr_derogations.json.gz');

let _cache = null;
let _cachePath = null;

export function getDataPath() {
  return process.env.ICCPR_DEROGATIONS_DATA || DEFAULT_DATA_PATH;
}

export function loadDerogations() {
  const dataPath = getDataPath();
  if (_cache && _cachePath === dataPath) return _cache;
  const gz = fs.readFileSync(dataPath);
  const raw = zlib.gunzipSync(gz).toString('utf8');
  const data = JSON.parse(raw);

  // Build fast lookup indexes once on load.
  const stateByNorm = new Map();
  const stateSummaryByName = new Map();
  for (const s of data.states || []) {
    stateByNorm.set(normKey(s.state), s.state);
    stateSummaryByName.set(s.state, s);
  }

  const byId = new Map();
  const byUntcId = new Map();
  for (const ev of data.events || []) {
    byId.set(ev.id.toUpperCase(), ev);
    if (ev.untc_id) {
      const k = ev.untc_id.toUpperCase();
      if (!byUntcId.has(k)) byUntcId.set(k, []);
      byUntcId.get(k).push(ev);
    }
  }

  _cache = { data, stateByNorm, stateSummaryByName, byId, byUntcId, dataPath };
  _cachePath = dataPath;
  return _cache;
}

export function normKey(s) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Common UN / English aliases mapped to canonical UNTC state spellings.
const STATE_ALIASES = new Map([
  ['turkey', 'Türkiye'],
  ['turkiye', 'Türkiye'],
  ['uk', 'United Kingdom of Great Britain and Northern Ireland'],
  ['united kingdom', 'United Kingdom of Great Britain and Northern Ireland'],
  ['great britain', 'United Kingdom of Great Britain and Northern Ireland'],
  ['britain', 'United Kingdom of Great Britain and Northern Ireland'],
  ['russia', 'Russian Federation'],
  ['south korea', 'Republic of Korea'],
  ['korea', 'Republic of Korea'],
  ['palestine', 'State of Palestine'],
  ['bolivia', 'Bolivia (Plurinational State of)'],
  ['moldova', 'Republic of Moldova'],
  ['venezuela', 'Venezuela (Bolivarian Republic of)'],
  ['kyrgyz republic', 'Kyrgyzstan'],
]);

export function resolveState(input, store) {
  if (!input || !String(input).trim()) return { canonical: null, matched: false };
  const k = normKey(input);
  if (STATE_ALIASES.has(k)) {
    const target = STATE_ALIASES.get(k);
    if (store.stateSummaryByName.has(target)) return { canonical: target, matched: true };
  }
  if (store.stateByNorm.has(k)) {
    return { canonical: store.stateByNorm.get(k), matched: true };
  }
  return { canonical: String(input).trim(), matched: false };
}

// Parse query into quoted phrases and bare terms (AND semantics, case-insensitive).
function parseQueryTerms(query) {
  const terms = [];
  const rx = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = rx.exec(query)) !== null) {
    const t = (m[1] || m[2] || '').trim().toLowerCase();
    if (t) terms.push(t);
  }
  return terms;
}

function matchesQuery(ev, terms) {
  if (!terms.length) return true;
  const hay = `${ev.id}\n${ev.untc_id || ''}\n${ev.state}\n${ev.action || ''}\n${ev.text || ''}\n${ev.untc_text || ''}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}

function makeExcerpt(text, terms, maxLen = 360) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '(no text)';
  if (clean.length <= maxLen) return clean;

  if (terms.length) {
    const low = clean.toLowerCase();
    for (const t of terms) {
      const idx = low.indexOf(t);
      if (idx >= 0) {
        const start = Math.max(0, idx - 110);
        const end = Math.min(clean.length, start + maxLen);
        return (start > 0 ? '…' : '') + clean.slice(start, end).trim() + (end < clean.length ? '…' : '');
      }
    }
  }
  return clean.slice(0, maxLen).trim() + '…';
}

function formatRegisterLines(ev) {
  const lines = [];
  const a = ev.register_a || {};
  const b = ev.register_b || {};
  if (a.status === 'listed' || a.status === 'partly') {
    lines.push(`Register (a) [Art. 4(2) text]: ${a.status} — ${a.matched.join(', ')}`);
  }
  const bParts = [];
  if ((b.whole_b || []).length) bParts.push(`whole: ${b.whole_b.join(', ')}`);
  if ((b.element_b || []).length) bParts.push(`element: ${b.element_b.join(', ')}`);
  if (bParts.length) {
    const pins = (b.pins || []).length ? ` (${b.pins.join('; ')})` : '';
    lines.push(`Register (b) [GC 29]: ${bParts.join('; ')}${pins}`);
  }
  return lines;
}

function formatEventCompact(ev, terms, includeText) {
  const idPart = ev.cn_symbol && ev.untc_id
    ? `${ev.cn_symbol} (linked UNTC ${ev.untc_id})`
    : ev.cn_symbol
      ? `${ev.cn_symbol} (C.N. only — not cited on UNTC page)`
      : `UNTC ${ev.untc_id} (UNTC summary only — no C.N. PDF)`;
  const dateStr = ev.date
    ? (ev.untc_date && ev.untc_date !== ev.date
      ? `${ev.date} (UNTC date: ${ev.untc_date}, Δ ${ev.date_diff_days}d)`
      : ev.date)
    : `(C.N. undated; UNTC date: ${ev.untc_date || 'unknown'})`;

  const lines = [`${idPart} · ${ev.state} · ${dateStr}`];
  if (ev.action) lines.push(`Header action: ${ev.action}`);
  lines.push(
    `Provisions named: ${ev.provisions.length ? ev.provisions.join(', ') : '(none extracted)'}` +
    (ev.provisions_source === 'untc' && ev.cn_symbol ? ' [from linked UNTC entry]' : '')
  );
  lines.push(...formatRegisterLines(ev));
  for (const n of ev.notes || []) lines.push(`Note: ${n}`);
  lines.push(includeText ? `\n${ev.text}` : `Excerpt: ${makeExcerpt(ev.text, terms)}`);
  lines.push(`[derogation_id: ${ev.id}]`);
  return lines.join('\n');
}

export function formatEventFull(ev, resolvedFromUntc = null) {
  const lines = [];
  if (resolvedFromUntc) {
    lines.push(`(Resolved UNTC entry ${resolvedFromUntc} → canonical merged notification ${ev.id})`);
  }
  lines.push(`${ev.id}${ev.cn_symbol ? '.TREATIES-IV.4' : ''} — ${ev.state}`);
  const sourceLabel = ev.source_kind === 'cn_and_untc'
    ? `UN Depositary Notification PDF (${ev.cn_file}) + UNTC ${ev.untc_id}`
    : ev.source_kind === 'cn_only'
      ? `UN Depositary Notification PDF (${ev.cn_file}; not cited on UNTC snapshot)`
      : `UNTC page entry ${ev.untc_id} (no C.N. PDF in 2015–2026 archive)`;
  lines.push(`Source: ${sourceLabel}`);
  if (ev.cn_sha256) lines.push(`PDF SHA-256: ${ev.cn_sha256}`);
  lines.push(
    `Date: ${ev.date || '(not stated in C.N.)'}` +
    (ev.untc_date && ev.untc_date !== ev.date ? ` · UNTC date: ${ev.untc_date}` : '') +
    (ev.date_diff_days ? ` (difference: ${ev.date_diff_days} days)` : '')
  );
  if (ev.action) lines.push(`Header action: ${ev.action}`);
  lines.push(
    `Provisions named (Covenant context): ${ev.provisions.length ? ev.provisions.join(', ') : '(none extracted)'}` +
    ' — naming a provision is not proof of derogation (notices also name articles to withdraw or exclude them).'
  );
  lines.push(...formatRegisterLines(ev));
  for (const n of ev.notes || []) lines.push(`Note: ${n}`);

  lines.push('', `--- Verbatim text (${ev.cn_symbol || ev.untc_id}) ---`, ev.text || '(empty)');
  if (ev.untc_text && ev.untc_text !== ev.text) {
    lines.push('', `--- Linked UNTC page entry (${ev.untc_id}) ---`, ev.untc_text);
  }
  lines.push('', `[derogation_id: ${ev.id} · untc_id: ${ev.untc_id || '—'}]`);
  return lines.join('\n');
}

export function searchDerogations({
  state,
  article,
  query,
  year_start,
  year_end,
  touches_register = 'all',
  include_text = false,
  limit = 10,
  page = 1,
} = {}) {
  const store = loadDerogations();
  const { data } = store;
  const resolved = resolveState(state, store);
  const terms = query ? parseQueryTerms(query) : [];

  // If the caller named a State that has zero notifications in the snapshot, return a clean informative answer.
  if (state && !resolved.matched) {
    return (
      `0 ICCPR Article 4(3) derogation notifications recorded for "${resolved.canonical}" ` +
      `in the UNTC/C.N. snapshot (${data.counts.min_year}–${data.snapshot_date}; ` +
      `${data.counts.states} States Parties have notified under Article 4).\n\n` +
      `Call list_derogation_states to see all ${data.counts.states} States with recorded notifications.\n` +
      `[snapshot: ${data.snapshot_date} · source_sha256: ${data.source_sha256.slice(0, 16)}…]`
    );
  }

  let hits = data.events;
  if (resolved.canonical) hits = hits.filter((ev) => ev.state === resolved.canonical);
  if (article !== undefined && article !== null) hits = hits.filter((ev) => ev.articles.includes(article));
  if (year_start !== undefined && year_start !== null) hits = hits.filter((ev) => ev.year !== null && ev.year >= year_start);
  if (year_end !== undefined && year_end !== null) hits = hits.filter((ev) => ev.year !== null && ev.year <= year_end);
  if (touches_register === 'a') {
    hits = hits.filter((ev) => ev.register_a.status === 'listed' || ev.register_a.status === 'partly');
  } else if (touches_register === 'b_whole') {
    hits = hits.filter((ev) => (ev.register_b.whole_b || []).length > 0);
  } else if (touches_register === 'b_element') {
    hits = hits.filter((ev) => (ev.register_b.element_b || []).length > 0);
  }
  if (terms.length) hits = hits.filter((ev) => matchesQuery(ev, terms));

  const total = hits.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const offset = (page - 1) * limit;
  const slice = hits.slice(offset, offset + limit);

  const filters = [
    resolved.canonical && `state: ${resolved.canonical}`,
    article !== undefined && article !== null && `article: ${article}`,
    query && `query: "${query}"`,
    (year_start || year_end) && `years: ${year_start || '…'}–${year_end || '…'}`,
    touches_register !== 'all' && `register: ${touches_register}`,
  ].filter(Boolean).join(' · ');

  const headerLines = [
    `${total} ICCPR Art. 4(3) derogation notification${total === 1 ? '' : 's'}` +
    (filters ? ` (${filters})` : ` (full corpus: ${data.counts.canonical_events} canonical events, ${data.counts.states} States)`),
    `Showing ${slice.length} (page ${page} of ${totalPages}) · Snapshot: ${data.snapshot_date} · source_sha256: ${data.source_sha256.slice(0, 16)}…`,
  ];

  // Explicit pre-2015 coverage warning when filtering by article or register over pre-2015 years.
  const touchesPre2015 = year_start === undefined || year_start === null || year_start < 2015;
  const usesArticleFilter = (article !== undefined && article !== null) || touches_register !== 'all';
  if (usesArticleFilter && touchesPre2015) {
    headerLines.push(
      `Coverage note: Full C.N. PDFs cover 2015–2026 (${data.counts.cn_events} notices). ` +
      `Pre-2015 relies on UNTC summaries, of which ${data.counts.pre_2015_without_provisions}/${data.counts.pre_2015_events} ` +
      `omit article numbers — article/register filters may miss pre-2015 notifications.`
    );
  }

  // Helpful context when a known State has 0 hits in the requested window/filter.
  if (total === 0 && resolved.canonical) {
    const s = store.stateSummaryByName.get(resolved.canonical);
    if (s) {
      headerLines.push(
        `Context: ${s.state} has ${s.events} recorded notification${s.events === 1 ? '' : 's'} overall ` +
        `(${s.min_year}–${s.max_year}), none matching these filters.`
      );
    }
  }

  headerLines.push(
    `Method note: "Provisions named" = articles named in a Covenant context (not necessarily derogated; recall 0.982 on reading 5). ` +
    `Use lookup_derogation for complete verbatim text; use search_recommendations (bodies: ["CCPR"], year_start >= derogation year) for Human Rights Committee reactions.`
  );

  const body = slice.length
    ? slice.map((ev) => formatEventCompact(ev, terms, include_text)).join('\n\n')
    : 'No derogation notifications matched these filters.';

  return `${headerLines.join('\n')}\n\n${body}`;
}

export function lookupDerogation(rawId) {
  const store = loadDerogations();
  const cleaned = String(rawId || '').trim()
    .replace(/\.TREATIES-IV\.4$/i, '')
    .replace(/^UNTC\s+/i, '')
    .toUpperCase();

  if (store.byId.has(cleaned)) {
    return { found: true, text: formatEventFull(store.byId.get(cleaned)) };
  }

  // Fallback: resolve a linked UNTC ID (e.g. "U0319" -> C.N.171.2020, or "U0523" -> 2 C.N.s).
  if (store.byUntcId.has(cleaned)) {
    const matches = store.byUntcId.get(cleaned);
    if (matches.length === 1) {
      return { found: true, text: formatEventFull(matches[0], cleaned) };
    }
    const parts = matches.map((ev) => formatEventFull(ev, cleaned));
    return {
      found: true,
      text: `UNTC entry ${cleaned} cites ${matches.length} Depositary Notifications (${matches.map((m) => m.id).join(', ')}):\n\n` +
        parts.join('\n\n' + '='.repeat(60) + '\n\n'),
    };
  }

  return {
    found: false,
    text: `No ICCPR derogation notification found for "${rawId}". Pass a C.N. symbol (e.g. "C.N.171.2020") or UNTC entry ID (e.g. "U0948") from search_derogations.`,
  };
}

export function listDerogationStates() {
  const { data } = loadDerogations();
  const c = data.counts;
  const lines = [
    `ICCPR Article 4(3) Derogations Register — ${c.canonical_events} canonical notifications ` +
    `(${c.cn_events} C.N. PDFs + ${c.untc_only_events} UNTC-only entries), ${c.states} States Parties, ${c.min_year}–${data.snapshot_date}.`,
    `Provenance: snapshot ${data.snapshot_date} · source_sha256: ${data.source_sha256.slice(0, 16)}…`,
    `Register (a) [Art. 4(2) text] flags: ${c.register_a_events} · Register (b) [GC 29 whole] flags: ${c.register_b_whole_events} · Register (b) [GC 29 element] flags: ${c.register_b_element_events}.`,
    '',
    'States Parties with recorded notifications (events · C.N. PDFs · years · Reg(a) / Reg(b)-whole flags):',
  ];
  for (const s of data.states) {
    const span = s.min_year === s.max_year ? String(s.min_year) : `${s.min_year}–${s.max_year}`;
    const flags = [];
    if (s.register_a_flags) flags.push(`Reg(a): ${s.register_a_flags}`);
    if (s.register_b_whole_flags) flags.push(`Reg(b)-whole: ${s.register_b_whole_flags}`);
    const flagStr = flags.length ? ` · ${flags.join(', ')}` : '';
    lines.push(`- ${s.state}: ${s.events} (${s.cn_events} C.N., ${span})${flagStr}`);
  }
  lines.push(
    '',
    'States not listed above have 0 ICCPR Article 4(3) derogation notifications recorded in the UNTC/C.N. snapshot as of ' + data.snapshot_date + '.'
  );
  return lines.join('\n');
}
