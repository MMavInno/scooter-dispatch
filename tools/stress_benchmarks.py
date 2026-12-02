"""Generate our harder benchmark cases in the shared format (version 2).

Every case keeps the brief's limits (150-200 scooters, 2-5 empty vans of capacity 10) and the
shared format, so the shared evaluator scores them the same way. Each case stresses something
the shared set does not: tight deadlines, many trips, a bridge closing, closures in the middle of
the run, one-way rush hour traffic, or few vans for a long night.
"""

import json
import math
import random
from collections import deque
from pathlib import Path


OUT = Path(__file__).resolve().parents[1] / "benchmarks" / "stress"
PERIODS = ("morning", "daytime", "evening", "night")
KINDS = ("residential", "transit", "business", "leisure")


def grid(columns, rows, spacing, origin=(0.0, 0.0), prefix="n"):
    nodes = []
    for row in range(rows):
        for column in range(columns):
            nodes.append({"id": f"{prefix}{row:02d}{column:02d}", "x_km": round(origin[0] + column * spacing, 3),
                          "y_km": round(origin[1] + row * spacing, 3)})
    links = []
    for row in range(rows):
        for column in range(columns):
            here = f"{prefix}{row:02d}{column:02d}"
            if column + 1 < columns:
                links.append((here, f"{prefix}{row:02d}{column + 1:02d}"))
            if row + 1 < rows:
                links.append((here, f"{prefix}{row + 1:02d}{column:02d}"))
    return nodes, links


def edges_for(nodes, links, random_source, speed_kmh=24, slow=None):
    """Both directions of every link. `slow(a, b, period)` returns a congestion factor."""
    position = {node["id"]: (node["x_km"], node["y_km"]) for node in nodes}
    edges = []
    for a, b in links:
        distance = round(math.dist(position[a], position[b]) * random_source.uniform(1.05, 1.35), 2)
        for start, end in ((a, b), (b, a)):
            minutes = {}
            for period in PERIODS:
                factor = slow(start, end, period) if slow else 1.0
                minutes[period] = round(distance / speed_kmh * 60 * factor * random_source.uniform(.9, 1.15), 2)
            edges.append({"id": f"{start}_{end}", "from": start, "to": end, "distance_km": distance,
                          "travel_minutes": minutes})
    return edges


def stations_for(node_ids, random_source, total, surplus, deficit, moved):
    """Stock on every node; `moved` scooters must go from surplus nodes to deficit nodes."""
    stations = []
    base = {node: 0 for node in node_ids}
    for _ in range(total - moved):
        base[random_source.choice(node_ids)] += 1
    available = dict(base)
    target = dict(base)
    for index in range(moved):
        available[surplus[index % len(surplus)]] += 1
        target[deficit[index % len(deficit)]] += 1
    for number, node in enumerate(node_ids):
        stations.append({"id": f"s{number:03d}", "node_id": node, "kind": KINDS[number % len(KINDS)],
                         "available": available[node], "target": target[node]})
    return stations


def connected_after(nodes, edges, closed):
    graph = {node["id"]: [] for node in nodes}
    for edge in edges:
        if edge["id"] not in closed:
            graph[edge["from"]].append(edge["to"])
    start = nodes[0]["id"]
    seen = {start}
    queue = deque([start])
    while queue:
        for nxt in graph[queue.popleft()]:
            if nxt not in seen:
                seen.add(nxt)
                queue.append(nxt)
    return len(seen) == len(nodes)


def closure(a, b, minute):
    return {"at_minute": minute, "edge_ids": [f"{a}_{b}", f"{b}_{a}"]}


def case(case_id, title, summary, period, deadline, nodes, edges, stations, trucks, events, seed):
    closed = {edge_id for event in events for edge_id in event["edge_ids"]}
    assert connected_after(nodes, edges, closed), case_id
    scooters = sum(station["available"] for station in stations)
    assert 150 <= scooters <= 200 and 2 <= len(trucks) <= 5, case_id
    assert sum(station["available"] for station in stations) == sum(station["target"] for station in stations)
    return {
        "version": 2, "id": case_id, "difficulty": "stress", "period": period, "day_type": "weekday",
        "deadline_minutes": deadline, "synthetic": True, "distance_model": "weighted_graph",
        "title": title, "summary": summary,
        "nodes": nodes, "edges": edges, "stations": stations, "trucks": trucks, "events": events, "seed": seed,
    }


def vans(count, start):
    return [{"id": f"v{index}", "start_node_id": start if isinstance(start, str) else start[index],
             "capacity": 10, "initial_load": 0} for index in range(count)]


def rush_hour_gridlock():
    rng = random.Random(1)
    nodes, links = grid(8, 8, .7)
    centre = (2.45, 2.45)
    position = {node["id"]: (node["x_km"], node["y_km"]) for node in nodes}

    def slow(a, b, period):
        if period != "evening":
            return 1.0
        inbound = math.dist(position[b], centre) < math.dist(position[a], centre)
        near = math.dist(position[a], centre) < 2.2
        return (3.2 if inbound else 1.8) if near else 1.2
    edges = edges_for(nodes, links, rng, slow=slow)
    ids = [node["id"] for node in nodes]
    surplus = [n for n in ids if math.dist(position[n], centre) < 1.2]
    deficit = [n for n in ids if math.dist(position[n], centre) > 3.4]
    stations = stations_for(ids, rng, 200, surplus, deficit, 110)
    events = [closure("n0303", "n0304", 18), closure("n0403", "n0404", 32), closure("n0204", "n0304", 55)]
    return case("stress_rush_hour_gridlock", "Rush hour gridlock",
                "110 scooters leave a jammed centre for the suburbs; inbound roads crawl and three central roads close mid-run.",
                "evening", 210, nodes, edges, stations, vans(5, "n0000"), events, 1)


def river_two_bridges():
    rng = random.Random(2)
    west, west_links = grid(4, 6, .8, (0, 0), "w")
    east, east_links = grid(4, 6, .8, (4.2, 0), "e")
    nodes = west + east
    links = west_links + east_links + [("w0103", "e0100"), ("w0403", "e0400")]
    edges = edges_for(nodes, links, rng)
    ids = [node["id"] for node in nodes]
    stations = stations_for(ids, rng, 180, [n for n in ids if n.startswith("w")], [n for n in ids if n.startswith("e")], 70)
    events = [closure("w0403", "e0400", 15)]
    return case("stress_river_two_bridges", "One bridge left",
                "All surplus sits west of the river. At minute 15 one of the two bridges closes, so every load funnels over the other.",
                "daytime", 200, nodes, edges, stations, vans(3, ["w0000", "w0500", "e0303"]), events, 2)


def closure_cascade():
    rng = random.Random(3)
    nodes, links = grid(6, 6, .75)
    edges = edges_for(nodes, links, rng)
    ids = [node["id"] for node in nodes]
    position = {node["id"]: (node["x_km"], node["y_km"]) for node in nodes}
    surplus = [n for n in ids if position[n][0] < 1]
    deficit = [n for n in ids if position[n][0] > 2.9]
    stations = stations_for(ids, rng, 190, surplus, deficit, 80)
    events = [closure(f"n{row:02d}02", f"n{row:02d}03", 6 + 9 * row) for row in range(6) if row != 2]
    events += [closure("n0103", "n0104", 30), closure("n0403", "n0404", 48)]
    return case("stress_closure_cascade", "Closure cascade",
                "Seven roads close one after another across the middle of the city while 80 scooters cross it east.",
                "morning", 150, nodes, edges, stations, vans(4, "n0000"), events, 3)


def two_vans_far_clusters():
    rng = random.Random(4)
    nodes, links = grid(7, 5, 1.1)
    edges = edges_for(nodes, links, rng, speed_kmh=22)
    ids = [node["id"] for node in nodes]
    surplus = ["n0000", "n0001", "n0100", "n0101"]
    deficit = ["n0405", "n0406", "n0306", "n0305"]
    stations = stations_for(ids, rng, 160, surplus, deficit, 60)
    return case("stress_two_vans_far_clusters", "Two vans, far apart",
                "Only two vans must carry 60 scooters corner to corner, six round trips each before the deadline.",
                "daytime", 300, nodes, edges, stations, vans(2, ["n0003", "n0403"]), [closure("n0203", "n0204", 40)], 4)


def one_way_morning():
    rng = random.Random(5)
    nodes, links = grid(7, 7, .7)
    position = {node["id"]: (node["x_km"], node["y_km"]) for node in nodes}

    def slow(a, b, period):
        if period != "morning":
            return 1.0
        # Morning commuters pour north: northbound roads are slow, southbound are clear.
        return 2.8 if position[b][1] > position[a][1] else .9
    edges = edges_for(nodes, links, rng, slow=slow)
    ids = [node["id"] for node in nodes]
    surplus = [n for n in ids if position[n][1] < .8]
    deficit = [n for n in ids if position[n][1] > 3.4]
    stations = stations_for(ids, rng, 175, surplus, deficit, 75)
    events = [closure("n0303", "n0403", 25), closure("n0203", "n0303", 50)]
    return case("stress_one_way_morning", "One-way morning",
                "Every load must go north while northbound roads take nearly three times longer than southbound ones.",
                "morning", 170, nodes, edges, stations, vans(4, ["n0000", "n0006", "n0300", "n0306"]), events, 5)


def night_marathon():
    rng = random.Random(6)
    nodes, links = grid(8, 6, .8)
    edges = edges_for(nodes, links, rng)
    ids = [node["id"] for node in nodes]
    position = {node["id"]: (node["x_km"], node["y_km"]) for node in nodes}
    surplus = [n for n in ids if position[n][0] < 1.7]
    deficit = [n for n in ids if position[n][0] > 3.9]
    stations = stations_for(ids, rng, 200, surplus, deficit, 150)
    events = [closure("n0203", "n0204", 120), closure("n0303", "n0304", 240), closure("n0403", "n0404", 360)]
    return case("stress_night_marathon", "Night marathon",
                "Two vans move 150 of 200 scooters overnight, fifteen trips each, while the middle bridges close every two hours.",
                "night", 540, nodes, edges, stations, vans(2, "n0000"), events, 6)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for build in (rush_hour_gridlock, river_two_bridges, closure_cascade, two_vans_far_clusters, one_way_morning, night_marathon):
        data = build()
        (OUT / f"{data['id']}.json").write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")
        print("wrote", data["id"])


if __name__ == "__main__":
    main()
