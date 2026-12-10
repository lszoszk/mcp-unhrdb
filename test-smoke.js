// Smoke test: spawn the server over stdio, list tools, call both.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({ command: 'node', args: ['src/index.js'] });
const client = new Client({ name: 'smoke', version: '0.0.0' });
await client.connect(transport);

const tools = await client.listTools();
console.log('TOOLS:', tools.tools.map(t => t.name).join(', '));

const s = await client.callTool({ name: 'search_paragraphs', arguments: { query: 'best interests of the child digital', scope: 'gc', limit: 2 } });
console.log('\n--- search_paragraphs ---\n' + s.content[0].text.slice(0, 700));

const c = await client.callTool({ name: 'lookup_by_citation', arguments: { citation: 'CRC/C/GC/25 ¶12' } });
console.log('\n--- lookup_by_citation ---\n' + c.content[0].text.slice(0, 700));

const c2 = await client.callTool({ name: 'lookup_by_citation', arguments: { citation: 'A/HRC/61/42 para 10' } });
console.log('\n--- lookup (SP, ¶10) ---\n' + c2.content[0].text.slice(0, 300));

const c3 = await client.callTool({ name: 'lookup_by_citation', arguments: { citation: 'CEDAW/C/GC/30' } });
console.log('\n--- lookup (doc only) ---\n' + c3.content[0].text.slice(0, 400));

// Regressions (2 Dec 2026): the committee/year filters were sent under names
// the API ignores, and decimal paragraph numbers of decisions did not parse.
const jur = await client.callTool({ name: 'search_paragraphs', arguments: { query: '"best interests of the child"', scope: 'jur', committee: 'CRC', limit: 20 } });
const jurBodies = new Set([...jur.content[0].text.matchAll(/\((\w+) · \d{4}\)/g)].map(m => m[1]));
console.log('\n--- search_paragraphs (jur, committee CRC) ---\n' + jur.content[0].text.split('\n')[0] + `\nbodies in hits: ${[...jurBodies].join(', ')}`);
if (jurBodies.size !== 1 || !jurBodies.has('CRC')) throw new Error('committee filter ignored');

const yr = await client.callTool({ name: 'search_paragraphs', arguments: { query: '"best interests of the child"', scope: 'jur', committee: 'CRC', year: 2021, limit: 20 } });
const years = new Set([...yr.content[0].text.matchAll(/\(\w+ · (\d{4})\)/g)].map(m => m[1]));
console.log('\n--- search_paragraphs (jur, CRC, 2021) ---\n' + yr.content[0].text.split('\n')[0] + `\nyears in hits: ${[...years].join(', ')}`);
if (years.size !== 1 || !years.has('2021')) throw new Error('year filter ignored');

const dec = await client.callTool({ name: 'lookup_by_citation', arguments: { citation: 'CRC/C/86/D/51/2018 ¶12.4' } });
console.log('\n--- lookup (decision, ¶12.4) ---\n' + dec.content[0].text.slice(0, 300));
if (dec.isError || !dec.content[0].text.startsWith('CRC/C/86/D/51/2018 ¶12.4')) throw new Error('decimal paragraph not resolved');

const op = await client.callTool({ name: 'lookup_by_citation', arguments: { citation: 'CRC/C/100/D/155/2021, para. OP1-18' } });
console.log('\n--- lookup (individual opinion, OP1-18) ---\n' + op.content[0].text.slice(0, 200));
if (op.isError) throw new Error('opinion paragraph not resolved');

// --- UHRI recommendations corpus (second dataset) ---
const f = await client.callTool({ name: 'list_uhri_facets', arguments: { kind: 'all' } });
console.log('\n--- list_uhri_facets ---\n' + f.content[0].text.slice(0, 500));

const rec = await client.callTool({ name: 'search_recommendations', arguments: { query: 'torture', countries: ['Poland'], bodies: ['CAT'], limit: 2 } });
console.log('\n--- search_recommendations (Poland · CAT · "torture") ---\n' + rec.content[0].text.slice(0, 800));

const annId = (rec.content[0].text.match(/annotation_id:\s*([0-9a-f-]{36})/i) || [])[1];
if (annId) {
  const one = await client.callTool({ name: 'lookup_recommendation', arguments: { annotation_id: annId } });
  console.log(`\n--- lookup_recommendation (${annId.slice(0, 8)}…) ---\n` + one.content[0].text.slice(0, 500));
}

// --- ICCPR Article 4(3) derogations corpus (third dataset) ---
const dStates = await client.callTool({ name: 'list_derogation_states', arguments: {} });
console.log('\n--- list_derogation_states ---\n' + dStates.content[0].text.slice(0, 450));

const dLatvia = await client.callTool({ name: 'search_derogations', arguments: { state: 'Latvia', year_start: 2020, year_end: 2021, limit: 10 } });
console.log('\n--- search_derogations (Latvia 2020–2021) ---\n' + dLatvia.content[0].text.slice(0, 600));

const dOne = await client.callTool({ name: 'lookup_derogation', arguments: { id: 'C.N.171.2020' } });
console.log('\n--- lookup_derogation (C.N.171.2020) ---\n' + dOne.content[0].text.slice(0, 500));

await client.close();
process.exit(0);
