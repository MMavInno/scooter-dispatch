"""Load the demonstration city and generate reproducible rental requests."""

import heapq
import json
import math
import random
from dataclasses import dataclass
from pathlib import Path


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
class RoadPath:
    nodes: tuple[str, ...]
    distance: float


class City:
    """Find and cache shortest paths between districts using A*."""

    def __init__(self, districts: list[District], roads: list[list[str]]):
        self.districts = {district.id: district for district in districts}
        self.roads = roads
        self.neighbors = {district.id: {} for district in districts}
        self.paths: dict[tuple[str, str], RoadPath] = {}
        for origin, destination in roads:
            length = self.straight_line_distance(origin, destination)
            self.neighbors[origin][destination] = length
            self.neighbors[destination][origin] = length

    def straight_line_distance(self, origin: str, destination: str) -> float:
        start = self.districts[origin]
        end = self.districts[destination]
        return math.hypot(start.x - end.x, start.y - end.y)

    def shortest_path(self, origin: str, destination: str) -> RoadPath:
        key = (origin, destination)
        if key in self.paths:
            return self.paths[key]

        frontier = [(self.straight_line_distance(origin, destination), 0.0, origin)]
        distance = {origin: 0.0}
        previous = {}
        while frontier:
            _, travelled, current = heapq.heappop(frontier)
            if travelled > distance[current]:
                continue
            if current == destination:
                nodes = [current]
                while current != origin:
                    current = previous[current]
                    nodes.append(current)
                path = RoadPath(tuple(reversed(nodes)), travelled)
                self.paths[key] = path
                return path
            for neighbor, length in self.neighbors[current].items():
                candidate = travelled + length
                if candidate < distance.get(neighbor, math.inf):
                    distance[neighbor] = candidate
                    previous[neighbor] = current
                    priority = candidate + self.straight_line_distance(neighbor, destination)
                    heapq.heappush(frontier, (priority, candidate, neighbor))

        raise ValueError(f"No road connects {origin} to {destination}")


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
class Scenario:
    city: City
    trucks: tuple[Truck, ...]
    demand: tuple[Demand, ...]
    start_minute: int
    duration: int
    planning_interval: int
    truck_speed: float
    service_minutes: int
    seed: int


def load_scenario(path: Path | None = None) -> Scenario:
    """Read the default scenario or a scenario supplied on the command line."""
    path = path or Path(__file__).with_name("data") / "morning.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    districts = [District(**district) for district in data.pop("districts")]
    city = City(districts, data.pop("roads"))
    trucks = tuple(Truck(**truck) for truck in data.pop("trucks"))
    demand = tuple(Demand(**profile) for profile in data.pop("demand"))
    scenario = Scenario(city, trucks, demand, **data)
    if min(scenario.duration, scenario.planning_interval, scenario.service_minutes, scenario.truck_speed) <= 0:
        raise ValueError("Duration, planning interval, service time and truck speed must be positive")
    if len(city.districts) != len(districts) or any(
        min(district.scooters, district.reserve) < 0 for district in districts
    ):
        raise ValueError("District IDs must be unique and scooter counts must be nonnegative")
    if len({truck.id for truck in trucks}) != len(trucks) or any(
        truck.capacity <= 0 or truck.location not in city.districts for truck in trucks
    ):
        raise ValueError("Trucks need unique IDs, positive capacity and an existing start district")
    for profile in demand:
        if not (0 <= profile.start < profile.end <= scenario.duration) or (
            profile.trips < 0
            or profile.duration <= 0
            or profile.origin not in city.districts
            or profile.destination not in city.districts
        ):
            raise ValueError(f"Invalid demand profile: {profile}")
    return scenario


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
