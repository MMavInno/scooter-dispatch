"""The scenarios offered in the start menu: the shared benchmark on one side, ours on the other."""

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from scenario import DATA, Scenario, load_scenario
from shared_benchmark import OURS, SHARED, load_case


RESULTS = Path(__file__).resolve().parent / "benchmarks" / "results"
DIFFICULTIES = {"easy": "Easy", "medium": "Medium", "hard": "Hard", "edge": "Control"}
PERIOD_NAMES = {"morning": "Morning", "daytime": "Daytime", "evening": "Evening", "night": "Night"}
CLASSIC = (
    ("workday", "Workday", "A full working day: 944 rental requests, four periods and next-morning preparation.",
     "24 h · 944 rentals"),
    ("easy", "Easy", "One van trip: ten scooters to move on open roads.", "10 to move"),
    ("medium", "Medium", "Forty scooters to move with traffic on two roads.", "40 to move · traffic"),
    ("hard", "Hard", "Sixty scooters to move, traffic and the 07:06 road closure.", "60 to move · 1 closure"),
)


@dataclass(frozen=True)
class Entry:
    id: str
    group: str        # "shared" or "ours"
    section: str      # heading inside the group
    label: str
    summary: str
    meta: str         # one short line for the menu row
    path: Path
    shared_format: bool

    def describe(self) -> dict:
        return {"id": self.id, "group": self.group, "section": self.section, "label": self.label,
                "summary": self.summary, "meta": self.meta}


def case_meta(case: dict) -> str:
    moved = sum(max(0, station["target"] - station["available"]) for station in case["stations"])
    closures = len(case["events"])
    return f"{len(case['nodes'])} nodes · {len(case['trucks'])} vans · {moved} to move · {closures} closed"


def case_summary(case: dict) -> str:
    scooters = sum(station["available"] for station in case["stations"])
    moved = sum(max(0, station["target"] - station["available"]) for station in case["stations"])
    closures = len(case["events"])
    return (f"{len(case['nodes'])} nodes · {len(case['trucks'])} vans · {scooters} scooters · {moved} to move · "
            f"{closures} {'closure' if closures == 1 else 'closures'} · deadline {case['deadline_minutes']:g} min")


@lru_cache(maxsize=1)
def entries() -> tuple[Entry, ...]:
    found = []
    shared = []
    for path in sorted(SHARED.glob("cases/*.json")):
        case = json.loads(path.read_text(encoding="utf-8"))
        difficulty = case["difficulty"]
        if difficulty == "edge":
            label = case["id"].removeprefix("edge_").replace("_", " ").capitalize()
        else:
            label = PERIOD_NAMES[case["period"]]
        order = (list(DIFFICULTIES).index(difficulty), list(PERIOD_NAMES).index(case["period"]), case["id"])
        shared.append((order, Entry(case["id"], "shared", DIFFICULTIES[difficulty], label, case_summary(case),
                                    case_meta(case), path, True)))
    found += [entry for _, entry in sorted(shared)]
    for path in sorted(OURS.glob("*.json")):
        case = json.loads(path.read_text(encoding="utf-8"))
        found.append(Entry(case["id"], "ours", "Stress", case["title"], case["summary"], case_meta(case), path, True))
    for name, label, summary, meta in CLASSIC:
        found.append(Entry(f"classic-{name}", "ours", "Classic", label, summary, meta, DATA / f"{name}.json", False))
    return tuple(found)


def by_id() -> dict[str, Entry]:
    return {entry.id: entry for entry in entries()}


def load(entry: Entry) -> tuple[Scenario, dict | None]:
    """Return the scenario and, for shared-format cases, the raw case for the evaluator."""
    if entry.shared_format:
        case = json.loads(entry.path.read_text(encoding="utf-8"))
        return load_case(case, name=f"{entry.section} · {entry.label}"), case
    return load_scenario(entry.path), None


def suite_results() -> dict:
    """Saved results of the full shared run and of our stress suite, for the start menu."""
    results = {}
    for key, name in (("shared", "shared_summary.json"), ("ours", "stress_summary.json")):
        path = RESULTS / name
        if path.exists():
            results[key] = json.loads(path.read_text(encoding="utf-8"))
    return results
