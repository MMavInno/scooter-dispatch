import json
import unittest

import catalog
from shared_benchmark import OURS, SHARED, TICKS, evaluate, load_case, shared_evaluator, solution
from simulator import compare_strategies


class SharedBenchmarkTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.evaluator = shared_evaluator()

    def run_case(self, path):
        case = json.loads(path.read_text(encoding="utf-8"))
        scenario = load_case(case)
        return case, scenario, compare_strategies(scenario, scenario.seed)

    def test_reference_closure_detour_is_accepted_and_complete(self):
        case, scenario, runs = self.run_case(SHARED / "cases" / "edge_closure_detour.json")
        self.assertEqual(scenario.minute_ticks, TICKS)
        self.assertEqual(scenario.incidents[0].minute, 1 * TICKS)
        result = evaluate(case, runs["annealing"], self.evaluator)
        self.assertTrue(result["valid"], result)
        self.assertTrue(result["complete"], result)
        # The shared README reports 8 minutes and 4.9 km for this control case.
        self.assertLessEqual(result["makespan_minutes"], 8 + 1e-6)
        self.assertAlmostEqual(result["distance_km"], 4.9, places=2)

    def test_submitted_paths_match_the_roads_driven(self):
        case, _, runs = self.run_case(SHARED / "cases" / "edge_closure_detour.json")
        edges = {edge["id"]: edge for edge in case["edges"]}
        for route in solution(case, runs["annealing"])["routes"]:
            node = next(truck["start_node_id"] for truck in case["trucks"] if truck["id"] == route["truck_id"])
            for stop in route["stops"]:
                for edge_id in stop["edge_ids"]:
                    self.assertEqual(edges[edge_id]["from"], node)
                    node = edges[edge_id]["to"]
                station = next(item for item in case["stations"] if item["id"] == stop["station_id"])
                self.assertEqual(node, station["node_id"])

    def test_every_menu_case_gives_a_valid_solution(self):
        for entry in catalog.entries():
            if not entry.shared_format:
                continue
            with self.subTest(entry.id):
                case, _, runs = self.run_case(entry.path)
                for strategy, simulation in runs.items():
                    self.assertTrue(evaluate(case, simulation, self.evaluator)["valid"], strategy)

    def test_stress_cases_follow_the_brief(self):
        paths = sorted(OURS.glob("*.json"))
        self.assertGreaterEqual(len(paths), 6)
        for path in paths:
            case = json.loads(path.read_text(encoding="utf-8"))
            with self.subTest(case["id"]):
                self.evaluator.validate_case(case)
                scooters = sum(station["available"] for station in case["stations"])
                self.assertTrue(150 <= scooters <= 200)
                self.assertTrue(2 <= len(case["trucks"]) <= 5)
                self.assertTrue(all(truck["capacity"] == 10 and truck["initial_load"] == 0 for truck in case["trucks"]))


if __name__ == "__main__":
    unittest.main()
