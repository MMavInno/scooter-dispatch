import math
import unittest

from planner import build_plan
from scenario import generate_requests, load_scenario
from simulator import compare_strategies, simulate


class SimulationTests(unittest.TestCase):
    def setUp(self):
        self.scenario = load_scenario()
        self.inventory = {
            district.id: district.scooters for district in self.scenario.city.districts.values()
        }

    def test_shortest_path_uses_existing_roads(self):
        city = self.scenario.city
        path = city.shortest_path("depot", "office")
        self.assertEqual(path.nodes[0], "depot")
        self.assertEqual(path.nodes[-1], "office")
        edges = list(zip(path.nodes, path.nodes[1:]))
        for start, end in edges:
            self.assertIn(end, city.neighbors[start])
        self.assertAlmostEqual(path.distance, sum(city.neighbors[start][end] for start, end in edges))

    def test_annealing_keeps_the_best_plan_and_respects_truck_capacity(self):
        scenario = self.scenario
        greedy = build_plan(scenario, self.inventory, scenario.trucks, 0, "greedy", scenario.seed)
        improved = build_plan(scenario, self.inventory, scenario.trucks, 0, "annealing", scenario.seed)
        self.assertLessEqual(improved.score, greedy.score)
        self.assertTrue(improved.stops)
        capacities = {truck.id: truck.capacity for truck in scenario.trucks}
        cargo = dict.fromkeys(capacities, 0)
        for stop in sorted(improved.stops, key=lambda stop: stop.minute):
            cargo[stop.truck] += stop.quantity if stop.action == "pickup" else -stop.quantity
            self.assertIn(cargo[stop.truck], range(capacities[stop.truck] + 1))
            self.assertEqual(stop.arrival - stop.departure, math.ceil(stop.path.distance * (60 / scenario.truck_speed)))
            self.assertEqual(stop.minute - stop.arrival, scenario.service_minutes)
            self.assertLessEqual(stop.minute, scenario.planning_interval)
        self.assertEqual(sum(cargo.values()), 0)

    def test_deliveries_only_change_the_destination_when_unloaded(self):
        simulation = simulate(self.scenario, [], "annealing", self.scenario.seed)
        first_delivery = min(
            (stop for stop in simulation.plans[0].stops if stop.action == "delivery"),
            key=lambda stop: stop.minute,
        )
        district = first_delivery.district
        before = simulation.snapshots[first_delivery.minute - 1].inventory[district]
        after = simulation.snapshots[first_delivery.minute].inventory[district]
        self.assertEqual(before, self.inventory[district])
        self.assertEqual(after - before, first_delivery.quantity)

    def test_both_strategies_replay_all_requests_and_conserve_scooters(self):
        scenario = self.scenario
        requests = generate_requests(scenario, scenario.seed)
        self.assertEqual(requests, generate_requests(scenario, scenario.seed))
        total = sum(self.inventory.values())
        for strategy, simulation in compare_strategies(scenario, scenario.seed).items():
            with self.subTest(strategy=strategy):
                self.assertEqual(simulation.final.served + simulation.final.missed, len(requests))
                for snapshot in simulation.snapshots:
                    self.assertGreaterEqual(min(snapshot.inventory.values()), 0)
                    self.assertEqual(sum(snapshot.inventory.values()) + snapshot.on_trucks + snapshot.in_use, total)
                self.assertEqual(simulation.final.on_trucks, 0)


if __name__ == "__main__":
    unittest.main()
