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
    ("workday", "Workday", "A full working day: 944 rental requests, four periods and next-morning preparation."),
    ("easy", "Easy", "One van trip: ten scooters to move on open roads."),
    ("medium", "Medium", "Forty scooters to move with traffic on two roads."),
    ("hard", "Hard", "Sixty scooters to move, traffic and the 07:06 road closure."),
)


@dataclass(frozen=True)
class Entry:
    id: str
    group: str        # "shared" or "ours"
    section: str      # heading inside the group
    label: str
    summary: str
    path: Path
    shared_format: bool

    def describe(self) -> dict:
        return {"id": self.id, "group": self.group, "section": self.section, "label": self.label, "summary": self.summary}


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
            label = f"{PERIOD_NAMES[case['period']]} · seed {case['seed']}"
        order = (list(DIFFICULTIES).index(difficulty), list(PERIOD_NAMES).index(case["period"]), case["id"])
        shared.append((order, Entry(case["id"], "shared", DIFFICULTIES[difficulty], label, case_summary(case), path, True)))
    found += [entry for _, entry in sorted(shared)]
    for path in sorted(OURS.glob("*.json")):
        case = json.loads(path.read_text(encoding="utf-8"))
        found.append(Entry(case["id"], "ours", "Stress tests", case["title"], case["summary"], path, True))
    for name, label, summary in CLASSIC:
        found.append(Entry(f"classic-{name}", "ours", "Classic city", label, summary, DATA / f"{name}.json", False))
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
