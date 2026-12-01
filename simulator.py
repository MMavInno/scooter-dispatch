"""Replay rentals and truck stops on the same simulation clock."""

import argparse
from collections import defaultdict
from dataclasses import dataclass, replace
from pathlib import Path

from planner import Plan, Stop, build_plan
from scenario import Request, Scenario, generate_requests, load_scenario


STRATEGIES = ("greedy", "annealing")


@dataclass(frozen=True)
class Snapshot:
    inventory: dict[str, int]
    on_trucks: int
    in_use: int
    served: int
    missed: int
    distance: float

    @property
    def service_rate(self) -> float:
        total = self.served + self.missed
        return self.served / total if total else 0.0


@dataclass(frozen=True)
class Simulation:
    snapshots: list[Snapshot]
    plans: dict[int, Plan]
    executed: dict[Stop, int]

    @property
    def final(self) -> Snapshot:
        return self.snapshots[-1]


def simulate(scenario: Scenario, requests: list[Request], strategy: str, seed: int) -> Simulation:
    """Run one strategy and save the state at the end of each minute."""
    inventory = {district.id: district.scooters for district in scenario.city.districts.values()}
    truck_locations = {truck.id: truck.location for truck in scenario.trucks}
    truck_cargo = dict.fromkeys(truck_locations, 0)
    departures = defaultdict(list)
    rental_returns = defaultdict(list)
    truck_stops = defaultdict(list)
    for request in requests:
        departures[request.departure].append(request)

    history = []
    plans = {}
    executed = {}
    served = missed = in_use = 0
    distance = 0.0
    for minute in range(scenario.duration + 1):
        for district in rental_returns.get(minute, ()):
            inventory[district] += 1
            in_use -= 1

        for stop in truck_stops.get(minute, ()):
            if stop.action == "pickup":
                moved = min(stop.quantity, inventory[stop.district])
                inventory[stop.district] -= moved
                truck_cargo[stop.truck] += moved
            else:
                moved = truck_cargo[stop.truck]
                truck_cargo[stop.truck] = 0
                inventory[stop.district] += moved
            truck_locations[stop.truck] = stop.district
            distance += stop.path.distance
            executed[stop] = moved

        if minute < scenario.duration and minute % scenario.planning_interval == 0:
            trucks = tuple(
                replace(truck, location=truck_locations[truck.id]) for truck in scenario.trucks
            )
            plan = build_plan(scenario, inventory, trucks, minute, strategy, seed + minute)
            plans[minute] = plan
            for stop in plan.stops:
                truck_stops[stop.minute].append(stop)

        for request in departures.get(minute, ()):
            if inventory[request.origin] == 0:
                missed += 1
                continue
            inventory[request.origin] -= 1
            served += 1
            in_use += 1
            rental_returns[request.arrival].append(request.destination)

        history.append(Snapshot(inventory.copy(), sum(truck_cargo.values()), in_use, served, missed, distance))

    return Simulation(history, plans, executed)


def compare_strategies(scenario: Scenario, seed: int) -> dict[str, Simulation]:
    """Give both planners exactly the same rental requests."""
    requests = generate_requests(scenario, seed)
    return {strategy: simulate(scenario, requests, strategy, seed) for strategy in STRATEGIES}


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare routing strategies on synthetic rental requests.")
    parser.add_argument("--scenario", type=Path, help="Path to a scenario JSON file")
    parser.add_argument("--seed", type=int, help="First random seed")
    parser.add_argument("--runs", type=int, default=1, help="Number of consecutive seeds to run")
    arguments = parser.parse_args()
    if arguments.runs < 1:
        parser.error("--runs must be at least 1")
    scenario = load_scenario(arguments.scenario)
    first_seed = scenario.seed if arguments.seed is None else arguments.seed
    results = {strategy: [] for strategy in STRATEGIES}
    for seed in range(first_seed, first_seed + arguments.runs):
        for strategy, simulation in compare_strategies(scenario, seed).items():
            final = simulation.final
            results[strategy].append(final)
            print(
                f"seed={seed} {strategy:9} "
                f"{final.served}/{final.served + final.missed} served ({final.service_rate:.1%}), "
                f"{final.distance:.1f} km"
            )
    if arguments.runs > 1:
        print(f"Average over {arguments.runs} runs:")
        for strategy, snapshots in results.items():
            mean_rate = sum(snapshot.service_rate for snapshot in snapshots) / arguments.runs
            mean_distance = sum(snapshot.distance for snapshot in snapshots) / arguments.runs
            print(f"{strategy:9} {mean_rate:.1%} served, {mean_distance:.1f} km")


if __name__ == "__main__":
    main()
