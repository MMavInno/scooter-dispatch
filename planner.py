"""Find redistribution jobs and schedule them on the fleet."""

import math
import random
from dataclasses import dataclass

from scenario import RoadPath, Scenario, Truck


DELIVERY_WAIT_WEIGHT = 0.06
DEFERRED_SCOOTER_PENALTY = 12


@dataclass(frozen=True)
class Transfer:
    origin: str
    destination: str
    quantity: int


@dataclass(frozen=True)
class Stop:
    truck: str
    district: str
    minute: int
    action: str
    quantity: int
    path: RoadPath
    departure: int
    arrival: int


@dataclass(frozen=True)
class Plan:
    targets: dict[str, int]
    stops: tuple[Stop, ...]
    score: float


def forecast_targets(scenario: Scenario, start: int, end: int) -> dict[str, int]:
    """Estimate the scooters needed over a planning window."""
    reserves = {
        district.id: district.reserve for district in scenario.city.districts.values()
    }
    targets = {district: float(reserve) for district, reserve in reserves.items()}
    for profile in scenario.demand:
        rate = profile.trips / (profile.end - profile.start)
        departures = max(0, min(end, profile.end) - max(start, profile.start))
        arrivals = max(
            0, min(end, profile.end + profile.duration) - max(start, profile.start + profile.duration)
        )
        targets[profile.origin] += rate * departures
        targets[profile.destination] -= rate * arrivals
    return {district: max(reserves[district], math.ceil(count)) for district, count in targets.items()}


def find_transfers(
    scenario: Scenario, inventory: dict[str, int], targets: dict[str, int], capacity: int
) -> list[Transfer]:
    """Supply the largest shortages first from the nearest district with a surplus."""
    surplus = {district: max(0, inventory[district] - target) for district, target in targets.items()}
    shortages = {
        district: target - inventory[district]
        for district, target in targets.items()
        if target > inventory[district]
    }
    transfers = []
    for destination in sorted(shortages, key=shortages.get, reverse=True):
        shortage = shortages[destination]
        while shortage and any(surplus.values()):
            origin = min(
                (district for district, count in surplus.items() if count),
                key=lambda district: scenario.city.shortest_path(district, destination).distance,
            )
            quantity = min(shortage, surplus[origin], capacity)
            transfers.append(Transfer(origin, destination, quantity))
            shortage -= quantity
            surplus[origin] -= quantity
    return transfers


def schedule_transfers(
    scenario: Scenario, trucks: tuple[Truck, ...], transfers: list[Transfer], start: int, end: int
) -> tuple[tuple[Stop, ...], float]:
    """Assign each job to the truck that can finish it first."""
    positions = {truck.id: truck.location for truck in trucks}
    ready_at = dict.fromkeys(positions, start)
    stops = []
    score = 0.0
    minutes_per_kilometer = 60 / scenario.truck_speed

    for transfer in transfers:
        delivery_path = scenario.city.shortest_path(transfer.origin, transfer.destination)
        delivery_minutes = math.ceil(delivery_path.distance * minutes_per_kilometer)
        candidates = []
        for truck in trucks:
            if truck.capacity < transfer.quantity:
                continue
            pickup_path = scenario.city.shortest_path(positions[truck.id], transfer.origin)
            pickup_minutes = math.ceil(pickup_path.distance * minutes_per_kilometer)
            pickup_at = ready_at[truck.id] + pickup_minutes + scenario.service_minutes
            delivery_at = pickup_at + delivery_minutes + scenario.service_minutes
            if delivery_at <= end:
                candidates.append((delivery_at, pickup_path.distance, truck.id, pickup_at, pickup_path))

        if not candidates:
            score += DEFERRED_SCOOTER_PENALTY * transfer.quantity
            continue

        delivery_at, _, truck_id, pickup_at, pickup_path = min(candidates)
        stops.append(
            Stop(
                truck_id, transfer.origin, pickup_at, "pickup", transfer.quantity, pickup_path,
                departure=ready_at[truck_id], arrival=pickup_at - scenario.service_minutes,
            )
        )
        stops.append(
            Stop(
                truck_id, transfer.destination, delivery_at, "delivery", transfer.quantity, delivery_path,
                departure=pickup_at, arrival=delivery_at - scenario.service_minutes,
            )
        )
        positions[truck_id] = transfer.destination
        ready_at[truck_id] = delivery_at
        delivery_delay = delivery_at - start
        score += (
            pickup_path.distance
            + delivery_path.distance
            + DELIVERY_WAIT_WEIGHT * transfer.quantity * delivery_delay
        )

    return tuple(stops), score


def build_plan(
    scenario: Scenario,
    inventory: dict[str, int],
    trucks: tuple[Truck, ...],
    minute: int,
    strategy: str,
    seed: int,
) -> Plan:
    """Build the greedy plan and optionally improve it with Simulated Annealing."""
    if strategy not in ("greedy", "annealing"):
        raise ValueError(f"Unknown strategy: {strategy}")
    end = min(minute + scenario.planning_interval, scenario.duration)
    targets = forecast_targets(scenario, minute, end)
    if not trucks:
        return Plan(targets, (), 0.0)
    order = find_transfers(scenario, inventory, targets, max(truck.capacity for truck in trucks))
    stops, score = schedule_transfers(scenario, trucks, order, minute, end)
    best_plan = Plan(targets, stops, score)
    if strategy == "greedy" or len(order) < 2:
        return best_plan

    random_source = random.Random(seed)
    temperature = 6.0
    for _ in range(160):
        left, right = random_source.sample(range(len(order)), 2)
        candidate = order.copy()
        candidate[left], candidate[right] = candidate[right], candidate[left]
        candidate_stops, candidate_score = schedule_transfers(scenario, trucks, candidate, minute, end)
        difference = candidate_score - score
        if difference <= 0 or random_source.random() < math.exp(-difference / temperature):
            order, score = candidate, candidate_score
            if score < best_plan.score:
                best_plan = Plan(targets, candidate_stops, score)
        temperature *= 0.97

    return best_plan
