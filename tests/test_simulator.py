import json
import subprocess
import sys
import unittest
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

from planner import build_plan
from scenario import DATA, City, District, Incident, Traffic, generate_requests, load_scenario, parse_scenario, road_key
from simulator import BENCHMARKS, benchmark_report, compare_strategies


class RoutingTests(unittest.TestCase):
    def test_astar_changes_route_with_traffic_and_excludes_closed_roads(self):
        city = City(
            [District("a", "A", 0, 0, 0, 0), District("b", "B", 1, 1, 0, 0), District("c", "C", 2, 0, 0, 0)],
            [["a", "b"], ["b", "c"], ["a", "c"]], 60, (Traffic(10, 30, ("a", "c"), 4),),
        )
        self.assertEqual(city.edge_minutes("a", "c", 9), 5)
        arrivals = [time + city.edge_minutes("a", "c", time) for time in range(35)]
        self.assertEqual(arrivals, sorted(arrivals))
        self.assertEqual(city.shortest_path("a", "c", 0).nodes, ("a", "c"))
        path = city.shortest_path("a", "c", 9)
        self.assertEqual((path.nodes, path.times), (("a", "b", "c"), (2, 2)))
        self.assertEqual(city.shortest_path("a", "c", 40).nodes, ("a", "c"))
        self.assertEqual(city.shortest_path("a", "c", 0, frozenset({("a", "c")})).nodes, path.nodes)
        self.assertIsNone(city.shortest_path("a", "c", 0, frozenset({("a", "c"), ("b", "c")})))

    def test_annealing_keeps_the_best_plan_and_respects_truck_capacity(self):
        scenario = load_scenario(DATA / "medium.json")
        inventory = {district.id: district.scooters for district in scenario.city.districts.values()}
        plans = [
            build_plan(scenario, inventory, scenario.trucks, 0, scenario.duration, scenario.targets,
                       strategy, scenario.seed, frozenset())
            for strategy in ("greedy", "annealing")
        ]
        greedy, improved = plans
        self.assertLess(improved.score, greedy.score)
        for stop in improved.stops:
            path = stop.path
            time = stop.departure
            for start, end, duration in zip(path.nodes, path.nodes[1:], path.times):
                self.assertEqual(duration, scenario.city.edge_minutes(start, end, time))
                time += duration
            self.assertEqual(stop.arrival, time)
            self.assertEqual(stop.minute - stop.arrival, scenario.service_minutes)
            self.assertLessEqual(stop.order.quantity, 10)
            self.assertLessEqual(stop.minute, scenario.duration)

    def test_build_plan_handles_zero_trucks_and_rejects_unknown_strategy(self):
        scenario = load_scenario(DATA / "easy.json")
        inventory = {district.id: district.scooters for district in scenario.city.districts.values()}
        empty_plan = build_plan(
            scenario, inventory, (), 0, scenario.duration, scenario.targets,
            "annealing", scenario.seed, frozenset(),
        )
        self.assertEqual(empty_plan.stops, ())
        with self.assertRaises(ValueError):
            build_plan(
                scenario, inventory, scenario.trucks, 0, scenario.duration, scenario.targets,
                "invalid", scenario.seed, frozenset(),
            )

    def test_parse_scenario_rejects_negative_start_and_unknown_fields(self):
        base = json.loads((DATA / "easy.json").read_text(encoding="utf-8"))
        for mutate in (
            lambda d: d.__setitem__("start_minute", -10),
            lambda d: d.__setitem__("unknown_field", 123),
            lambda d: d.__setitem__("minute_ticks", 0),
        ):
            payload = json.loads(json.dumps(base))
            mutate(payload)
            with self.assertRaises(ValueError):
                parse_scenario(json.dumps(payload))


class SimulationTests(unittest.TestCase):
    def test_swapping_equal_loads_between_destinations_meets_the_deadline(self):
        scenario = load_scenario(DATA / "assignment_trap.json")
        runs = compare_strategies(scenario, scenario.seed)
        self.assertEqual(runs["greedy"].final.shortage, 8)
        annealed = runs["annealing"]
        self.assertEqual(annealed.final.inventory, scenario.targets)
        self.assertEqual(annealed.final.on_trucks, 0)
        self.assertEqual(annealed.makespan, 5)
        self.assertAlmostEqual(annealed.final.distance, 3.0)

    def test_workday_replays_shared_demand_and_preserves_every_scooter(self):
        scenario = load_scenario()
        requests = generate_requests(scenario, scenario.seed)
        self.assertEqual(requests, generate_requests(scenario, scenario.seed))
        self.assertEqual([p.start for p in scenario.periods], [0, 180, 600, 900])
        self.assertEqual(scenario.duration, 1440)
        fleet_size = sum(district.scooters for district in scenario.city.districts.values())
        self.assertIn(fleet_size, range(150, 201))
        self.assertTrue(all(van.capacity == 10 for van in scenario.trucks))
        average = sum(request.arrival - request.departure for request in requests) / len(requests)
        self.assertTrue(10 <= average <= 12)
        for strategy, run in compare_strategies(scenario, scenario.seed).items():
            with self.subTest(strategy=strategy):
                self.assertEqual(run.snapshots[0].on_trucks, 0)
                self.assertEqual(run.final.served + run.final.missed, len(requests))
                self.assertEqual([row["minute"] for row in run.readiness], [180, 600, 900, 1440])
                self.assertEqual(run.readiness[-1]["deficits"], {})
                for snapshot in run.snapshots:
                    self.assertGreaterEqual(min(snapshot.inventory.values()), 0)
                    self.assertEqual(sum(snapshot.inventory.values()) + snapshot.on_trucks + snapshot.in_use, fleet_size)
                self.assertEqual(run.final.on_trucks, 0)
                self.assertAlmostEqual(run.final.distance,
                                       sum(drive.distance for van in run.vans.values() for drive in van.drives))
                for van in run.vans.values():
                    cargo = 0
                    for visit in van.visits:
                        cargo += visit.actual if visit.action == "pickup" else -visit.actual
                        self.assertIn(cargo, range(van.truck.capacity + 1))
                    self.assertEqual(cargo, 0)

    def test_benchmarks_start_empty_and_report_makespan_and_total_van_distance(self):
        for name in BENCHMARKS:
            scenario = load_scenario(DATA / f"{name}.json")
            runs = compare_strategies(scenario, scenario.seed)
            for strategy, run in runs.items():
                with self.subTest(name=name, strategy=strategy):
                    self.assertEqual(run.snapshots[0].on_trucks, 0)
                    self.assertEqual(run.final.inventory, scenario.targets)
                    last = max(visit.end for van in run.vans.values() for visit in van.visits)
                    self.assertEqual(run.makespan, last)
                    result = benchmark_report(scenario, scenario.seed, runs)["strategies"][strategy]
                    self.assertTrue(result["dispatch_plans"][0]["stops"])
                    self.assertEqual(result["makespan_minutes"], last)
                    self.assertEqual(set(result["route_sheets"]), {truck.id for truck in scenario.trucks})
                    fleet_distance = sum(
                        road["distance"] for sheet in result["route_sheets"].values() for road in sheet["roads"]
                    )
                    self.assertEqual(result["distance_km"], round(fleet_distance, 3))
                    if name == "easy":
                        self.assertEqual(run.makespan, 12)
                        self.assertAlmostEqual(run.final.distance, scenario.city.neighbors["station"]["north"])
                        self.assertEqual(run.snapshots[11].inventory["north"], 15)
                        self.assertEqual(run.snapshots[12].inventory["north"], 25)

    def test_road_incident_preserves_past_and_updates_an_active_vans_route(self):
        scenario = load_scenario(DATA / "hard.json")
        open_run = compare_strategies(replace(scenario, incidents=()), scenario.seed)
        road = road_key("park", "station")
        for strategy, run in compare_strategies(scenario, scenario.seed).items():
            base = open_run[strategy]
            self.assertEqual(run.snapshots[:6], base.snapshots[:6])
            for van in run.vans.values():
                previous = [drive for drive in base.vans[van.truck.id].drives if drive.start < 6]
                self.assertEqual([drive for drive in van.drives if drive.start < 6], previous)
                for drive in van.drives:
                    if 6 <= drive.start < 43:
                        self.assertNotEqual(road_key(drive.origin, drive.destination), road)
            van = run.vans["2"]
            self.assertEqual(van.drives[0], base.vans["2"].drives[0])
            self.assertTrue(van.drives[0].start < 6 < van.drives[0].end)
            self.assertNotEqual(van.drives[1].destination, base.vans["2"].drives[1].destination)
            self.assertIn(6, run.plans)
            self.assertIn(43, run.plans)

    def test_loaded_van_waits_if_disconnected_and_finishes_after_reopening(self):
        scenario = load_scenario(DATA / "easy.json")
        blocked = (Incident(1, ("north", "station")), Incident(1, ("north", "west")))
        stalled = compare_strategies(scenario, scenario.seed, blocked)["annealing"]
        self.assertIsNone(stalled.makespan)
        self.assertEqual(stalled.final.shortage, 10)
        self.assertEqual(stalled.final.on_trucks, 10)
        self.assertFalse(stalled.vans["2"].drives)
        opened = (*blocked, Incident(30, ("north", "station"), False))
        recovered = compare_strategies(scenario, scenario.seed, opened)["annealing"]
        self.assertEqual(recovered.final.inventory, scenario.targets)
        self.assertEqual(recovered.vans["2"].drives[0].start, 30)
        self.assertEqual(recovered.makespan, 40)


class BenchmarkCLITests(unittest.TestCase):
    def test_summary_exports_suite_and_per_seed_workday_shortfalls(self):
        with TemporaryDirectory() as output:
            path = Path(output) / "summary.json"
            subprocess.run(
                [sys.executable, "-m", "simulator", "--all-scenarios", "--seed", "26",
                 "--runs", "2", "--summary", str(path)],
                cwd=Path(__file__).resolve().parents[1], check=True, capture_output=True, text=True,
            )
            easy, medium, hard, workday = json.loads(path.read_text(encoding="utf-8"))
        for result, name in zip((easy, medium, hard), BENCHMARKS, strict=True):
            self.assertEqual(result["scenario"], f"{name.title()} benchmark")
            self.assertEqual(result["strategies"]["annealing"]["completed_runs"], 2)
        self.assertEqual(easy["strategies"]["annealing"]["mean_completed_makespan_minutes"], 12)
        self.assertEqual([run["seed"] for run in workday["runs"]], [26, 27])
        first_opening = workday["strategies"]["annealing"]["opening_readiness"][0]
        self.assertEqual(first_opening["period"], "Daytime")
        self.assertEqual(first_opening["clock"], "10:00")
        scenario = load_scenario()
        deficits = [compare_strategies(scenario, seed)["annealing"].readiness[0]["deficits"]
                    for seed in (26, 27)]
        for result, expected in zip(workday["runs"], deficits, strict=True):
            per_seed = result["strategies"]["annealing"]["period_readiness"][0]
            self.assertEqual(per_seed["deficits"], expected)
        self.assertEqual(first_opening["runs_on_target"], sum(not row for row in deficits))
        self.assertEqual(first_opening["runs_with_shortfall_by_district"], {
            district: sum(district in row for row in deficits)
            for district in set().union(*deficits)
        })


if __name__ == "__main__":
    unittest.main()
