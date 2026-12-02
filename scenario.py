"""Load a dispatch benchmark and find time-dependent paths on its city graph."""

import heapq
import json
import math
import random
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path


DATA = Path(__file__).with_name("data")
Road = tuple[str, str]


def road_key(start: str, end: str) -> Road:
    return (start, end) if start < end else (end, start)


@dataclass(frozen=True)
class District:
    id: str
    name: str
    x: float
    y: float
    scooters: int
    reserve: int
    kind: str = "district"


@dataclass(frozen=True)
class Traffic:
    start: int
    end: int
    road: Road
    factor: float


@dataclass(frozen=True)
class Incident:
    minute: int
    road: Road
    closed: bool = True


@dataclass(frozen=True)
class RoadPath:
    nodes: tuple[str, ...]
    distance: float
    times: tuple[int, ...]

    @property
    def minutes(self) -> int:
        return sum(self.times)


class City:
    """Use A* to minimize arrival time with time-dependent road weights."""

    def __init__(
        self, districts: list[District], roads: list[list[str]], speed: float,
        traffic: tuple[Traffic, ...], lengths: dict[Road, float] | None = None,
        minutes: dict[tuple[str, str], float] | None = None,
    ):
        """Roads default to straight lines at a constant speed. Shared benchmark cases give each
        road a length and a travel time per direction instead."""
        self.districts = {district.id: district for district in districts}
        self.roads = [road_key(*road) for road in roads]
        self.speed = speed / 60
        self.neighbors = {district.id: {} for district in districts}
        self.traffic = {road: [] for road in self.roads}
        self.minutes = minutes
        for start, end in self.roads:
            length = lengths[(start, end)] if lengths else self.straight_line_distance(start, end)
            self.neighbors[start][end] = length
            self.neighbors[end][start] = length
        for period in traffic:
            self.traffic[period.road].append(period)
        for periods in self.traffic.values():
            periods.sort(key=lambda period: period.start)
            if any(left.end > right.start for left, right in zip(periods, periods[1:])):
                raise ValueError("Traffic intervals on a road cannot overlap")

    def straight_line_distance(self, origin: str, destination: str) -> float:
        start = self.districts[origin]
        end = self.districts[destination]
        return math.hypot(start.x - end.x, start.y - end.y)

    @lru_cache(maxsize=16384)
    def edge_minutes(self, origin: str, destination: str, departure: int) -> int:
        """Integrate speed across traffic boundaries, then round arrival up."""
        if self.minutes is not None:
            # Whole minutes rounded up never run ahead of the shared evaluator's replay.
            return max(1, math.ceil(self.minutes[(origin, destination)] - 1e-9))
        remaining = self.neighbors[origin][destination]
        clock = departure
        for period in self.traffic[road_key(origin, destination)]:
            if period.end <= clock:
                continue
            if clock < period.start:
                free_distance = (period.start - clock) * self.speed
                if remaining <= free_distance:
                    return max(1, math.ceil(clock + remaining / self.speed - departure - 1e-9))
                remaining -= free_distance
                clock = period.start
            speed = self.speed / period.factor
            slow_distance = (period.end - clock) * speed
            if remaining <= slow_distance:
                return max(1, math.ceil(clock + remaining / speed - departure - 1e-9))
            remaining -= slow_distance
            clock = period.end
        return max(1, math.ceil(clock + remaining / self.speed - departure - 1e-9))

    @lru_cache(maxsize=16384)
    def shortest_path(
        self, origin: str, destination: str, departure: int = 0,
        blocked: frozenset[Road] = frozenset(),
    ) -> RoadPath | None:
        frontier = [(departure + self.straight_line_distance(origin, destination) / self.speed,
                     departure, 0.0, origin)]
        best = {origin: (departure, 0.0)}
        previous = {}
        while frontier:
            _, time, distance, current = heapq.heappop(frontier)
            if (time, distance) != best[current]:
                continue
            if current == destination:
                nodes = [current]
                times = []
                while current != origin:
                    current, minutes = previous[current]
                    nodes.append(current)
                    times.append(minutes)
                return RoadPath(tuple(reversed(nodes)), distance, tuple(reversed(times)))
            for neighbor, length in self.neighbors[current].items():
                if road_key(current, neighbor) in blocked:
                    continue
                minutes = self.edge_minutes(current, neighbor, time)
                candidate = (time + minutes, distance + length)
                if candidate < best.get(neighbor, (math.inf, math.inf)):
                    best[neighbor] = candidate
                    previous[neighbor] = (current, minutes)
                    estimate = self.straight_line_distance(neighbor, destination) / self.speed
                    heapq.heappush(frontier, (candidate[0] + estimate, *candidate, neighbor))
        return None


@dataclass(frozen=True)
class Truck:
    id: str
    location: str
    capacity: int


@dataclass(frozen=True)
class Demand:
    start: int
    end: int
    origin: str
    destination: str
    trips: int
    duration: int


@dataclass(frozen=True)
class Request:
    departure: int
    arrival: int
    origin: str
    destination: str


@dataclass(frozen=True)
class Period:
    name: str
    start: int
    end: int


@dataclass(frozen=True)
class Scenario:
    city: City
    trucks: tuple[Truck, ...]
    demand: tuple[Demand, ...]
    name: str
    start_minute: int
    duration: int
    planning_interval: int
    truck_speed: float
    service_minutes: int
    seed: int
    periods: tuple[Period, ...]
    incidents: tuple[Incident, ...]
    targets: dict[str, int] | None = None
    next_morning: bool = False
    minute_ticks: int = 1  # simulation steps per real minute; shared benchmark cases use finer steps


def load_scenario(path: Path | None = None) -> Scenario:
    """Load a complete JSON input using relative simulation minutes."""
    return parse_scenario((path or DATA / "workday.json").read_text(encoding="utf-8"))


def parse_scenario(content: str | bytes) -> Scenario:
    data = json.loads(content)
    districts = [District(**district) for district in data.pop("districts")]
    roads = data.pop("roads")
    trucks = tuple(Truck(**truck) for truck in data.pop("trucks"))
    demand = tuple(Demand(**profile) for profile in data.pop("demand", []))
    duration = data["duration"]
    periods = tuple(Period(**period) for period in data.pop("periods", [
        {"name": "Benchmark", "start": 0, "end": duration},
    ]))
    traffic = tuple(
        Traffic(entry["start"], entry["end"], road_key(*entry["road"]), entry["factor"])
        for entry in data.pop("traffic", [])
    )
    incidents = tuple(
        Incident(entry["minute"], road_key(*entry["road"]), entry.get("closed", True))
        for entry in data.pop("incidents", [])
    )
    data.setdefault("name", "Custom scenario")
    allowed_fields = {
        "name",
        "start_minute",
        "duration",
        "planning_interval",
        "truck_speed",
        "service_minutes",
        "seed",
        "targets",
        "next_morning",
        "minute_ticks",
    }
    unknown_fields = set(data) - allowed_fields
    if unknown_fields:
        raise ValueError(f"Unknown scenario fields: {', '.join(sorted(unknown_fields))}")
    if data["start_minute"] < 0:
        raise ValueError("Start minute must be nonnegative")
    if data.get("minute_ticks", 1) <= 0:
        raise ValueError("Minute ticks must be positive")
    if not 0 < duration <= 1440 or min(
        data["planning_interval"], data["service_minutes"], data["truck_speed"],
    ) <= 0:
        raise ValueError("Use a positive speed, service time and planning interval and a duration of at most 1,440 minutes")
    ids = {district.id for district in districts}
    if not districts or len(districts) != len(ids) or any(
        min(district.scooters, district.reserve) < 0 for district in districts
    ):
        raise ValueError("District IDs must be unique and stocks and reserves must be nonnegative")
    if any(len(road) != 2 or set(road) - ids or road[0] == road[1] for road in roads):
        raise ValueError("Roads must connect two different existing districts")
    road_ids = {road_key(*road) for road in roads}
    if len(roads) != len(road_ids):
        raise ValueError("Each two-way road can only be listed once")
    if any(entry.road not in road_ids or not 0 <= entry.start < entry.end <= duration
           or not math.isfinite(entry.factor) or entry.factor < 1 for entry in traffic):
        raise ValueError("Traffic must reference a road and use a slowdown factor of at least one")
    if any(incident.road not in road_ids or not 0 <= incident.minute < duration
           or not isinstance(incident.closed, bool) for incident in incidents):
        raise ValueError("Road incidents must reference an existing road and a minute within the run")
    if (not periods or periods[0].start != 0 or periods[-1].end != duration
            or any(period.start >= period.end for period in periods)
            or any(left.end != right.start for left, right in zip(periods, periods[1:]))):
        raise ValueError("Periods must cover the entire run without gaps or overlaps")
    if len({truck.id for truck in trucks}) != len(trucks) or not trucks or any(
        truck.capacity <= 0 or truck.location not in ids for truck in trucks
    ):
        raise ValueError("Trucks need unique IDs, positive capacity and an existing start district")
    for profile in demand:
        if (not 0 <= profile.start < profile.end <= duration or profile.trips < 0
                or profile.duration <= 0 or {profile.origin, profile.destination} - ids):
            raise ValueError(f"Invalid demand profile: {profile}")
    targets = data.get("targets")
    if targets is not None and (targets.keys() != ids or min(targets.values()) < 0):
        raise ValueError("Fixed targets must give a nonnegative stock for every district")
    city = City(districts, roads, data["truck_speed"], traffic)
    return Scenario(city, trucks, demand, periods=periods, incidents=incidents, **data)


def generate_requests(scenario: Scenario, seed: int) -> list[Request]:
    """Sample exact departure times from a demand profile."""
    random_source = random.Random(seed)
    requests = []
    for profile in scenario.demand:
        for _ in range(profile.trips):
            departure = random_source.randrange(profile.start, profile.end)
            requests.append(
                Request(departure, departure + profile.duration, profile.origin, profile.destination)
            )
    return sorted(requests, key=lambda request: request.departure)
