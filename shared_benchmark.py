"""Run shared benchmark cases (format version 2) and check our plans with the shared evaluator.

The shared benchmark gives a directed road graph with a length and a travel time per period
for each road, parking stations with current and target stock, empty vans and timed road
closures. The cases and the evaluator live in benchmarks/shared.
"""

import argparse
import csv
import importlib.util
import json
import math
import time
from pathlib import Path
from statistics import mean

from scenario import City, District, Incident, Period, Scenario, Truck, road_key
from simulator import STRATEGIES, Simulation, compare_strategies


ROOT = Path(__file__).resolve().parent
SHARED = ROOT / "benchmarks" / "shared"
OURS = ROOT / "benchmarks" / "stress"
PERIODS = {"morning": ("Morning", 7 * 60), "daytime": ("Daytime", 10 * 60),
           "evening": ("Evening", 17 * 60), "night": ("Night", 22 * 60)}
KINDS = {"residential": "housing", "transit": "transit", "business": "business", "leisure": "park"}
TICKS = 4  # simulate in quarter minutes so rounding each road up stays close to the shared clock


def shared_evaluator():
    """Import the shared benchmark's own evaluator so its rules decide the official result."""
    spec = importlib.util.spec_from_file_location("shared_evaluator", SHARED / "benchmark.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def layout(case: dict) -> dict[str, tuple[float, float]]:
    """Use the case coordinates; place nodes without them on a circle for drawing."""
    nodes = case["nodes"]
    if all("x_km" in node and "y_km" in node for node in nodes):
        return {node["id"]: (node["x_km"], node["y_km"]) for node in nodes}
    radius = max(1.0, len(nodes) / 3)
    return {
        node["id"]: (radius * math.cos(2 * math.pi * index / len(nodes)), radius * math.sin(2 * math.pi * index / len(nodes)))
        for index, node in enumerate(nodes)
    }


def load_case(case: dict, name: str | None = None) -> Scenario:
    """Turn a shared benchmark case into a fixed-target scenario for our planners."""
    period = case["period"]
    label, start = PERIODS[period]
    positions = layout(case)
    stations = {station["node_id"]: station for station in case["stations"]}
    districts = []
    for node in case["nodes"]:
        station = stations.get(node["id"])
        x, y = positions[node["id"]]
        districts.append(District(
            id=node["id"],
            name=station["id"].upper() if station else node["id"].upper(),
            x=x, y=y,
            scooters=station["available"] if station else 0,
            reserve=0,
            kind=KINDS.get(station.get("kind", ""), "district") if station else "junction",
        ))
    lengths = {}
    minutes = {}
    for edge in case["edges"]:
        lengths[road_key(edge["from"], edge["to"])] = edge["distance_km"]
        minutes[(edge["from"], edge["to"])] = edge["travel_minutes"][period] * TICKS
    roads = sorted({road_key(edge["from"], edge["to"]) for edge in case["edges"]})
    # The A* heuristic divides straight-line distance by the fastest speed on the map, so it never overestimates.
    fastest = max(
        math.dist(positions[edge["from"]], positions[edge["to"]]) / edge["travel_minutes"][period]
        for edge in case["edges"]
    ) / TICKS or 1.0
    city = City(districts, [list(road) for road in roads], fastest * 60, (), lengths, minutes)
    deadline = int(math.floor(case["deadline_minutes"] * TICKS))
    incidents = tuple(sorted({
        Incident(int(math.ceil(event["at_minute"] * TICKS)), road_key(*edge_id_ends(case, edge_id)), True)
        for event in case["events"] for edge_id in event["edge_ids"]
    }, key=lambda incident: (incident.minute, incident.road)))
    targets = {node["id"]: stations[node["id"]]["target"] if node["id"] in stations else 0 for node in case["nodes"]}
    trucks = tuple(Truck(truck["id"], truck["start_node_id"], truck["capacity"]) for truck in case["trucks"])
    return Scenario(
        city, trucks, (), name=name or case["id"], start_minute=start, duration=deadline,
        planning_interval=deadline, truck_speed=fastest * 60, service_minutes=1,
        seed=case.get("seed", 26), periods=(Period(label, 0, deadline),), incidents=incidents, targets=targets,
        minute_ticks=TICKS,
    )


def edge_id_ends(case: dict, edge_id: str) -> tuple[str, str]:
    edge = next(edge for edge in case["edges"] if edge["id"] == edge_id)
    return edge["from"], edge["to"]


def solution(case: dict, simulation: Simulation) -> dict:
    """Write the stops each van actually made, with the roads it actually drove, in the shared format."""
    station_at = {station["node_id"]: station["id"] for station in case["stations"]}
    edge_at = {(edge["from"], edge["to"]): edge["id"] for edge in case["edges"]}
    routes = []
    for truck_id, van in simulation.vans.items():
        drives = van.drives
        index = 0
        stops = []
        for visit in van.visits:
            if not visit.actual:
                continue
            edges = []
            while index < len(drives) and drives[index].end <= visit.start:
                edges.append(edge_at[(drives[index].origin, drives[index].destination)])
                index += 1
            amount = "pickup" if visit.action == "pickup" else "drop"
            stops.append({"station_id": station_at[visit.district], amount: visit.actual, "edge_ids": edges})
        routes.append({"truck_id": truck_id, "stops": stops})
    return {"routes": routes}


def evaluate(case: dict, simulation: Simulation, evaluator=None) -> dict:
    """Replay our solution with the shared evaluator and keep its headline metrics."""
    evaluator = evaluator or shared_evaluator()
    try:
        result = evaluator.evaluate(case, solution(case, simulation))
    except ValueError as error:
        return {"valid": False, "error": str(error)}
    return {
        "valid": True,
        "complete": result["complete"],
        "unmet_target": result["unmet_target"],
        "makespan_minutes": round(result["makespan_minutes"], 2),
        "distance_km": round(result["distance_km"], 2),
        "vehicle_minutes": round(result["vehicle_minutes"], 2),
    }


def run_case(path: Path, evaluator) -> dict:
    case = json.loads(path.read_text(encoding="utf-8"))
    scenario = load_case(case)
    started = time.perf_counter()
    runs = compare_strategies(scenario, scenario.seed)
    elapsed = time.perf_counter() - started
    row = {"case_id": case["id"], "difficulty": case["difficulty"], "period": case["period"],
           "runtime_s": round(elapsed, 2)}
    for strategy in STRATEGIES:
        for key, value in evaluate(case, runs[strategy], evaluator).items():
            row[f"{strategy}_{key}"] = value
    for key, value in shared_greedy(case, evaluator).items():
        row[f"shared_greedy_{key}"] = value
    return row


def shared_greedy(case: dict, evaluator) -> dict:
    """The shared benchmark's own greedy baseline, scored by the same evaluator."""
    try:
        result = evaluator.evaluate(case, evaluator.greedy(case))
    except ValueError as error:
        return {"valid": False, "complete": False, "error": str(error)}
    return {"valid": True, "complete": result["complete"], "unmet_target": result["unmet_target"],
            "makespan_minutes": round(result["makespan_minutes"], 2), "distance_km": round(result["distance_km"], 2)}


def summarize(rows: list[dict]) -> dict:
    """Per-difficulty completion, makespan and distance for our planners and the shared greedy."""
    groups = {}
    for difficulty in sorted({row["difficulty"] for row in rows}):
        group = [row for row in rows if row["difficulty"] == difficulty]
        entry = {"cases": len(group)}
        for strategy in (*STRATEGIES, "shared_greedy"):
            done = [row for row in group if row.get(f"{strategy}_complete")]
            entry[strategy] = {
                "complete": len(done),
                "mean_makespan_minutes": round(mean(row[f"{strategy}_makespan_minutes"] for row in done), 2) if done else None,
                "mean_distance_km": round(mean(row[f"{strategy}_distance_km"] for row in done), 2) if done else None,
            }
        entry["mean_runtime_s"] = round(mean(row["runtime_s"] for row in group), 2)
        groups[difficulty] = entry
    return groups


def main() -> None:
    parser = argparse.ArgumentParser(description="Run shared benchmark cases and check them with the shared evaluator.")
    parser.add_argument("cases", type=Path, nargs="?", default=SHARED / "cases", help="A case file or a folder of cases")
    parser.add_argument("--output", type=Path, help="Write one row per case to this CSV")
    parser.add_argument("--summary", type=Path, help="Write per-difficulty results to this JSON")
    parser.add_argument("--limit", type=int, help="Run only the first N cases")
    arguments = parser.parse_args()
    paths = [arguments.cases] if arguments.cases.is_file() else sorted(arguments.cases.glob("*.json"))
    if arguments.limit:
        paths = paths[:arguments.limit]
    evaluator = shared_evaluator()
    rows = []
    for number, path in enumerate(paths, 1):
        row = run_case(path, evaluator)
        rows.append(row)
        status = "complete" if row.get("annealing_complete") else row.get("annealing_error", "incomplete")
        print(f"[{number}/{len(paths)}] {row['case_id']}: annealing {status}, "
              f"{row.get('annealing_makespan_minutes')} min, {row.get('annealing_distance_km')} km, {row['runtime_s']} s")
    summary = summarize(rows)
    print(json.dumps(summary, indent=2))
    if arguments.output:
        with arguments.output.open("w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=sorted({key for row in rows for key in row}))
            writer.writeheader()
            writer.writerows(rows)
    if arguments.summary:
        arguments.summary.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
