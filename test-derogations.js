/**
 * Offline end-to-end test suite for the ICCPR Article 4(3) derogations corpus (Corpus #3).
 *
 * Spawns the real MCP server over stdio (src/index.js) and verifies all 3 new tools
 * without requiring network access to the UNHRDB/UHRI APIs.
 *
 * Run: node test-derogations.js
 */
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({ command: 'node', args: ['src/index.js'] });
const client = new Client({ name: 'test-derogations', version: '0.0.0' });
await client.connect(transport);

let passed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    passed += 1;
    console.log(`  PASS: ${name}`);
  });
}

try {
  // 1. Tool registration: all 8 tools across 3 separate corpora
  await check('registers all 8 tools across 3 corpora', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'list_derogation_states',
      'list_uhri_facets',
      'lookup_by_citation',
      'lookup_derogation',
      'lookup_recommendation',
      'search_derogations',
      'search_paragraphs',
      'search_recommendations',
    ]);
  });

  // 2. list_derogation_states: 46 States, 976 canonical events, snapshot 2026-10-06
  await check('list_derogation_states reports 976 canonical events and 46 States', async () => {
    const res = await client.callTool({ name: 'list_derogation_states', arguments: {} });
    assert.ok(!res.isError);
    const txt = res.content[0].text;
    assert.match(txt, /976 canonical notifications \(638 C\.N\. PDFs \+ 338 UNTC-only entries\), 46 States Parties, 1976–2026-10-06/);
    assert.match(txt, /- Burkina Faso:/);
    assert.doesNotMatch(txt, /- BURKINA FASO:/);
    assert.match(txt, /- Türkiye:/);
    assert.match(txt, /- Latvia: 9/);
  });

  // 3. Control case #1: Latvia 2020–2021 (9 merged events, zero duplication, C.N.171.2020 & C.N.378.2021)
  await check('Latvia 2020–2021 returns exactly 9 merged C.N.+UNTC events without duplication', async () => {
    const res = await client.callTool({
      name: 'search_derogations',
      arguments: { state: 'Latvia', year_start: 2020, year_end: 2021, limit: 20 },
    });
    assert.ok(!res.isError);
    const txt = res.content[0].text;
    assert.match(txt, /^9 ICCPR Art\. 4\(3\) derogation notifications \(state: Latvia · years: 2020–2021\)/);
    assert.match(txt, /C\.N\.171\.2020 \(linked UNTC U0319\)/);
    assert.match(txt, /C\.N\.378\.2021 \(linked UNTC U0325\)/);
    // C.N.171.2020 should list 12, 17 (art. 21 dropped under rules v3 after M2-AV-05)
    const idx171 = txt.indexOf('C.N.171.2020');
    const block171 = txt.slice(idx171, txt.indexOf('[derogation_id: C.N.171.2020]') + 30);
    assert.match(block171, /Provisions named: 12, 17\b/);
    assert.doesNotMatch(block171, /Provisions named:.*21/);
  });

  // 4. lookup_derogation verbatim text + linked UNTC ID resolution
  await check('lookup_derogation resolves C.N.171.2020, full .TREATIES-IV.4 symbol, and linked U0319', async () => {
    const r1 = await client.callTool({ name: 'lookup_derogation', arguments: { id: 'C.N.171.2020.TREATIES-IV.4' } });
    assert.ok(!r1.isError);
    const t1 = r1.content[0].text;
    assert.match(t1, /C\.N\.171\.2020\.TREATIES-IV\.4 — Latvia/);
    assert.match(t1, /PDF SHA-256: [0-9a-f]{64}/);
    assert.match(t1, /--- Verbatim text \(C\.N\.171\.2020\) ---/);
    assert.match(t1, /--- Linked UNTC page entry \(U0319\) ---/);
    assert.match(t1, /naming a provision is not proof of derogation/);

    const r2 = await client.callTool({ name: 'lookup_derogation', arguments: { id: 'U0319' } });
    assert.ok(!r2.isError);
    assert.match(r2.content[0].text, /Resolved UNTC entry U0319 → canonical merged notification C\.N\.171\.2020/);
  });

  // 5. Control case #2: Poland 2020 (0 hits in 2020 + context of 3 historical 1982–1983 notifications) & Germany (0 ever)
  await check('Poland 2020 and Germany return clean non-error empty responses with context', async () => {
    const pl = await client.callTool({
      name: 'search_derogations',
      arguments: { state: 'Poland', year_start: 2020, year_end: 2021 },
    });
    assert.ok(!pl.isError);
    assert.match(pl.content[0].text, /^0 ICCPR Art\. 4\(3\) derogation notifications/);
    assert.match(pl.content[0].text, /Poland has 3 recorded notifications overall \(1982–1983\)/);

    const de = await client.callTool({
      name: 'search_derogations',
      arguments: { state: 'Germany', year_start: 2020, year_end: 2021 },
    });
    assert.ok(!de.isError);
    assert.match(de.content[0].text, /^0 ICCPR Article 4\(3\) derogation notifications recorded for "Germany"/);
  });

  // 6. Control case #3: Register (a) flags (15 notices including Ethiopia C.N.243.2020 & Togo C.N.151.2021)
  await check('touches_register="a" returns all 15 Art. 4(2) flagged notices incl. Ethiopia & Togo', async () => {
    const res = await client.callTool({
      name: 'search_derogations',
      arguments: { touches_register: 'a', limit: 20 },
    });
    assert.ok(!res.isError);
    const txt = res.content[0].text;
    assert.match(txt, /^15 ICCPR Art\. 4\(3\) derogation notifications/);
    assert.match(txt, /C\.N\.243\.2020/); // Ethiopia
    assert.match(txt, /C\.N\.151\.2021/); // Togo
    assert.match(txt, /C\.N\.136\.2025/); // Burkina Faso (unlinked C.N.)
    assert.match(txt, /Register \(a\) \[Art\. 4\(2\) text\]:/);
  });

  // 7. Register (b)-whole flags (4 canonical merged events: Türkiye 2016/2018 + UK 1976/1984) + alias "Turkey"
  await check('touches_register="b_whole" returns 4 canonical Art. 10 notices and resolves "Turkey" alias', async () => {
    const all = await client.callTool({
      name: 'search_derogations',
      arguments: { touches_register: 'b_whole', limit: 10 },
    });
    assert.ok(!all.isError);
    const txt = all.content[0].text;
    assert.match(txt, /^4 ICCPR Art\. 4\(3\) derogation notifications/);
    assert.match(txt, /CCPR\/C\/21\/Rev\.1\/Add\.11 ¶13\(a\)/);

    const tr = await client.callTool({
      name: 'search_derogations',
      arguments: { state: 'Turkey', touches_register: 'b_whole' },
    });
    assert.ok(!tr.isError);
    assert.match(tr.content[0].text, /^2 ICCPR Art\. 4\(3\) derogation notifications \(state: Türkiye/);
  });

  // 8. Pre-2015 article filter emits explicit coverage warning; 2015+ does not
  await check('article filter emits pre-2015 coverage note when year_start < 2015 and omits it for 2015+', async () => {
    const pre = await client.callTool({
      name: 'search_derogations',
      arguments: { article: 9, year_start: 1980, year_end: 2010, limit: 5 },
    });
    assert.match(pre.content[0].text, /Coverage note: Full C\.N\. PDFs cover 2015–2026/);

    const post = await client.callTool({
      name: 'search_derogations',
      arguments: { article: 9, year_start: 2020, year_end: 2022, limit: 5 },
    });
    assert.doesNotMatch(post.content[0].text, /Coverage note:/);
  });

  // 9. Edge cases: multi-C.N. U0523, citation conflict U0141, undated C.N.335.2026, Palestine U0876, C.N.600.2016/U0263
  await check('preserves all edge-case provenance notes (U0523, U0141, C.N.335.2026, U0876, C.N.600.2016)', async () => {
    const u523 = await client.callTool({ name: 'lookup_derogation', arguments: { id: 'U0523' } });
    assert.ok(!u523.isError);
    assert.match(u523.content[0].text, /cites 2 Depositary Notifications \(C\.N\.384\.2018, C\.N\.323\.2018\)|cites 2 Depositary Notifications \(C\.N\.323\.2018, C\.N\.384\.2018\)/);

    const u141 = await client.callTool({ name: 'lookup_derogation', arguments: { id: 'U0141' } });
    assert.ok(!u141.isError);
    assert.match(u141.content[0].text, /UNTC citation conflict: cites C\.N\.186\.2022/);

    const c335 = await client.callTool({ name: 'lookup_derogation', arguments: { id: 'C.N.335.2026' } });
    assert.ok(!c335.isError);
    assert.match(c335.content[0].text, /cut year/);
    assert.match(c335.content[0].text, /2026-08-17/);

    const u876 = await client.callTool({ name: 'lookup_derogation', arguments: { id: 'U0876' } });
    assert.ok(!u876.isError);
    assert.match(u876.content[0].text, /UNTC entry lacks a receipt-date header/);

    const c600 = await client.callTool({ name: 'lookup_derogation', arguments: { id: 'C.N.600.2016' } });
    assert.ok(!c600.isError);
    assert.match(c600.content[0].text, /Provisions named \(Covenant context\): 12\b/);
  });

  // 10. Unknown ID returns isError: true cleanly
  await check('lookup_derogation returns isError=true for unknown ID', async () => {
    const res = await client.callTool({ name: 'lookup_derogation', arguments: { id: 'C.N.9999.2099' } });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /No ICCPR derogation notification found/);
  });

  console.log(`\nALL ${passed} DEROGATIONS MCP TESTS PASSED.`);
} finally {
  await client.close();
}
process.exit(0);
