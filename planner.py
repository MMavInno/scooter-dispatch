"""Turn a district stock target into capacity-constrained van assignments."""

import math
import random
from dataclasses import dataclass, replace
from itertools import combinations
from typing import Literal

from scenario import Road, RoadPath, Scenario, Truck


SEARCH_STEPS = 160
Action = Literal["pickup", "delivery"]
Strategy = Literal["greedy", "annealing"]


@dataclass(frozen=True)
class Transfer:
    origin: str
    destination: str
    quantity: int


@dataclass(frozen=True)
class Order:
    district: str
    action: Action
    quantity: int


@dataclass(frozen=True)
class Stop:
    truck: str
    order: Order
    departure: int
    arrival: int
    minute: int
    path: RoadPath


@dataclass(frozen=True)
class Plan:
    targets: dict[str, int]
    stops: tuple[Stop, ...]
    score: tuple[int, float, int]


def forecast_targets(
    scenario: Scenario, start: int, end: int, opening: dict[str, int] | None = None,
) -> dict[str, int]:
    """Keep enough stock for the expected peak cumulative demand in the window."""
    reserves = {
        district.id: district.reserve for district in scenario.city.districts.values()
    }
    rates = {district: [0.0] * (end - start + 1) for district in reserves}
    uncertainty = dict.fromkeys(reserves, 0.0)
    for profile in scenario.demand:
        rate = profile.trips / (profile.end - profile.start)
        for district, delay, change in (
            (profile.origin, 0, rate), (profile.destination, profile.duration, -rate)
        ):
            lo = max(start, profile.start + delay)
            hi = min(end, profile.end + delay)
            if lo < hi:
                rates[district][lo - start] += change
                rates[district][hi - start] -= change
                share = (hi - lo) / (profile.end - profile.start)
                uncertainty[district] += profile.trips * share * (1 - share)
    targets = {}
    for district, changes in rates.items():
        net = peak = rate = 0.0
        for change in changes[:-1]:
            rate += change
            net += rate
            peak = max(peak, net)
        targets[district] = reserves[district] + math.ceil(peak - 1e-9)
        if opening is not None:
            # Keep a buffer for uncertainty in the timing of departures and returns.
            required = opening[district] + math.ceil(max(0, net) + math.sqrt(uncertainty[district]) - 1e-9)
            targets[district] = max(targets[district], required)
    return targets


def stock_targets(scenario: Scenario, minute: int, end: int) -> dict[str, int]:
    if scenario.targets is not None:
        return scenario.targets
    period = next(period for period in scenario.periods if minute < period.end)
    opening = None
    if end == period.end < scenario.duration:
        next_period = next(period for period in scenario.periods if period.start == end)
        opening = forecast_targets(scenario, end, min(end + scenario.planning_interval, next_period.end))
    if scenario.next_morning and period.end == scenario.duration:
        morning_end = min(scenario.planning_interval, scenario.periods[0].end)
        opening = forecast_targets(scenario, 0, morning_end)
    return forecast_targets(scenario, minute, end, opening)


def find_transfers(
    scenario: Scenario, inventory: dict[str, int], targets: dict[str, int],
    capacity: int, minute: int, blocked: frozenset[Road],
) -> list[Transfer]:
    """Match the largest shortages to reachable surplus and split loads by capacity."""
    surplus = {district: max(0, inventory[district] - target) for district, target in targets.items()}
    shortages = {
        district: target - inventory[district]
        for district, target in targets.items() if target > inventory[district]
    }
    transfers = []
    for destination in sorted(shortages, key=shortages.get, reverse=True):
        options = []
        for origin, count in surplus.items():
            path = scenario.city.shortest_path(origin, destination, minute, blocked) if count else None
            if path is not None:
                options.append((path.distance, path.minutes, origin))
        shortage = shortages[destination]
        for _, _, origin in sorted(options):
            quantity = min(shortage, surplus[origin])
            while quantity:
                load = min(capacity, quantity)
                transfers.append(Transfer(origin, destination, load))
                surplus[origin] -= load
                shortage -= load
                quantity -= load
    return transfers


def plan_stop(
    scenario: Scenario, truck: str, position: str, minute: int, order: Order,
    blocked: frozenset[Road],
) -> Stop | None:
    path = scenario.city.shortest_path(position, order.district, minute, blocked)
    if path is None:
        return None
    arrival = minute + path.minutes
    return Stop(truck, order, minute, arrival, arrival + scenario.service_minutes, path)


def schedule_transfers(
    scenario: Scenario, trucks: tuple[Truck, ...], transfers: list[Transfer],
    order: list[int], preferences: dict[int, str], start: int, end: int,
    blocked: frozenset[Road],
) -> tuple[tuple[Stop, ...], tuple[int, float, int]]:
    """Schedule each pickup and delivery together so it fits the shift and van."""
    positions = {truck.id: truck.location for truck in trucks}
    ready_at = dict.fromkeys(positions, start)
    stops = []
    deferred = 0
    distance = 0.0
    for index in order:
        transfer = transfers[index]
        pickups = Order(transfer.origin, "pickup", transfer.quantity)
        deliveries = Order(transfer.destination, "delivery", transfer.quantity)
        candidates = []
        for truck in trucks:
            if truck.capacity < transfer.quantity:
                continue
            pickup = plan_stop(scenario, truck.id, positions[truck.id], ready_at[truck.id], pickups, blocked)
            if pickup is None:
                continue
            delivery = plan_stop(scenario, truck.id, transfer.origin, pickup.minute, deliveries, blocked)
            if delivery is None or delivery.minute > end:
                continue
            length = pickup.path.distance + delivery.path.distance
            candidates.append((truck.id != preferences.get(index), delivery.minute, length, truck.id, pickup, delivery))
        if not candidates:
            deferred += transfer.quantity
            continue
        _, _, length, truck_id, pickup, delivery = min(candidates)
        stops.extend((pickup, delivery))
        positions[truck_id] = transfer.destination
        ready_at[truck_id] = delivery.minute
        distance += length
    return tuple(stops), (deferred, round(distance, 6), max(ready_at.values(), default=start) - start)


def _mutate_order(order: list[int], random_source: random.Random) -> list[int]:
    candidate = order.copy()
    move = random_source.randrange(3)
    if move == 0 or len(candidate) < 3:
        left, right = random_source.sample(range(len(candidate)), 2)
        candidate[left], candidate[right] = candidate[right], candidate[left]
    elif move == 1:
        src, dst = random_source.sample(range(len(candidate)), 2)
        candidate.insert(dst, candidate.pop(src))
    else:
        left, right = sorted(random_source.sample(range(len(candidate)), 2))
        candidate[left : right + 1] = reversed(candidate[left : right + 1])
    return candidate


def build_plan(
    scenario: Scenario, inventory: dict[str, int], trucks: tuple[Truck, ...],
    minute: int, end: int, targets: dict[str, int], strategy: Strategy, seed: int,
    blocked: frozenset[Road],
) -> Plan:
    """Anneal the greedy schedule and try new depot assignments for missed loads."""
    if strategy not in ("greedy", "annealing"):
        raise ValueError(f"Unknown strategy: {strategy}")
    if not trucks:
        return Plan(targets, (), (0, 0.0, 0))
    transfers = find_transfers(scenario, inventory, targets, max(truck.capacity for truck in trucks), minute, blocked)
    order = list(range(len(transfers)))
    preferences = {}
    stops, score = schedule_transfers(scenario, trucks, transfers, order, preferences, minute, end, blocked)
    best = Plan(targets, stops, score)
    if strategy == "greedy" or not order:
        return best

    random_source = random.Random(seed)
    temperature = 6.0
    for _ in range(SEARCH_STEPS):
        candidate_order = order
        candidate_preferences = preferences.copy()
        if len(order) > 1 and random_source.random() < 0.65:
            candidate_order = _mutate_order(order, random_source)
        else:
            job = random_source.choice(order)
            candidate_preferences[job] = random_source.choice(trucks).id
        candidate_stops, candidate_score = schedule_transfers(
            scenario, trucks, transfers, candidate_order, candidate_preferences, minute, end, blocked,
        )
        if candidate_score < best.score:
            best = Plan(targets, candidate_stops, candidate_score)
        if candidate_score[0] != score[0]:
            difference = 10 * (candidate_score[0] - score[0])
        elif candidate_score[1] != score[1]:
            difference = candidate_score[1] - score[1]
        else:
            difference = (candidate_score[2] - score[2]) / 60
        if difference <= 0 or random_source.random() < math.exp(-difference / temperature):
            order, preferences, score = candidate_order, candidate_preferences, candidate_score
        temperature *= 0.97

    if best.score[0] == 0:
        return best

    # Retry missed work with a different depot-to-district assignment.
    # Exchanging equal loads preserves the totals at both ends.
    initial_order = list(range(len(transfers)))
    trials = 0
    for i, j in combinations(initial_order, 2):
        left, right = transfers[i], transfers[j]
        if (left.quantity != right.quantity or left.origin == right.origin
                or left.destination == right.destination):
            continue
        candidate = transfers.copy()
        candidate[i] = replace(left, destination=right.destination)
        candidate[j] = replace(right, destination=left.destination)
        stops, score = schedule_transfers(scenario, trucks, candidate, initial_order, {}, minute, end, blocked)
        if score < best.score:
            best = Plan(targets, stops, score)
        trials += 1
        if trials == SEARCH_STEPS:
            break
    return best
