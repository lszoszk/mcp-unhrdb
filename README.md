# mcp-unhrdb

[![MCP](https://img.shields.io/badge/MCP-Server-blue)](https://modelcontextprotocol.io) [![Node](https://img.shields.io/badge/Node-18%2B-brightgreen)](https://nodejs.org) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE) [![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.21319705.svg)](https://doi.org/10.5281/zenodo.21319705)

Model Context Protocol server for **three UN human-rights corpora**, exposed as
eight read-only tools over one connector:

1. **UNHRDB paragraphs** — a paragraph-level corpus of UN Treaty Body General
   Comments, individual-communication jurisprudence, and Special Procedures
   reports (≈323,000 paragraphs across ≈6,080 documents, citable to the
   paragraph number).
2. **UHRI+ recommendations** — more than 320,000 recommendations and
   observations addressed to individual UN Member States by the Universal
   Periodic Review, Treaty Bodies and Special Procedures (1986–present), citable
   by UN document symbol. Two sources: the OHCHR Universal Human Rights Index
   (about 280,000 records, 2006–present) and about 40,700 paragraphs of
   treaty-body concluding observations of 1986–2006 from
   [bayefsky.com](https://www.bayefsky.com/) (text as of November 2012, one
   record per numbered paragraph, themes assigned automatically); results mark
   the second source.
3. **ICCPR Article 4(3) derogations** — 976 canonical notifications across 46
   States Parties, merged from 974 UNTC entries (1976–2026-10-06) and 638 UN
   Depositary Notification PDFs (2015–2026-10-06), tagged with Lean-verified
   Register (a) [ICCPR art. 4(2)] and Register (b) [General Comment No. 29]
   classifications, served from a prebuilt SHA-256-pinned snapshot
   (`data/iccpr_derogations.json.gz`).

The three corpora are **never blended** — each tool queries exactly one source,
so a recommendations search can't return a General Comment or a derogation
notice and vice versa. Ask in plain language ("search the *recommendations*
for…" / "in *General Comments* only" / "Latvia's ICCPR *derogations* in 2020")
and the tool descriptions route it.

It runs as a stdio (or HTTP) process and is a thin wrapper over the live HTTP
APIs: it adds no index of its own, it just re-exposes the search backends over
MCP so any client (Claude Desktop, Claude Code, Cowork) can query them natively.

Companion to the [UNHRD search interface](https://lszoszk.github.io/generalcomments/)
and the [UHRI+ analytics dashboard](https://lszoszk.github.io/UnitedNations_recommendations/).

> **Not a developer? Start here:** [lszoszk.github.io/UnitedNations_recommendations/ai.html](https://lszoszk.github.io/UnitedNations_recommendations/ai.html) —
> a one-page guide you can paste into your AI assistant and let it connect you.
> The server is hosted; there is nothing to install.
>
> **Hosted endpoint (Streamable HTTP, no token):** `https://150.254.115.204/unhrdb-mcp-rpc/mcp`
> Add it as a custom connector in Claude (Customize → Connectors → Add custom
> connector), in ChatGPT (Developer mode → connector URL), or in Claude Code:
> `claude mcp add --transport http unhrdb https://150.254.115.204/unhrdb-mcp-rpc/mcp --scope user`.
>
> The local install below is for people who want to run the server themselves
> (Claude Desktop stdio, development, self-hosting).

## Skills for Claude

The **`unhrdb` plugin** bundles the hosted connector with three skills that
teach Claude how to research UN human rights law properly: pick the right kind
of source, search the way the index works, quote verbatim, pin every statement
to a UN symbol and paragraph, and check what it cites.

| Skill | Use it to |
|---|---|
| [`un-human-rights-research`](plugins/unhrdb/skills/un-human-rights-research/SKILL.md) | Answer a question of UN human rights law from General Comments, treaty-body Views, Special Procedures reports and recommendations, with verbatim, paragraph-cited text. |
| [`un-citation-check`](plugins/unhrdb/skills/un-citation-check/SKILL.md) | Verify the UN citations in a draft, brief or AI answer: does the cited paragraph exist, and does it say what is claimed? Returns a verification table. |
| [`treaty-body-case-law`](plugins/unhrdb/skills/treaty-body-case-law/SKILL.md) | Find and analyse decisions on individual complaints: outcome from the operative paragraph, Committee vs parties, separate opinions, citation. |

For the **recommendations to States** (UHRI), use the four UHRI+ skills —
`uhri-plus`, `uhri-plus-country-brief`, `uhri-plus-legal-grounding`,
`uhri-plus-dashboard-link` — published with the dashboard:
[UHRI+ skills](https://lszoszk.github.io/UnitedNations_recommendations/skills/README.md). Both sets work over the same connector.

**Claude Code** — install the plugin (connector + skills) from this repository:

```
/plugin marketplace add lszoszk/mcp-unhrdb
/plugin install unhrdb@mcp-unhrdb
```

The skills then run on their own when a question calls for them, or by name:
`/unhrdb:un-citation-check`.

**claude.ai** — add the plugin under *Customize → Plugins → Add marketplace*
with `https://github.com/lszoszk/mcp-unhrdb`, then connect the UNHRDB
connector on the plugin's Connectors tab. Alternatively, add the connector
yourself (see above) and upload the skills one by one under
*Customize → Skills*, as `.zip` files built with `./scripts/package-skills.sh`.

If you already added the connector by hand, the plugin's copy is skipped
(same address) and the skills use yours.

### Quote guard (Claude Code)

The plugin also installs a **quote guard**, two hooks that stop Claude from
putting words in a source's mouth. In a turn where Claude used the UNHRDB
connector or one of the skills, every quotation of five or more words that sits
next to a citation (a UN symbol, ¶, §, para., a General Comment number, a
communication number, *X v. Y*, a page) must appear word for word in what a tool
actually returned in the session, or in your own messages. If it does not, the
reply goes back to Claude with the list, and Claude fetches the exact text,
paraphrases without quotation marks, or tags the line `[unverified]`. WebFetch and
WebSearch results are marked as summaries, because they are: a small model writes
them, and their "quotations" can be paraphrases.

Replayed over 118 earlier research sessions, the guard stopped 16 of 107 turns.
About half the flags were real: five quotations of General Comments and Views that
were altered without an ellipsis or attributed to the wrong speaker, and several
quoted from pages that were never fetched in full. It ignores quotation marks
without a nearby citation, blockquotes without quotation marks (proposed wording)
and Polish-language quotations.

It needs `python3` on the PATH and runs only in Claude Code (terminal, desktop
Code tab, IDEs). To switch it off, set `UNHRDB_QUOTE_GUARD=off`. Tests:
`python3 -m unittest plugins/unhrdb/hooks/test_quote_guard.py`. The design follows
the quotation hook in Daniel Epps's
[legal-research-skills](https://github.com/danepps/legal-research-skills) (MIT).

## Tools

**Paragraph corpus** (General Comments / jurisprudence / Special Procedures):

| Tool | Description |
|---|---|
| `search_paragraphs` | Full-text search with `scope` (gc / jur / sp / all), `committee` and `year` filters. Returns verbatim paragraphs with UN signature + ¶ number. |
| `lookup_by_citation` | Resolve a citation such as `CRC/C/GC/25 ¶12` or `A/HRC/61/42 para 10` to its verbatim paragraph. Omit the ¶ number to get document metadata. |

**UHRI recommendations corpus** (State-directed recommendations & observations):

| Tool | Description |
|---|---|
| `search_recommendations` | Faceted full-text search over 270k+ recommendations. Filters: `query`, `countries`, `bodies`, `themes`, `affected_persons`, `sdgs`, `annotation_type`, `year_start`/`year_end`, `page`, `limit`. Returns each item verbatim with UN symbol + body + country + year + `annotation_id`. |
| `lookup_recommendation` | Fetch the full verbatim record for one recommendation by its `annotation_id` (from a search result) — complete text plus every theme / affected-person / SDG / region label. |
| `list_uhri_facets` | List valid filter values (country names, body codes, regions, annotation types, year span). Call it first for exact spellings. |

**ICCPR Article 4(3) derogations corpus** (UNTC + UN Depositary Notifications):

| Tool | Description |
|---|---|
| `search_derogations` | Search and filter 976 canonical ICCPR Art. 4(3) notifications across 46 States (1976–2026-10-06). Filters: `state` (with common UN aliases), `article` (1–53), `query`, `year_start`/`year_end`, `touches_register` (`all` / `a` / `b_whole` / `b_element`), `include_text`, `limit`, `page`. Emits an explicit coverage warning when filtering by article/register over pre-2015 years (UNTC summaries only). |
| `lookup_derogation` | Fetch the complete verbatim text and full provenance of one notification by C.N. symbol (`C.N.171.2020`) or UNTC entry ID (`U0948`, or linked `U0319`), including both dates, PDF SHA-256, provisions named, and Register (a)/(b) tags with GC 29 pins. |
| `list_derogation_states` | List all 46 States Parties with recorded Article 4(3) notifications, counts, year spans, and Register (a)/(b) flag totals. |

Every result is a **verbatim** UN paragraph, recommendation or depositary
notification with its signature/symbol — no paraphrase, no synthesised text —
so answers stay citable to the original UN document.

## Two transports

| Transport | Entry | Use it for |
|---|---|---|
| **stdio** | `src/index.js` (`npm start`) | Claude Code, Claude Desktop — the client spawns it locally |
| **HTTP** (Streamable HTTP) | `src/http.js` (`npm run start:http`) | Remote clients — Claude Cowork, claude.ai, the connector registry — reach it at a URL |

Local clients can't add a URL and remote clients can't spawn a local process,
so which transport you need depends on the client. See
[Remote / HTTP hosting](#remote--http-hosting) for the URL setup.

## Requirements

- Node.js ≥ 18
- Network access to the UNHRDB API

## Install

```bash
git clone <repo-url> mcp-unhrdb
cd mcp-unhrdb
npm install
```

## Run (standalone test)

```bash
node src/index.js
# listens on stdin/stdout; diagnostics on stderr
```

Or run the end-to-end smoke test (spawns the server, lists tools, calls both):

```bash
node test-smoke.js
```

## Configuration (env)

| Variable | Default | Notes |
|---|---|---|
| `UNHRDB_API_BASE` | `https://150.254.115.204/unhrdb-api/api` | Base URL of the **paragraph** API. Point at `…/unhrdb-mcp/api` to use the token-gated, independently rate-limited route (see [deploy/RUNBOOK.md](deploy/RUNBOOK.md)). |
| `UNHRDB_API_KEY` | _(empty)_ | Optional token sent as the `X-API-Key` header. Required by the hardened `/unhrdb-mcp/` route; ignored by the public `/unhrdb-api/` route. |
| `UHRI_API_BASE` | `https://150.254.115.204/uhri-api/api` | Base URL of the **UHRI recommendations** API. Public route needs no key; co-located self-hosting uses `http://127.0.0.1:8001/api`. |
| `UHRI_API_KEY` | _(empty)_ | Optional token for the UHRI API (`X-API-Key`). The public route ignores it. |
| `UNHRDB_INSECURE_TLS` | `0` | `1` accepts an untrusted certificate on the API host (applies to both APIs). The public APIs have carried a Let's Encrypt certificate since September 2026, so the default is now strict; set `1` only for a self-hosted API behind a self-signed cert. The relaxed TLS is scoped to this server's own HTTPS agent — it does not weaken TLS globally. |
| `ICCPR_DEROGATIONS_DATA` | `data/iccpr_derogations.json.gz` | Path to the prebuilt gzipped ICCPR derogations snapshot. Rebuild from `iccpr_lean/data/derogations.json` with `python3 scripts/build_derogations_data.py --source <path>`. |

## Wire into Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "unhrdb": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/mcp-unhrdb/src/index.js"]
    }
  }
}
```

Replace `/ABSOLUTE/PATH/TO/` with the directory where you cloned this repo
(e.g. the output of `pwd` from inside it).

### Claude Code

```bash
claude mcp add-json -s user unhrdb \
  '{"command":"node","args":["/ABSOLUTE/PATH/TO/mcp-unhrdb/src/index.js"]}'
```

Use `-s user` for all your projects, or `-s local` for the current one. To
point at a self-hosted token-gated route, add an `env` block:
`{"UNHRDB_API_BASE":"https://<host>/unhrdb-mcp/api","UNHRDB_API_KEY":"<token>"}`.

Restart Claude Desktop; the five tools appear under the 🔌 menu.

## Remote / HTTP hosting

Remote clients (Claude Cowork, claude.ai, the connector registry) connect to a
**URL**, not a local process — so the server has to be hosted. The HTTP entry
(`src/http.js`) serves the same five tools over MCP's Streamable HTTP transport.

Run it with Docker (host networking, so it reaches a co-located UNHRDB API on
`127.0.0.1:8002` and listens on `127.0.0.1:8004`):

```bash
MCP_AUTH_TOKEN=<your-token> docker compose up -d --build
curl -s http://127.0.0.1:8004/health        # {"status":"ok",…}
```

Front it with TLS + a public path. The repo ships an nginx block at
[`deploy/unhrdb-mcp-rpc.location.conf`](deploy/unhrdb-mcp-rpc.location.conf)
that exposes it at `https://<host>/unhrdb-mcp-rpc/mcp`. Clients authenticate
with `Authorization: Bearer <MCP_AUTH_TOKEN>`.

Add that URL as a custom remote connector where your client supports one. The
endpoint is stateless (POST `/mcp`). A browser `GET` (Accept: text/html) gets a
short notice page pointing at the guide — so a person who pastes the address
into a browser to "check it" is not met with a JSON error; MCP clients still
receive the 405 the Streamable HTTP spec requires for `GET`/`DELETE`.

## Notes & limits

- `search_paragraphs` and `search_recommendations` return up to `limit` (≤20)
  from the requested `page`; paginate with `page` for more.
- `lookup_by_citation` matches on the **printed** paragraph number (¶N),
  falling back to internal index, so lettered sub-items resolve correctly.
- `search_recommendations` accepts clean body codes (`CAT`, `CCPR`, `UPR`) and
  country names as spelled by `list_uhri_facets`; multiple values in a filter
  are OR-combined. `themes` / `affected_persons` / `sdgs` take exact long labels.
- Eight read-only tools over three separate corpora. `lookup_recommendation`
  currently resolves an `annotation_id`; lookup by UN **symbol** needs a
  `symbol` filter on the records API (pending a backend pass). Candidate next
  tools: `get_document` (full paragraph text), `find_related` (embedding
  neighbours).

## License

Code: [Apache License 2.0](LICENSE) (see also [`NOTICE`](NOTICE)). Versions
published before 9 December 2026 were licensed under PolyForm Noncommercial
1.0.0. The UNHRDB and UHRI corpora have separate terms.

## Citation

> Szoszkiewicz, Ł. (2026). *mcp-unhrdb: MCP server for UNHRDB and UHRI+*
> (Version 0.4.0) [Computer software]. Zenodo. https://doi.org/10.5281/zenodo.21319705

Machine-readable citation metadata is available in [`CITATION.cff`](CITATION.cff).
