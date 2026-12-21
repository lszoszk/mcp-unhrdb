/**
 * mcp-unhrdb shared server factory.
 *
 * Builds an McpServer with the two UNHRDB tools and the API client. Used by
 * both entry points:
 *   - src/index.js  stdio  (Claude Code / Claude Desktop)
 *   - src/http.js   HTTP   (remote: Cowork, claude.ai, registry)
 *
 * Three corpora, strictly separate (never blended — each tool queries exactly
 * one source):
 *   - UNHRDB paragraphs   (search_paragraphs / lookup_by_citation)           -> UNHRDB_API_BASE
 *   - UHRI recommendations (search_recommendations / lookup_recommendation /
 *                           list_uhri_facets)                                -> UHRI_API_BASE
 *   - ICCPR derogations   (search_derogations / lookup_derogation /
 *                           list_derogation_states)                          -> data/iccpr_derogations.json.gz
 *
 * Config (env):
 *   UNHRDB_API_BASE     default https://150.254.115.204/unhrdb-api/api
 *   UNHRDB_API_KEY      optional token sent as X-API-Key to the UNHRDB API
 *   UHRI_API_BASE       default https://150.254.115.204/uhri-api/api
 *   UHRI_API_KEY        optional token for the UHRI API (public route needs none)
 *   UNHRDB_INSECURE_TLS "0" (default) — strict TLS; the public APIs carry a
 *                       Let's Encrypt certificate. Set "1" only for a self-hosted
 *                       API behind a self-signed cert.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import https from 'node:https';
import http from 'node:http';
import zlib from 'node:zlib';
import {
  getDataPath as getDerogationsDataPath,
  listDerogationStates,
  lookupDerogation,
  searchDerogations,
} from './derogations.js';

const API_BASE = (process.env.UNHRDB_API_BASE || 'https://150.254.115.204/unhrdb-api/api').replace(/\/$/, '');
const API_KEY = process.env.UNHRDB_API_KEY || '';
// UHRI+ recommendations corpus — a *second*, distinct dataset on the same VM
// (the /uhri-api records API). The public route needs no key; server-side Node
// is not CORS-bound, so that API's browser-only ACAO pin is irrelevant here.
const UHRI_API_BASE = (process.env.UHRI_API_BASE || 'https://150.254.115.204/uhri-api/api').replace(/\/$/, '');
const UHRI_API_KEY = process.env.UHRI_API_KEY || '';
const INSECURE_TLS = (process.env.UNHRDB_INSECURE_TLS ?? '0') === '1';
// Cap on values per filter array (198 States, 70 bodies). With a max length,
// zod rejects an oversized array at once instead of validating every element
// (GHSA-mrhx-c7xc-m3w5: one issue object per bad element, unbounded).
const MAX_FILTER_VALUES = 200;

export const config = {
  API_BASE,
  API_KEY,
  UHRI_API_BASE,
  UHRI_API_KEY,
  INSECURE_TLS,
  DEROGATIONS_DATA: getDerogationsDataPath(),
};

// The VM serves the API behind a self-signed cert. Scope the relaxed TLS to
// an explicit agent rather than the global NODE_TLS_REJECT_UNAUTHORIZED so we
// don't weaken TLS for any other request this process might make.
const httpsAgent = new https.Agent({ rejectUnauthorized: !INSECURE_TLS });

// Use node:http(s) directly rather than global fetch: native fetch (undici)
// ignores a custom `agent`, so the self-signed-cert bypass would not apply.
// Generic over `base`/`apiKey` so both corpora share one request path.
function requestJson(base, path, params = {}, apiKey = '') {
  const url = new URL(base + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const isHttps = url.protocol === 'https:';
  const lib = isHttps ? https : http;
  const headers = { accept: 'application/json' };
  if (apiKey) headers['x-api-key'] = apiKey;
  const opts = { headers };
  if (isHttps) opts.agent = httpsAgent;
  return new Promise((resolve, reject) => {
    const req = lib.get(url, opts, (res) => {
      // nginx serves the precomputed/cached endpoints (facets, analytics, map,
      // summary) gzip-encoded regardless of Accept-Encoding, and node:http does
      // not auto-decompress — so decode by Content-Encoding before parsing.
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      const stream =
        enc === 'gzip'    ? res.pipe(zlib.createGunzip()) :
        enc === 'deflate' ? res.pipe(zlib.createInflate()) :
        enc === 'br'      ? res.pipe(zlib.createBrotliDecompress()) :
        res;
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('error', reject);
      stream.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`API ${res.statusCode} for ${url.host}${url.pathname}${url.search}`));
        }
        const body = Buffer.concat(chunks).toString('utf8');
        try { resolve(JSON.parse(body)); }
        catch (e) { reject(new Error(`Bad JSON from ${url.pathname}: ${e.message}`)); }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error('API request timed out (15s)')));
  });
}

// UNHRDB paragraph corpus (Treaty Body General Comments / jurisprudence / SP).
const apiGet = (path, params) => requestJson(API_BASE, path, params, API_KEY);
// UHRI+ recommendations corpus.
const uhriGet = (path, params) => requestJson(UHRI_API_BASE, path, params, UHRI_API_KEY);

// "CRC/C/GC/25" -> "crc-c-gc-25"  ·  "CEDAW/C/GC/30/Add.1" -> "cedaw-c-gc-30-add-1"
function signatureToDocId(sig) {
  return sig.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Split "CRC/C/GC/25 ¶12" / "A/HRC/61/42 para 10" / "E/C.12/GC/27, para. 4"
// into { signature, paraNumber }. paraNumber may be undefined.
// Paragraph numbers can be decimal in decisions ("CRC/C/86/D/51/2018 ¶12.4")
// and carry a prefix in individual opinions and annexes ("¶OP1-18", "¶A1-3").
const PARA_NO = '(?:(?:OP|A)\\d+-)?\\d+(?:\\.\\d+)*[a-z]?';
const CITATION_RE = new RegExp(
  `[¶§]\\s*(${PARA_NO})\\s*$|\\b(?:para(?:graph)?\\.?|paras?\\.?)\\s*(${PARA_NO})\\s*$`, 'i');
export function parseCitation(raw) {
  const text = raw.trim().replace(/[.,;:)\]]+$/, '');
  const m = text.match(CITATION_RE);
  let paraNumber, signature;
  if (m) {
    paraNumber = (m[1] || m[2]).trim();
    signature = text.slice(0, m.index).replace(/[,;\s]+$/, '').trim();
  } else {
    signature = text;
  }
  return { signature, paraNumber };
}

function formatHit(h) {
  const sig = h.signature || h.doc_id;
  const where = [h.committee, h.year].filter(Boolean).join(' · ');
  const num = h.n ? `¶${h.n}` : `#${h.idx}`;
  return `${sig} ${num}${where ? ` (${where})` : ''}\n${h.text}\n[para_id: ${h.para_id} · doc_id: ${h.doc_id}]`;
}

// The UHRI export carries a leading "- " artefact on Body / AnnotationType
// (and in the bodies facet) — strip it for display and de-dup.
const _deprefix = (s) => String(s || '').replace(/^[-\s]+/, '').trim();

// One UHRI recommendation, verbatim, with citation metadata.
// Records of other sources (bayefsky.com, concluding observations of
// 1986–2006) carry Source/SourceNote and an exact Citation ("A/57/40 (Vol. I),
// para. 80 (4)"); OHCHR UHRI records have neither.
const _isOtherSource = (r) => r.Source && r.Source !== 'ohchr';
const _sourceLine = (r) => _isOtherSource(r)
  ? `Source: ${r.Source === 'bayefsky' ? 'bayefsky.com (text as of November 2012), not the OHCHR UHRI' : r.Source}${r.TagsOrigin === 'automatic' ? '; themes assigned automatically' : ''}`
  : '';

function formatRec(r) {
  const sym = r.Citation || r.Symbol || '(no UN document symbol)';
  const where = [_deprefix(r.Body), (r.Countries || [])[0], (r.PublicationDate || '').slice(0, 4)]
    .filter(Boolean).join(' · ');
  const type = _deprefix(r.AnnotationType);
  const text = (r.TextPlainCleaned || r.Text || '').trim();
  const themes = (r.Themes || []).slice(0, 4).join('; ');
  const src = _sourceLine(r);
  return `${sym}${where ? ` (${where})` : ''}${type ? ` — ${type}` : ''}\n${text}` +
    (themes ? `\nThemes: ${themes}` : '') +
    (src ? `\n${src}` : '') +
    `\n[annotation_id: ${r.AnnotationId}]`;
}

// One UHRI record in full detail (for lookup_recommendation): every label,
// both the section path and the complete verbatim text.
function formatRecFull(r) {
  const lines = [`${r.Citation || r.Symbol || '(no UN document symbol)'} — ${_deprefix(r.AnnotationType) || 'record'}`];
  const meta = [_deprefix(r.Body), (r.Countries || []).join(', '), (r.PublicationDate || '').slice(0, 10)]
    .filter(Boolean).join(' · ');
  if (meta) lines.push(meta);
  if (r.StateAsReported) lines.push(`State as named in the document: ${r.StateAsReported}`);
  const section = (r.SectionHeadings || []).filter(Boolean).join(' > ');
  if (section) lines.push(`Section: ${section}`);
  lines.push('', (r.TextPlainCleaned || r.Text || '').trim(), '');
  const label = (name, arr) => (arr || []).length ? lines.push(`${name}: ${arr.join('; ')}`) : 0;
  label('Themes', r.Themes);
  label('Affected persons', r.AffectedPersons);
  label('SDGs', r.Sdgs);
  label('Regions', r.Regions);
  if (_isOtherSource(r)) {
    lines.push(_sourceLine(r));
    if (r.SourceNote) lines.push(r.SourceNote);
    if (r.SourceUrl) lines.push(`Source file: ${r.SourceUrl}`);
  }
  lines.push(`[annotation_id: ${r.AnnotationId} · document_id: ${r.DocumentId} · symbol: ${r.Symbol || '—'}]`);
  return lines.join('\n');
}

// Build a fresh McpServer with both tools registered. A new instance per
// call keeps the HTTP transport's stateless mode safe (no shared session).
export function buildServer() {
  const server = new McpServer({ name: 'mcp-unhrdb', version: '0.5.0' });

  server.registerTool(
    'search_paragraphs',
    {
      title: 'Search UN human rights paragraphs',
      description:
        'Full-text search over the UN Human Rights Database — paragraph-level corpus of Treaty Body General Comments (gc), individual-communication jurisprudence (jur), and Special Procedures reports (sp). Returns verbatim paragraphs with their UN signature and paragraph number for citation. Use scope to restrict to one collection. This is the treaty-body / expert-commentary corpus; for recommendations and observations addressed to individual States (the separate UHRI dataset), use search_recommendations instead — the two corpora are never combined.',
      inputSchema: {
        query: z.string().min(1).describe('Search terms, e.g. "adequate housing" or "best interests of the child".'),
        scope: z.enum(['all', 'gc', 'jur', 'sp']).default('all').describe('Collection: gc = General Comments, jur = jurisprudence, sp = Special Procedures, all = everything.'),
        committee: z.string().optional().describe('Optional committee filter, e.g. "CESCR", "CCPR", "CRC".'),
        year: z.coerce.number().int().optional().describe('Optional exact-year filter, e.g. 2021.'),
        limit: z.coerce.number().int().min(1).max(20).default(10).describe('Max paragraphs to return (1–20).'),
        page: z.coerce.number().int().min(1).default(1).describe('Page of results (server pages are 20 wide).'),
      },
    },
    async ({ query, scope, committee, year, limit, page }) => {
      // The API's filter names: `body` matches a treaty, committee or mandate
      // (so "CRC" filters General Comments and decisions alike); the year is a
      // range. It ignores `committee` and `year`, which the tool once sent.
      const data = await apiGet('/search', {
        q: query, scope, body: committee, year_from: year, year_to: year, page,
      });
      const hits = (data.hits || []).slice(0, limit);
      const header =
        `${data.total} match${data.total === 1 ? '' : 'es'} for "${query}" (scope: ${scope})` +
        (data.breakdown ? ` — gc ${data.breakdown.gc}, jur ${data.breakdown.jur}, sp ${data.breakdown.sp}` : '') +
        `\nShowing ${hits.length} (page ${data.page}).`;
      const body = hits.length ? hits.map(formatHit).join('\n\n') : 'No paragraphs matched.';
      return { content: [{ type: 'text', text: `${header}\n\n${body}` }] };
    }
  );

  server.registerTool(
    'lookup_by_citation',
    {
      title: 'Resolve a UN citation to its paragraph',
      description:
        'Resolve a UN document citation to its verbatim paragraph(s). Accepts a signature with an optional paragraph number, e.g. "CRC/C/GC/25 ¶12", "A/HRC/61/42 para 10", or just "CEDAW/C/GC/30" for document metadata. Matches on the printed paragraph number (¶), not internal index.',
      inputSchema: {
        citation: z.string().min(1).describe('A UN citation, e.g. "CRC/C/GC/25 ¶12" or "ICCPR GC34 para 22".'),
      },
    },
    async ({ citation }) => {
      const { signature, paraNumber } = parseCitation(citation);
      const docId = signatureToDocId(signature);
      let doc;
      try {
        doc = await apiGet(`/document/${encodeURIComponent(docId)}`);
      } catch (e) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Could not resolve "${signature}" (tried doc_id "${docId}"): ${e.message}` }],
        };
      }
      const d = doc.document || {};
      const sig = d.signature || signature;
      const meta = [d.committee, d.year].filter(Boolean).join(' · ');
      const title = d.name_short || d.name || '';

      if (!paraNumber) {
        const count = (doc.paragraphs || []).length;
        const labels = (doc.labels || []).join(', ');
        return {
          content: [{
            type: 'text',
            text: `${sig} — ${title}${meta ? ` (${meta})` : ''}\n${count} paragraph${count === 1 ? '' : 's'}.` +
              (labels ? `\nLabels: ${labels}` : '') +
              (d.link ? `\nSource: ${d.link}` : '') +
              `\n\n(Add a paragraph number to retrieve text, e.g. "${sig} ¶1".)`,
          }],
        };
      }

      const want = paraNumber.toLowerCase();
      const para =
        (doc.paragraphs || []).find(p => String(p.n).toLowerCase() === want) ||
        (doc.paragraphs || []).find(p => String(p.idx) === want);

      if (!para) {
        return {
          isError: true,
          content: [{ type: 'text', text: `${sig} resolved, but no paragraph numbered "${paraNumber}" was found (document has ${doc.paragraphs?.length ?? 0} paragraphs).` }],
        };
      }
      return {
        content: [{
          type: 'text',
          text: `${sig} ¶${para.n}${meta ? ` (${meta})` : ''}` +
            (para.section ? `\nSection: ${para.section}` : '') +
            `\n\n${para.text}\n\n[para_id: ${para.para_id}]` +
            (d.link ? `\nSource: ${d.link}` : ''),
        }],
      };
    }
  );

  // ---------------------------------------------------------------------------
  // UHRI recommendations corpus — the second dataset. Distinct backend, distinct
  // tools; a call here never touches the paragraph corpus above.
  // ---------------------------------------------------------------------------

  server.registerTool(
    'search_recommendations',
    {
      title: 'Search UHRI recommendations to States',
      description:
        'Full-text + faceted search over the UHRI+ dataset — ~321,000 human-rights RECOMMENDATIONS and observations addressed to individual UN Member States by the Universal Periodic Review, Treaty Bodies and Special Procedures (1986–present). Two sources: the OHCHR Universal Human Rights Index (~280,000 records, 2006–present) and ~40,700 paragraphs of treaty-body concluding observations of 1986–2006 from bayefsky.com (text as of November 2012; one record per numbered paragraph; themes, SDGs and groups assigned automatically). Returns each item verbatim with its UN document symbol (with the paragraph number where known), issuing body, country, year and annotation_id for citation; bayefsky.com records are marked with their source. This is the State-directed recommendations corpus; for the text of General Comments, individual-communication jurisprudence, or Special Procedures thematic reports, use search_paragraphs instead — the two corpora are never combined. Call list_uhri_facets first for exact country names and body codes.',
      inputSchema: {
        query: z.string().optional().describe('Free-text terms matched against the recommendation text, e.g. "solitary confinement". Optional — omit to browse by filters alone.'),
        countries: z.array(z.string()).max(MAX_FILTER_VALUES).optional().describe('Country names as used by the UN, e.g. ["Poland","France"]. Multiple values = OR. See list_uhri_facets.'),
        bodies: z.array(z.string()).max(MAX_FILTER_VALUES).optional().describe('Issuing-body codes, e.g. ["CAT","CCPR","UPR","CEDAW"]. Multiple = OR. See list_uhri_facets.'),
        themes: z.array(z.string()).max(MAX_FILTER_VALUES).optional().describe('Exact (long, human-readable) theme labels. Multiple = OR. Read valid labels off a first unfiltered result.'),
        affected_persons: z.array(z.string()).max(MAX_FILTER_VALUES).optional().describe('Concerned/affected-group labels, e.g. ["Women & girls","Children"]. Multiple = OR.'),
        sdgs: z.array(z.string()).max(MAX_FILTER_VALUES).optional().describe('Sustainable Development Goal labels or numbers. Multiple = OR.'),
        annotation_type: z.string().optional().describe('Item type, typically "Recommendations" or "Observations". Omit for all types.'),
        year_start: z.coerce.number().int().optional().describe('Earliest publication year, inclusive (e.g. 2015).'),
        year_end: z.coerce.number().int().optional().describe('Latest publication year, inclusive.'),
        limit: z.coerce.number().int().min(1).max(20).default(10).describe('Max recommendations to return (1–20).'),
        page: z.coerce.number().int().min(1).default(1).describe('Page of results.'),
      },
    },
    async ({ query, countries, bodies, themes, affected_persons, sdgs, annotation_type, year_start, year_end, limit, page }) => {
      // Separators mirror the live dashboard's buildParams: comma for
      // countries/bodies/type, pipe for themes/affected_persons/sdgs (their
      // labels contain commas). The API normalises the "- " body prefix itself.
      const data = await uhriGet('/data/records', {
        text_query: query,
        countries: (countries || []).join(','),
        bodies: (bodies || []).join(','),
        themes: (themes || []).join('|'),
        affected_persons: (affected_persons || []).join('|'),
        sdgs: (sdgs || []).join('|'),
        annotation_type,
        year_start,
        year_end,
        page,
        page_size: limit,
        sort_by: 'publication_date',
        sort_dir: 'desc',
      });
      const recs = data.records || [];
      const applied = [
        countries?.length && `countries: ${countries.join(', ')}`,
        bodies?.length && `bodies: ${bodies.join(', ')}`,
        annotation_type && `type: ${annotation_type}`,
        (year_start || year_end) && `years: ${year_start || '…'}–${year_end || '…'}`,
      ].filter(Boolean).join(' · ');
      const total = data.total_records ?? 0;
      const header =
        `${total.toLocaleString('en-US')} recommendation${total === 1 ? '' : 's'}` +
        (query ? ` for "${query}"` : '') + (applied ? ` (${applied})` : '') +
        `\nShowing ${recs.length} (page ${data.page} of ${data.total_pages ?? 1}).`;
      const body = recs.length ? recs.map(formatRec).join('\n\n') : 'No recommendations matched these filters.';
      return { content: [{ type: 'text', text: `${header}\n\n${body}` }] };
    }
  );

  server.registerTool(
    'list_uhri_facets',
    {
      title: 'List UHRI filter values',
      description:
        'List the valid filter values for search_recommendations — the country names, issuing-body codes, region groups, annotation types and year span (1986–present) in the UHRI+ recommendations dataset. Call this when you need exact country/body spellings before filtering. This describes the recommendations corpus only, not the paragraph corpus (search_paragraphs).',
      inputSchema: {
        kind: z.enum(['all', 'countries', 'bodies', 'regions', 'types']).default('all').describe('Which facet to list; "all" returns a compact summary of each (countries listed on request).'),
      },
    },
    async ({ kind }) => {
      const f = await uhriGet('/data/facets', {});
      // De-prefix, de-dup, and drop internal UUID artefacts that leak into the
      // facet lists (a few appear under `types`) so agents never see them as
      // selectable filter values.
      const _isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
      const clean = (arr) => [...new Set((arr || []).map(_deprefix).filter((s) => s && !_isUuid(s)))].sort();
      const countries = clean(f.countries), bodies = clean(f.bodies), regions = clean(f.regions), types = clean(f.types);
      const list = (label, arr) => `${label} (${arr.length}): ${arr.join(', ')}`;
      let text;
      if (kind === 'countries') text = list('Countries', countries);
      else if (kind === 'bodies') text = list('Bodies', bodies);
      else if (kind === 'regions') text = list('Regions', regions);
      else if (kind === 'types') text = list('Annotation types', types);
      else text =
        `UHRI dataset — ${(f.total_records ?? 0).toLocaleString('en-US')} recommendations, ${f.min_year}–${f.max_year}.\n\n` +
        `${list('Bodies', bodies)}\n\n${list('Regions', regions)}\n\n${list('Annotation types', types)}\n\n` +
        `Countries: ${countries.length} — call list_uhri_facets with kind="countries" for the full list.\n` +
        `Themes, affected_persons and SDGs are long free-text labels; pass exact strings to search_recommendations.`;
      return { content: [{ type: 'text', text }] };
    }
  );

  server.registerTool(
    'lookup_recommendation',
    {
      title: 'Fetch one UHRI recommendation by id',
      description:
        'Retrieve the full verbatim record for a single UHRI+ recommendation by its annotation_id (shown in search_recommendations results: a UUID for OHCHR UHRI records, e.g. "[annotation_id: 7ea1…]", or "bayefsky-…" for the concluding observations of 1986–2006 from bayefsky.com). Returns the complete item — full text, UN document symbol and paragraph, issuing body, country, date, themes, affected persons, SDGs, and for bayefsky.com records the source note, the source file and the State as named in the document. This reads the UHRI recommendations corpus; to resolve a General-Comment / jurisprudence / Special-Procedures citation, use lookup_by_citation instead.',
      inputSchema: {
        annotation_id: z.string().min(1).describe('The annotation_id from a search_recommendations result (a UUID, or "bayefsky-…").'),
      },
    },
    async ({ annotation_id }) => {
      let doc;
      try {
        doc = await uhriGet(`/data/record/${encodeURIComponent(annotation_id)}`);
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: `Could not fetch annotation_id "${annotation_id}": ${e.message}` }] };
      }
      const r = doc.record || doc;
      if (!r || !r.AnnotationId) {
        return { isError: true, content: [{ type: 'text', text: `No recommendation found with annotation_id "${annotation_id}".` }] };
      }
      return { content: [{ type: 'text', text: formatRecFull(r) }] };
    }
  );

  // ---------------------------------------------------------------------------
  // ICCPR Article 4(3) Derogations corpus — the third dataset. Distinct static
  // UNTC + C.N. snapshot (Lean-verified M1/M2); never blended with paragraphs
  // or UHRI recommendations.
  // ---------------------------------------------------------------------------

  server.registerTool(
    'search_derogations',
    {
      title: 'Search ICCPR Art. 4(3) derogation notifications',
      description:
        'Search and filter the ICCPR Article 4(3) derogations register — 976 canonical notifications merged from 974 UNTC entries (1976–2026-10-06) and 638 UN Depositary Notification PDFs (2015–2026-10-06), across 46 States Parties, with Lean-verified Register (a) [Art. 4(2) text] and Register (b) [General Comment No. 29] tags. Returns "provisions named" in a Covenant context (naming an article is NOT proof of derogation: notices also name articles to withdraw or exclude them). Strictly separate from UNHRDB paragraphs and UHRI recommendations: for Human Rights Committee Concluding Observations reacting to a State\'s derogations, follow up with search_recommendations (bodies: ["CCPR"], year_start >= derogation year). For full verbatim text of one notice, call lookup_derogation.',
      inputSchema: {
        state: z.string().optional().describe('State Party name (accepts common UN aliases like "Turkey"/"Türkiye", "UK", "Russia", "Palestine", "Latvia"). Call list_derogation_states for the exact 46-State list.'),
        article: z.coerce.number().int().min(1).max(53).optional().describe('ICCPR article number (1–53) named in the notice. Note: pre-2015 UNTC summaries frequently omit article numbers.'),
        query: z.string().optional().describe('Free-text search over verbatim C.N./UNTC text (bare words are ANDed; wrap phrases in quotes, e.g. \'"martial law"\' or \'COVID-19\').'),
        year_start: z.coerce.number().int().min(1976).max(2100).optional().describe('Earliest notification year, inclusive (e.g. 2020).'),
        year_end: z.coerce.number().int().min(1976).max(2100).optional().describe('Latest notification year, inclusive (e.g. 2021).'),
        touches_register: z.enum(['all', 'a', 'b_whole', 'b_element']).default('all').describe('Filter by Lean-verified non-derogable register: "a" = Art. 4(2) text (6, 7, 8(1)-(2), 11, 15, 16, 18, or art. 8 whole); "b_whole" = GC 29 whole protection (art. 10, 9(4), 14(2)); "b_element" = GC 29 protected element (arts. 2, 3, 9, 12, 14, 20, 23(4), 24(1), 25, 26, 27); "all" = no register filter.'),
        include_text: z.boolean().default(false).describe('If true, include full verbatim notice text inline (default false returns a short excerpt; use lookup_derogation for one notice in full).'),
        limit: z.coerce.number().int().min(1).max(20).default(10).describe('Max notifications to return (1–20).'),
        page: z.coerce.number().int().min(1).default(1).describe('Page of results.'),
      },
    },
    async (args) => {
      const text = searchDerogations(args);
      return { content: [{ type: 'text', text }] };
    }
  );

  server.registerTool(
    'lookup_derogation',
    {
      title: 'Fetch one ICCPR derogation notification verbatim',
      description:
        'Retrieve the complete verbatim text and full provenance metadata of a single ICCPR Article 4(3) derogation notification by its C.N. symbol (e.g. "C.N.171.2020" or "C.N.171.2020.TREATIES-IV.4") or UNTC entry ID (e.g. "U0948", or a linked UNTC ID like "U0319"). Returns the verbatim C.N. text, any linked UNTC entry text, both dates (with date-difference notes), PDF SHA-256, provisions named, and Register (a)/(b) tags with General Comment No. 29 pins.',
      inputSchema: {
        id: z.string().min(1).describe('C.N. symbol (e.g. "C.N.171.2020") or UNTC entry ID (e.g. "U0948") from search_derogations.'),
      },
    },
    async ({ id }) => {
      const res = lookupDerogation(id);
      return { isError: !res.found, content: [{ type: 'text', text: res.text }] };
    }
  );

  server.registerTool(
    'list_derogation_states',
    {
      title: 'List States in the ICCPR derogations register',
      description:
        'List all 46 States Parties that have filed ICCPR Article 4(3) derogation notifications in the UNTC/C.N. snapshot (1976–2026-10-06), with event counts, C.N. PDF counts, year spans, and Register (a) / Register (b)-whole flag counts. Call this first to verify State spellings or check whether a State has ever notified under Article 4.',
      inputSchema: {},
    },
    async () => {
      return { content: [{ type: 'text', text: listDerogationStates() }] };
    }
  );

  return server;
}
