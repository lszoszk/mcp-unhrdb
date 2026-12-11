#!/usr/bin/env python3
"""Build data/iccpr_derogations.json.gz for mcp-unhrdb from iccpr_lean/data/derogations.json.

Merges the 974 UNTC entries (1976–2026) and 638 UN Depositary Notification PDFs (2015–2026)
into 976 canonical notification events, attaches Lean-verified Article 4(2) Register (a)
and General Comment No. 29 Register (b) tags (asserting exact parity with ICCPR/Article4.lean
and M2/RegisterB.lean), and writes a deterministic gzipped JSON artifact with SHA-256 provenance.

Usage:
    python3 scripts/build_derogations_data.py \
        --source /path/to/iccpr_lean/data/derogations.json
"""
from __future__ import annotations

import argparse
import datetime as dt
import gzip
import hashlib
import json
import os
import pathlib
import re
import unicodedata

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO_ROOT / "data" / "iccpr_derogations.json.gz"
SNAPSHOT_DATE = "2026-10-06"

# Exact Register (a) list from ICCPR/Article4.lean
NON_DEROGABLE_WHOLE = {6, 7, 11, 15, 16, 18}
NON_DEROGABLE_PARAS = {(8, 1), (8, 2)}

# Exact Register (b) entries from M2/RegisterB.lean (18 entries, inferred=True, para8=True)
# Each entry: (art, para_or_None, whole_bool, pin_label, named_bool, description)
REGISTER_B = [
    (10, None, True,  "GC29-13a",         True,  "humane treatment of persons deprived of their liberty"),
    (9,  None, False, "GC29-13b",         False, "taking of hostages, abductions, unacknowledged detention"),
    (27, None, False, "GC29-13c",         False, "protection of minorities: elements respected in all circumstances"),
    (12, None, False, "GC29-13d",         True,  "deportation or forcible transfer of population"),
    (20, None, False, "GC29-13e",         True,  "propaganda for war; advocacy of national, racial or religious hatred"),
    (2,  3,    False, "GC29-14",          True,  "an effective remedy"),
    (14, None, False, "GC29-15",          True,  "a trial that may lead to the death penalty: all of articles 14 and 15"),
    (9,  1,    False, "GC29-11",          False, "arbitrary deprivations of liberty"),
    (14, 1,    False, "GC29-16, GC29-11", False, "only a court of law may try and convict; fundamental requirements of fair trial"),
    (14, 2,    True,  "GC29-16, GC29-11", False, "presumption of innocence"),
    (9,  4,    True,  "GC29-16",          False, "court decision without delay on the lawfulness of detention"),
    (26, None, False, "GC29-8",           True,  "non-discrimination: elements or dimensions"),
    (2,  None, False, "GC29-8",           True,  "non-discrimination: elements or dimensions"),
    (3,  None, False, "GC29-8",           True,  "non-discrimination: elements or dimensions"),
    (14, 1,    False, "GC29-8",           True,  "non-discrimination: elements or dimensions"),
    (23, 4,    False, "GC29-8",           True,  "non-discrimination: elements or dimensions"),
    (24, 1,    False, "GC29-8",           True,  "non-discrimination: elements or dimensions"),
    (25, None, False, "GC29-8",           True,  "non-discrimination: elements or dimensions"),
]

PIN_TO_GC29_CITATION = {
    "GC29-8":   "CCPR/C/21/Rev.1/Add.11 ¶8",
    "GC29-11":  "CCPR/C/21/Rev.1/Add.11 ¶11",
    "GC29-13a": "CCPR/C/21/Rev.1/Add.11 ¶13(a)",
    "GC29-13b": "CCPR/C/21/Rev.1/Add.11 ¶13(b)",
    "GC29-13c": "CCPR/C/21/Rev.1/Add.11 ¶13(c)",
    "GC29-13d": "CCPR/C/21/Rev.1/Add.11 ¶13(d)",
    "GC29-13e": "CCPR/C/21/Rev.1/Add.11 ¶13(e)",
    "GC29-14":  "CCPR/C/21/Rev.1/Add.11 ¶14",
    "GC29-15":  "CCPR/C/21/Rev.1/Add.11 ¶15",
    "GC29-16":  "CCPR/C/21/Rev.1/Add.11 ¶16",
}


def norm_key(s: str) -> str:
    s = unicodedata.normalize("NFKD", (s or "").strip()).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z]", "", s.lower())


def fmt_prov(art: int, para: int | None) -> str:
    return f"{art}({para})" if para else str(art)


def touch_a(art: int, para: int | None) -> str:
    p = para or None
    if art in NON_DEROGABLE_WHOLE or (art, p) in NON_DEROGABLE_PARAS:
        return "listed"
    if art == 8 and p is None:
        return "partly"
    return "unlisted"


def covers_whole(entry: tuple, art: int, para: int | None) -> bool:
    e_art, e_para, whole, *_ = entry
    p = para or None
    return whole and e_art == art and (e_para is None or (p is not None and e_para == p))


def touches_element(entry: tuple, art: int, para: int | None) -> bool:
    e_art, e_para, *_ = entry
    p = para or None
    return e_art == art and (e_para is None or p is None or e_para == p)


def touch_b(art: int, para: int | None) -> str:
    ta = touch_a(art, para)
    if ta == "listed":
        return "listed_a"
    if any(covers_whole(e, art, para) for e in REGISTER_B):
        return "whole_b"
    if any(touches_element(e, art, para) for e in REGISTER_B):
        return "element_b"
    if ta == "partly":
        return "partly_a"
    return "unlisted"


def classify_provisions(provs: list[list[int]]) -> tuple[dict, dict]:
    a_listed, a_partly = [], []
    b_whole, b_element = [], []
    pins_whole, pins_element = [], []

    for art, para in provs:
        p = para or None
        label = fmt_prov(art, p)
        ta = touch_a(art, p)
        if ta == "listed" and label not in a_listed:
            a_listed.append(label)
        elif ta == "partly" and label not in a_partly:
            a_partly.append(label)

        tb = touch_b(art, p)
        if tb == "whole_b":
            if label not in b_whole:
                b_whole.append(label)
            for e in REGISTER_B:
                if covers_whole(e, art, p):
                    for pin in (x.strip() for x in e[3].split(",")):
                        if pin not in pins_whole:
                            pins_whole.append(pin)
        elif tb == "element_b":
            if label not in b_element:
                b_element.append(label)
            for e in REGISTER_B:
                if touches_element(e, art, p):
                    for pin in (x.strip() for x in e[3].split(",")):
                        if pin not in pins_element:
                            pins_element.append(pin)

    a_status = "listed" if a_listed else ("partly" if a_partly else "unlisted")
    if a_listed:
        b_status = "listed_a"
    elif b_whole:
        b_status = "whole_b"
    elif b_element:
        b_status = "element_b"
    elif a_partly:
        b_status = "partly_a"
    else:
        b_status = "unlisted"

    reg_a = {"status": a_status, "matched": a_listed + a_partly}
    reg_b = {
        "status": b_status,
        "whole_b": b_whole,
        "element_b": b_element,
        "pins": [PIN_TO_GC29_CITATION[p] for p in dict.fromkeys(pins_whole + pins_element)],
    }
    return reg_a, reg_b


def days_between(d1: str | None, d2: str | None) -> int | None:
    if not d1 or not d2:
        return None
    a = dt.date.fromisoformat(d1)
    b = dt.date.fromisoformat(d2)
    return abs((a - b).days)


def assert_lean_parity(untc: list[dict], cns: list[dict]) -> None:
    """Assert exact counts proven by Lean 4 in ICCPR/Register/Summary.lean and M2/RegisterB.lean."""
    raw_all = untc + cns
    assert len(untc) == 974, f"Expected 974 UNTC entries, got {len(untc)}"
    assert len(cns) == 638, f"Expected 638 C.N. notices, got {len(cns)}"
    states = {e["state"] for e in untc}
    assert len(states) == 46, f"Expected 46 States, got {len(states)}"

    names_a = sum(
        1 for n in raw_all
        if any(touch_a(a, p or None) in ("listed", "partly") for a, p in n["provisions"])
    )
    names_whole_b = sum(
        1 for n in raw_all
        if any(touch_b(a, p or None) == "whole_b" for a, p in n["provisions"])
    )
    names_elem_b = sum(
        1 for n in raw_all
        if any(touch_b(a, p or None) == "element_b" for a, p in n["provisions"])
    )
    nonempty = sum(1 for n in raw_all if n["provisions"])

    assert names_a == 15, f"Lean parity mismatch: namesListed={names_a} (expected 15)"
    assert names_whole_b == 5, f"Lean parity mismatch: namesWholeB={names_whole_b} (expected 5)"
    assert names_elem_b == 776, f"Lean parity mismatch: namesElementB={names_elem_b} (expected 776)"
    assert nonempty == 800, f"Lean parity mismatch: nonempty provs={nonempty} (expected 800)"


def build(source_path: pathlib.Path, out_path: pathlib.Path) -> None:
    raw_bytes = source_path.read_bytes()
    source_sha256 = hashlib.sha256(raw_bytes).hexdigest()
    doc = json.loads(raw_bytes.decode("utf-8"))
    untc = doc["untc_entries"]
    cns = doc["cn_notices"]

    assert_lean_parity(untc, cns)

    # Canonical state lookup from UNTC (plus aliases for unlinked headers like BURKINA FASO)
    state_by_norm: dict[str, str] = {}
    for e in untc:
        state_by_norm[norm_key(e["state"])] = e["state"]
    state_by_norm["turkey"] = state_by_norm.get("turkiye", "Türkiye")

    def canonical_state(raw: str | None) -> str:
        k = norm_key(raw or "")
        return state_by_norm.get(k, (raw or "").strip())

    u_map = {e["id"]: e for e in untc}
    conflicts_by_untc = {c["also_cited_by"]: c for c in doc.get("citation_conflicts", [])}

    # Count how many C.N.s link to each UNTC entry (to flag U0523 which cites 2 C.N.s)
    cn_by_untc: dict[str, list[str]] = {}
    for c in cns:
        if c["untc_entry"]:
            cn_by_untc.setdefault(c["untc_entry"], []).append(c["cn"])

    linked_untc_ids = set(cn_by_untc.keys())
    events: list[dict] = []

    # 1. All 638 C.N. notices (merged with linked UNTC entry where present)
    for c in cns:
        uid = c["untc_entry"]
        u = u_map.get(uid) if uid else None
        state = canonical_state(c.get("untc_state") or c.get("state_header"))

        # Merge provisions: C.N. is primary; include any extra provision from linked UNTC (e.g. C.N.600.2016 / U0263)
        merged_provs = [list(x) for x in c["provisions"]]
        prov_set = {(a, p) for a, p in merged_provs}
        provs_source = "cn"
        if u:
            extra = [list(x) for x in u["provisions"] if (x[0], x[1]) not in prov_set]
            if extra:
                merged_provs.extend(extra)
                provs_source = "untc" if not c["provisions"] else "cn+untc"
        if not merged_provs:
            provs_source = "none"

        reg_a, reg_b = classify_provisions(merged_provs)
        cn_date = c.get("date") or None
        u_date = u.get("date") if u else None
        sort_date = cn_date or u_date or ""
        diff_days = days_between(cn_date, u_date) if (cn_date and u_date and cn_date != u_date) else None

        notes: list[str] = []
        if not cn_date:
            if c["cn"] == "C.N.179.2002":
                notes.append("C.N. has no date line; indexed under linked UNTC date (2002-01-21).")
            elif c["cn"] == "C.N.335.2026":
                notes.append("C.N. prints a cut year ('17 August 202.'); indexed under linked UNTC date (2026-08-17).")
            else:
                notes.append("C.N. date not stated; indexed under linked UNTC date.")
        if u and u.get("date_from_text"):
            notes.append("UNTC entry lacks a receipt-date header; UNTC date taken from text.")
        if diff_days:
            notes.append(f"C.N. date ({cn_date}) differs from linked UNTC date ({u_date}) by {diff_days} days.")
        if not uid:
            notes.append("C.N. not cited by any entry on the UNTC page snapshot.")
        elif len(cn_by_untc.get(uid, [])) > 1:
            others = [x for x in cn_by_untc[uid] if x != c["cn"]]
            notes.append(f"Linked UNTC entry {uid} also cites {', '.join(others)}.")

        events.append({
            "id": c["cn"],
            "source_kind": "cn_and_untc" if u else "cn_only",
            "cn_symbol": c["cn"],
            "cn_file": c["file"],
            "cn_sha256": c["sha256"],
            "untc_id": uid,
            "state": state,
            "date": cn_date,
            "untc_date": u_date,
            "sort_date": sort_date,
            "year": int(sort_date[:4]) if len(sort_date) >= 4 else None,
            "date_diff_days": diff_days,
            "action": c.get("action"),
            "provisions": [fmt_prov(a, p or None) for a, p in merged_provs],
            "articles": sorted({a for a, _ in merged_provs}),
            "provisions_source": provs_source,
            "register_a": reg_a,
            "register_b": reg_b,
            "notes": notes,
            "text": (c.get("text") or "").strip(),
            "untc_text": (u.get("text") or "").strip() if u else None,
        })

    # 2. All 338 UNTC entries without a linked C.N. PDF
    for u in untc:
        if u["id"] in linked_untc_ids:
            continue
        state = canonical_state(u["state"])
        provs = [list(x) for x in u["provisions"]]
        reg_a, reg_b = classify_provisions(provs)
        u_date = u.get("date") or None
        notes = []
        if u.get("date_from_text"):
            notes.append("UNTC entry lacks a receipt-date header; date taken from text.")
        if u["id"] in conflicts_by_untc:
            cc = conflicts_by_untc[u["id"]]
            notes.append(
                f"UNTC citation conflict: cites {cc['cn']} (dated {cc['cn_date']}), "
                f"which belongs to {cc['linked_entry']}."
            )
        if "C.N.426.2025" in (u.get("cites_cn") or []):
            notes.append(
                "UNTC cites C.N.426.2025, which in the depositary archive is a non-ICCPR "
                "inland-waterways agreement (excluded as non-ICCPR)."
            )

        events.append({
            "id": u["id"],
            "source_kind": "untc_only",
            "cn_symbol": None,
            "cn_file": None,
            "cn_sha256": None,
            "untc_id": u["id"],
            "state": state,
            "date": u_date,
            "untc_date": u_date,
            "sort_date": u_date or "",
            "year": int(u_date[:4]) if u_date and len(u_date) >= 4 else None,
            "date_diff_days": None,
            "action": None,
            "provisions": [fmt_prov(a, p or None) for a, p in provs],
            "articles": sorted({a for a, _ in provs}),
            "provisions_source": "untc" if provs else "none",
            "register_a": reg_a,
            "register_b": reg_b,
            "notes": notes,
            "text": (u.get("text") or "").strip(),
            "untc_text": None,
        })

    # Sort descending by sort_date, then id descending for stability
    events.sort(key=lambda e: (e["sort_date"], e["id"]), reverse=True)

    # State summary table
    by_state: dict[str, list[dict]] = {}
    for ev in events:
        by_state.setdefault(ev["state"], []).append(ev)

    states_summary = []
    for st in sorted(by_state):
        evs = by_state[st]
        yrs = [e["year"] for e in evs if e["year"] is not None]
        states_summary.append({
            "state": st,
            "events": len(evs),
            "cn_events": sum(1 for e in evs if e["cn_symbol"]),
            "untc_only_events": sum(1 for e in evs if not e["cn_symbol"]),
            "min_year": min(yrs) if yrs else None,
            "max_year": max(yrs) if yrs else None,
            "register_a_flags": sum(1 for e in evs if e["register_a"]["status"] in ("listed", "partly")),
            "register_b_whole_flags": sum(1 for e in evs if e["register_b"]["status"] == "whole_b"),
        })

    payload = {
        "schema_version": "1.0.0",
        "corpus": "ICCPR Article 4(3) Derogation Notifications (UNTC + UN Depositary Notifications)",
        "snapshot_date": SNAPSHOT_DATE,
        "source_file": "iccpr_lean/data/derogations.json",
        "source_sha256": source_sha256,
        "provenance_note": (
            "Merged from 974 UNTC entries (1976–2026-10-06) and 638 UN Depositary Notification PDFs "
            "(2015–2026-10-06; plus C.N.179.2002) verified in Lean 4 (M1 + M2). Provisions are extracted "
            "as 'provisions named in a Covenant context' (precision 1.000, recall 0.982 on reading 5 "
            "held out for rules v2; rules v3 unchanged). Naming an article is NOT proof of derogation: "
            "notices also name articles to withdraw or exclude them. Register (a) = text of ICCPR art. 4(2); "
            "Register (b) = Human Rights Committee General Comment No. 29 (CCPR/C/21/Rev.1/Add.11)."
        ),
        "counts": {
            "canonical_events": len(events),
            "cn_events": sum(1 for e in events if e["cn_symbol"]),
            "untc_only_events": sum(1 for e in events if not e["cn_symbol"]),
            "raw_untc_entries": len(untc),
            "raw_cn_notices": len(cns),
            "states": len(states_summary),
            "min_year": min(e["year"] for e in events if e["year"]),
            "max_year": max(e["year"] for e in events if e["year"]),
            "pre_2015_events": sum(1 for e in events if (e["year"] or 9999) < 2015),
            "pre_2015_without_provisions": sum(
                1 for e in events if (e["year"] or 9999) < 2015 and not e["provisions"]
            ),
            "register_a_events": sum(1 for e in events if e["register_a"]["status"] in ("listed", "partly")),
            "register_b_whole_events": sum(1 for e in events if e["register_b"]["status"] == "whole_b"),
            "register_b_element_events": sum(1 for e in events if e["register_b"]["status"] == "element_b"),
        },
        "states": states_summary,
        "events": events,
    }

    out_path.parent.mkdir(parents=True, exist_ok=True)
    raw_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with out_path.open("wb") as fh:
        with gzip.GzipFile(filename="", mode="wb", fileobj=fh, compresslevel=9, mtime=0) as gz:
            gz.write(raw_json)

    out_sha = hashlib.sha256(out_path.read_bytes()).hexdigest()
    print(f"Wrote {out_path} ({out_path.stat().st_size:,} bytes, raw {len(raw_json):,} bytes)")
    print(f"  source_sha256: {source_sha256}")
    print(f"  output_sha256: {out_sha}")
    print(f"  counts: {json.dumps(payload['counts'])}")


def main() -> int:
    ap = argparse.ArgumentParser(description="Build data/iccpr_derogations.json.gz for mcp-unhrdb.")
    ap.add_argument(
        "--source",
        type=pathlib.Path,
        default=pathlib.Path(
            os.environ.get(
                "ICCPR_DEROGATIONS_JSON",
                str(REPO_ROOT.parent / "inne" / "vclt_iccpr_2026-12" / "iccpr_lean" / "data" / "derogations.json"),
            )
        ),
    )
    ap.add_argument("--out", type=pathlib.Path, default=DEFAULT_OUT)
    args = ap.parse_args()
    build(args.source, args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
