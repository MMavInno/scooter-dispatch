"""Replay capacity-constrained deliveries, road incidents and rental requests."""

import argparse
import json
from collections import Counter, defaultdict, deque
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from statistics import mean

from planner import Order, Stop, build_plan, forecast_targets, plan_stop, stock_targets
from scenario import DATA, Incident, Request, Road, Scenario, Truck, generate_requests, load_scenario


STRATEGIES = ("greedy", "annealing")
BENCHMARKS = ("easy", "medium", "hard")


def pickup_quantity(scenario: Scenario, district: str, stock: int, requested: int) -> int:
    floor = scenario.targets[district] if scenario.targets is not None else scenario.city.districts[district].reserve
    return min(requested, max(0, stock - floor))


@dataclass(frozen=True)
class Drive:
    origin: str
    destination: str
    start: int
    end: int
    distance: float


@dataclass(frozen=True)
class Visit:
    district: str
    action: str
    start: int
    end: int
    quantity: int
    actual: int


@dataclass
class Van:
    truck: Truck
    location: str
    cargo: int = 0
    orders: deque[Order] = field(default_factory=deque)
    driving: Drive | None = None
    handling_since: int | None = None
    drives: list[Drive] = field(default_factory=list)
    visits: list[Visit] = field(default_factory=list)
    distance: float = 0.0

    def finish_activity(self, scenario: Scenario, inventory: dict[str, int], minute: int) -> bool:
        """Complete any travel or handling that ends at this tick."""
        if self.driving and self.driving.end == minute:
            self.location = self.driving.destination
            self.distance += self.driving.distance
            self.driving = None
        if self.handling_since is None or self.handling_since + scenario.service_minutes != minute:
            return False
        order = self.orders.popleft()
        if order.action == "pickup":
            actual = pickup_quantity(scenario, self.location, inventory[self.location], order.quantity)
            inventory[self.location] -= actual
            self.cargo = actual
        else:
            actual = self.cargo
            inventory[self.location] += actual
            self.cargo = 0
        self.visits.append(Visit(self.location, order.action, self.handling_since, minute, order.quantity, actual))
        self.handling_since = None
        if order.action == "pickup" and actual == 0:
            self.orders.popleft()
            return True
        return False

    def dispatch(self, scenario: Scenario, minute: int, blocked: frozenset[Road]) -> None:
        """Start the next road or loading action from the van's current node."""
        if self.driving or self.handling_since is not None or not self.orders:
            return
        order = self.orders[0]
        district = order.district
        path = scenario.city.shortest_path(self.location, district, minute, blocked)
        if path is None:
            return
        if order.action == "pickup":
            ready = minute + path.minutes + scenario.service_minutes
            delivery = self.orders[1].district
            if scenario.city.shortest_path(district, delivery, ready, blocked) is None:
                return
        if self.location == district:
            self.handling_since = minute
            return
        next_node = path.nodes[1]
        distance = scenario.city.neighbors[self.location][next_node]
        self.driving = Drive(self.location, next_node, minute, minute + path.times[0], distance)
        self.drives.append(self.driving)

    def project(self, scenario: Scenario, minute: int, blocked: frozenset[Road]) -> list[Stop]:
        """Estimate pending stops, starting at the end of any road already entered."""
        position = self.driving.destination if self.driving else self.location
        ready = self.driving.end if self.driving else minute
        stops = []
        for index, order in enumerate(self.orders):
            if index == 0 and self.handling_since is not None:
                ready = self.handling_since
            stop = plan_stop(scenario, self.truck.id, position, ready, order, blocked)
            if stop is None:
                break
            stops.append(stop)
            position, ready = order.district, stop.minute
        return stops

    def keep_active_job(self) -> None:
        """Release unstarted work for the next dispatch window."""
        count = 0
        if self.orders and (self.driving or self.handling_since is not None or self.cargo):
            count = 2 if self.orders[0].action == "pickup" else 1
        while len(self.orders) > count:
            self.orders.pop()

    def distance_at(self, minute: int) -> float:
        if self.driving is None:
            return self.distance
        drive = self.driving
        return self.distance + drive.distance * (minute - drive.start) / (drive.end - drive.start)


@dataclass(frozen=True)
class Dispatch:
    end: int
    targets: dict[str, int]
    stops: list[Stop]
    waiting: list[str]


@dataclass(frozen=True)
class Snapshot:
    inventory: dict[str, int]
    on_trucks: int
    in_use: int
    served: int
    missed: int
    distance: float
    shortage: int

    @property
    def service_rate(self) -> float:
        total = self.served + self.missed
        return self.served / total if total else 0.0


@dataclass(frozen=True)
class Simulation:
    snapshots: list[Snapshot]
    plans: dict[int, Dispatch]
    vans: dict[str, Van]
    makespan: int | None
    last_delivery: int | None
    readiness: list[dict]
    rides: list[tuple[int, int, str, str]] = field(default_factory=list)  # served rentals: departure, arrival, from, to

    @property
    def final(self) -> Snapshot:
        return self.snapshots[-1]

    def results(self) -> dict:
        return {
            "served": self.final.served, "missed": self.final.missed,
            "distance_km": round(self.final.distance, 3),
            "unresolved_scooters": self.final.shortage,
            "makespan_minutes": self.makespan,
            "last_delivery_minute": self.last_delivery,
            "period_readiness": self.readiness,
        }

    def route_sheet(self) -> dict:
        end = len(self.snapshots) - 1
        return {
            truck: {
                "roads": [
                    {**asdict(drive), "recorded_until": min(drive.end, end)} for drive in van.drives
                ],
                "stops": [asdict(visit) for visit in van.visits],
            }
            for truck, van in self.vans.items()
        }


def assign_jobs(
    scenario: Scenario, inventory: dict[str, int], vans: dict[str, Van], minute: int, end: int,
    targets: dict[str, int], strategy: str, seed: int, blocked: frozenset[Road],
) -> None:
    available = tuple(replace(van.truck, location=van.location) for van in vans.values() if not van.orders)
    if not available or minute >= end:
        return
    projected = inventory.copy()
    for van in vans.values():
        cargo = van.cargo
        for stop in van.project(scenario, minute, blocked):
            if stop.minute > end:
                break
            order = stop.order
            if order.action == "pickup":
                cargo = pickup_quantity(scenario, order.district, projected[order.district], order.quantity)
                projected[order.district] -= cargo
            else:
                projected[order.district] += cargo
                cargo = 0
    plan = build_plan(scenario, projected, available, minute, end, targets, strategy, seed + minute, blocked)
    for stop in plan.stops:
        vans[stop.truck].orders.append(stop.order)


def simulate(
    scenario: Scenario, requests: list[Request], strategy: str, seed: int,
    incidents: tuple[Incident, ...] = (),
) -> Simulation:
    """Run one strategy and save the actual state on the shared simulation clock."""
    inventory = {district.id: district.scooters for district in scenario.city.districts.values()}
    vans = {truck.id: Van(truck, truck.location) for truck in scenario.trucks}
    departures = defaultdict(list)
    returns = defaultdict(list)
    events = defaultdict(list)
    for request in requests:
        departures[request.departure].append(request)
    for incident in (*scenario.incidents, *incidents):
        events[incident.minute].append(incident)

    history = []
    plans = {}
    rides = []
    served = missed = in_use = 0
    blocked = frozenset()
    end = 0
    openings = {period.start: period for period in scenario.periods if period.start > 0}
    if scenario.next_morning:
        openings[scenario.duration] = scenario.periods[0]
    readiness = []
    preparation_check = -1
    for minute in range(scenario.duration + 1):
        for district in returns.get(minute, ()):
            inventory[district] += 1
            in_use -= 1

        allocation_changed = False
        for van in vans.values():
            if van.finish_activity(scenario, inventory, minute):
                allocation_changed = True
        for incident in events.get(minute, ()):
            blocked = blocked | {incident.road} if incident.closed else blocked - {incident.road}

        opening = openings.get(minute)
        if opening is not None:
            opening_targets = scenario.targets if scenario.targets is not None else forecast_targets(
                scenario, opening.start, min(opening.start + scenario.planning_interval, opening.end),
            )
            deficits = {
                district: target - inventory[district] for district, target in opening_targets.items()
                if inventory[district] < target
            }
            readiness.append({"period": opening.name, "minute": minute, "deficits": deficits})

        if minute < scenario.duration:
            new_window = minute == end
            check_opening = minute == preparation_check
            if new_window:
                period = next(period for period in scenario.periods if minute < period.end)
                end = min(minute + scenario.planning_interval, period.end)
                if end in openings and end - minute >= 30:
                    preparation_check = end - 30
            if new_window:
                for van in vans.values():
                    van.keep_active_job()
            if new_window or check_opening:
                targets = stock_targets(scenario, minute, end)
            if new_window or check_opening or events.get(minute) or allocation_changed:
                assign_jobs(scenario, inventory, vans, minute, end, targets, strategy, seed, blocked)
                stops = []
                waiting = []
                for truck, van in vans.items():
                    projected = van.project(scenario, minute, blocked)
                    stops.extend(projected)
                    if len(projected) < len(van.orders):
                        waiting.append(truck)
                plans[minute] = Dispatch(end, targets, stops, waiting)

        for request in departures.get(minute, ()):
            if inventory[request.origin] == 0:
                missed += 1
                continue
            inventory[request.origin] -= 1
            served += 1
            in_use += 1
            rides.append((request.departure, request.arrival, request.origin, request.destination))
            returns[request.arrival].append(request.destination)

        if minute < scenario.duration:
            for van in vans.values():
                van.dispatch(scenario, minute, blocked)
        shortage = sum(max(0, target - inventory[district]) for district, target in targets.items())
        history.append(Snapshot(
            inventory.copy(), sum(van.cargo for van in vans.values()), in_use, served, missed,
            sum(van.distance_at(minute) for van in vans.values()), shortage,
        ))

    last_delivery = max(
        (visit.end for van in vans.values() for visit in van.visits if visit.action == "delivery" and visit.actual),
        default=None,
    )
    complete = history[-1].shortage == 0 and all(not van.orders for van in vans.values())
    return Simulation(history, plans, vans, (last_delivery or 0) if complete else None, last_delivery, readiness, rides)


def compare_strategies(
    scenario: Scenario, seed: int, incidents: tuple[Incident, ...] = (),
) -> dict[str, Simulation]:
    """Give both planners exactly the same rental requests and traffic events."""
    requests = generate_requests(scenario, seed)
    return {strategy: simulate(scenario, requests, strategy, seed, incidents) for strategy in STRATEGIES}


def benchmark_report(
    scenario: Scenario, seed: int, runs: dict[str, Simulation], incidents: tuple[Incident, ...] = (),
) -> dict:
    """Return measures, van assignments and timed route sheets for each strategy."""
    return {
        "scenario": scenario.name,
        "start_minute": scenario.start_minute,
        "seed": seed,
        "road_incidents": [asdict(event) for event in sorted(
            (*scenario.incidents, *incidents), key=lambda event: event.minute,
        )],
        "strategies": {
            strategy: {
                **run.results(),
                "dispatch_plans": [
                    {"minute": minute, **asdict(dispatch)} for minute, dispatch in run.plans.items()
                ],
                "route_sheets": run.route_sheet(),
            }
            for strategy, run in runs.items()
        },
    }


def benchmark_summary(scenario: Scenario, runs: list[dict]) -> dict:
    """Summarize repeated runs without including dispatch plans or road traces."""
    strategies = {}
    for strategy in STRATEGIES:
        results = [run["strategies"][strategy] for run in runs]
        makespans = [
            result["makespan_minutes"] for result in results if result["makespan_minutes"] is not None
        ]
        readiness = []
        for openings in zip(*(result["period_readiness"] for result in results), strict=True):
            minute = openings[0]["minute"]
            hour, minute_of_hour = divmod((scenario.start_minute + minute) % 1440, 60)
            district_counts = Counter(
                district for opening in openings for district in opening["deficits"]
            )
            readiness.append({
                "period": openings[0]["period"],
                "minute": minute,
                "clock": f"{hour:02d}:{minute_of_hour:02d}",
                "runs_on_target": sum(not opening["deficits"] for opening in openings),
                "runs_with_shortfall_by_district": dict(sorted(district_counts.items())),
            })
        summary = {
            "completed_runs": len(makespans),
            "mean_distance_km": round(mean(result["distance_km"] for result in results), 3),
            "mean_completed_makespan_minutes": round(mean(makespans), 2) if makespans else None,
            "opening_readiness": readiness,
        }
        if scenario.demand:
            service_rates = [
                result["served"] / (result["served"] + result["missed"])
                for result in results if result["served"] + result["missed"]
            ]
            summary["mean_service_rate"] = round(mean(service_rates), 4) if service_rates else None
        strategies[strategy] = summary
    return {
        "scenario": scenario.name,
        "start_minute": scenario.start_minute,
        "run_count": len(runs),
        "strategies": strategies,
        "runs": runs,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare routing strategies on the same benchmark.")
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument("--scenario", type=Path, help="Path to a scenario JSON file")
    inputs.add_argument("--suite", action="store_true", help="Run the easy, medium and hard inputs")
    inputs.add_argument("--all-scenarios", action="store_true", help="Run the benchmark suite and workday")
    parser.add_argument("--seed", type=int, help="First random seed")
    parser.add_argument("--runs", type=int, default=1, help="Number of consecutive seeds to run")
    parser.add_argument("--output", type=Path, help="Write allocations, metrics and route sheets to JSON")
    parser.add_argument("--summary", type=Path, help="Write per-seed and aggregate metrics to JSON")
    arguments = parser.parse_args()
    if arguments.runs < 1:
        parser.error("--runs must be at least 1")
    if arguments.output and arguments.summary and arguments.output.resolve() == arguments.summary.resolve():
        parser.error("--output and --summary need different paths")
    paths = [arguments.scenario]
    if arguments.suite or arguments.all_scenarios:
        paths = [DATA / f"{name}.json" for name in BENCHMARKS]
    if arguments.all_scenarios:
        paths.append(DATA / "workday.json")
    reports = []
    summaries = []
    for path in paths:
        scenario = load_scenario(path)
        first_seed = scenario.seed if arguments.seed is None else arguments.seed
        totals = {strategy: [] for strategy in STRATEGIES}
        summary_runs = []
        for seed in range(first_seed, first_seed + arguments.runs):
            runs = compare_strategies(scenario, seed)
            print(f"{scenario.name} (seed {seed})")
            for strategy, run in runs.items():
                final = run.final
                totals[strategy].append(final)
                served = f"{final.served}/{final.served + final.missed} served, " if scenario.demand else ""
                makespan = f"{run.makespan} min" if run.makespan is not None else "incomplete"
                print(f"  {strategy:9} {served}{final.distance:.2f} km, {final.shortage} short, makespan {makespan}")
                if run.readiness:
                    summary = ", ".join(
                        f'{row["period"]} {sum(row["deficits"].values())}' for row in run.readiness
                    )
                    print(f"            Opening stock shortfalls: {summary}")
            if arguments.output:
                reports.append(benchmark_report(scenario, seed, runs))
            if arguments.summary:
                summary_runs.append({
                    "seed": seed,
                    "strategies": {strategy: run.results() for strategy, run in runs.items()},
                })
        if arguments.summary:
            summaries.append(benchmark_summary(scenario, summary_runs))
        if arguments.runs > 1:
            print(f"{scenario.name}: average over {arguments.runs} runs")
            for strategy, snapshots in totals.items():
                service = f"{mean(snapshot.service_rate for snapshot in snapshots):.1%} served, " if scenario.demand else ""
                distance = mean(snapshot.distance for snapshot in snapshots)
                print(f"  {strategy:9} {service}{distance:.2f} km")
    if arguments.output:
        arguments.output.write_text(json.dumps(reports, indent=2) + "\n", encoding="utf-8")
    if arguments.summary:
        arguments.summary.write_text(json.dumps(summaries, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
