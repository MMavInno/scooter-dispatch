"""Serve the live road controls and replay both dispatch simulations."""

import json
from dataclasses import asdict, replace
from pathlib import Path

import streamlit as st

import catalog
from scenario import Incident, Scenario, parse_scenario, road_key
from shared_benchmark import evaluate, shared_evaluator, shared_greedy
from simulator import Simulation, benchmark_report, compare_strategies


FRONTEND = Path(__file__).with_name("dashboard")
COMPONENT_KEY = "dispatch_replay"
CLOSURE_SCENARIO = "classic-hard"
DEFAULT_SCENARIO = "classic-workday"


def display_length(scenario: Scenario, simulations: dict[str, Simulation], incidents: tuple[Incident, ...] = ()) -> int:
    """Fixed-target runs end shortly after the last van stops; the replay need not show idle minutes."""
    if scenario.demand or scenario.targets is None:
        return scenario.duration
    last = max((incident.minute for incident in (*scenario.incidents, *incidents)), default=0)
    for simulation in simulations.values():
        for van in simulation.vans.values():
            last = max([last, *(drive.end for drive in van.drives), *(visit.end for visit in van.visits)])
    return min(scenario.duration, last + 6 * scenario.minute_ticks)


def ride_paths(scenario: Scenario, simulations: dict[str, Simulation]) -> dict[str, list[str]]:
    """Road path for every origin and destination pair that customers ride, for drawing the trips."""
    pairs = {(ride[2], ride[3]) for simulation in simulations.values() for ride in simulation.rides}
    paths = {}
    for origin, destination in sorted(pairs):
        path = scenario.city.shortest_path(origin, destination, 0)
        paths[origin + "|" + destination] = list(path.nodes) if path else [origin, destination]
    return paths


def verified(case: dict | None, simulations: dict[str, Simulation]) -> dict | None:
    """Score both planners and the shared greedy with the shared benchmark's own evaluator."""
    if case is None:
        return None
    evaluator = shared_evaluator()
    return {
        **{strategy: evaluate(case, simulation, evaluator) for strategy, simulation in simulations.items()},
        "shared_greedy": shared_greedy(case, evaluator),
    }


def dashboard_data(
    scenario: Scenario, simulations: dict[str, Simulation], incidents: tuple[Incident, ...] = (),
) -> dict:
    """Serialize measured routes and the dispatch decisions available at each update."""
    events = sorted((*scenario.incidents, *incidents), key=lambda incident: incident.minute)
    length = display_length(scenario, simulations, incidents)
    order = list(scenario.city.districts)

    def frame(snapshot) -> dict:
        # Stock is sent as a list in district order to keep long replays small.
        return {"inventory": [snapshot.inventory[district] for district in order], "on_trucks": snapshot.on_trucks,
                "served": snapshot.served, "missed": snapshot.missed, "shortage": snapshot.shortage}
    return {
        "districts": [asdict(district) for district in scenario.city.districts.values()],
        "roads": scenario.city.roads,
        "trucks": [asdict(truck) for truck in scenario.trucks],
        "name": scenario.name,
        "start": scenario.start_minute,
        "duration": length,
        "tick": scenario.minute_ticks,
        "periods": [{**asdict(period), "end": min(period.end, length)} for period in scenario.periods if period.start < length],
        "seed": scenario.seed,
        "incidents": [asdict(incident) for incident in events if incident.minute <= length],
        "hasRentals": bool(scenario.demand),
        "runs": {
            strategy: {
                "frames": [frame(snapshot) for snapshot in simulation.snapshots[:length + 1]],
                "plans": [{"start": minute, **asdict(plan)} for minute, plan in simulation.plans.items() if minute <= length],
                "fleet": simulation.route_sheet(),
                "results": simulation.results(),
                "rides": [list(ride) for ride in simulation.rides if ride[0] <= length],
            }
            for strategy, simulation in simulations.items()
        },
        "ridePaths": ride_paths(scenario, simulations),
    }


def dashboard_markup() -> str:
    """Load the view shared by Streamlit and the standalone demo."""
    return (FRONTEND / "index.html").read_text(encoding="utf-8")


def dashboard_script() -> str:
    """Load the 3D city bundle, the flat fallback map and the replay as one frontend module."""
    names = ("vendor/fonts.js", "vendor/city3d.bundle.js", "city.js", "replay.js")
    return "\n".join((FRONTEND / name).read_text(encoding="utf-8") for name in names)


@st.cache_data
def dashboard_assets() -> tuple[str, str, str]:
    """Cache static frontend HTML, CSS, and JS across Streamlit reruns."""
    return (
        dashboard_markup(),
        (FRONTEND / "style.css").read_text(encoding="utf-8"),
        dashboard_script(),
    )


def closure_demo(scenario: Scenario, affected: Simulation) -> dict | None:
    """Compare the first affected delivery with the same run on open roads."""
    closure = next((event for event in scenario.incidents if event.closed), None)
    if closure is None:
        return None
    reference = compare_strategies(replace(scenario, incidents=()), scenario.seed)["annealing"]
    for truck, before in reference.vans.items():
        after = affected.vans[truck]
        original = next((visit for visit in before.visits
                         if visit.action == "delivery" and visit.actual and visit.end > closure.minute), None)
        detour = next((visit for visit in after.visits
                       if visit.action == "delivery" and visit.actual and visit.end > closure.minute), None)
        if original is None or detour is None or (original.district, original.actual) != (detour.district, detour.actual):
            continue
        original_roads = [[drive.origin, drive.destination] for drive in before.drives
                          if closure.minute <= drive.start < original.end]
        new_roads = [[drive.origin, drive.destination] for drive in after.drives
                     if closure.minute <= drive.start < detour.end]
        if (not any(road_key(*road) == closure.road for road in original_roads)
                or not new_roads or any(road_key(*road) == closure.road for road in new_roads)):
            continue
        return {
            "minute": closure.minute,
            "road": closure.road,
            "truck": truck,
            "destination": detour.district,
            "originalEta": original.end,
            "detourEta": detour.end,
            "originalRoads": original_roads,
            "detourRoads": new_roads,
        }
    return None


def select_closure_demo() -> None:
    st.session_state.dispatch_scenario = CLOSURE_SCENARIO
    st.session_state.jump_to_closure = True
    st.session_state.menu_open = False


def pick_scenario() -> None:
    picked = st.session_state.get(COMPONENT_KEY, {}).get("scenario_pick")
    if picked in catalog.by_id():
        st.session_state.dispatch_scenario = picked
        st.session_state.menu_open = False


def open_menu() -> None:
    st.session_state.menu_open = True


def remember_incident(scenario: Scenario) -> None:
    state = st.session_state.get(COMPONENT_KEY, {})
    event = state.get("road_event")
    if not event:
        return
    minute = event.get("minute")
    endpoints = event.get("road", [])
    closed = event.get("closed")
    if not isinstance(minute, int) or not 0 <= minute < scenario.duration or len(endpoints) != 2:
        return
    road = road_key(*endpoints)
    if road not in scenario.city.roads or not isinstance(closed, bool):
        return
    st.session_state.live_incidents[(minute, road)] = Incident(minute, road, closed)
    st.session_state.replay_position = {
        "minute": minute, "compare": bool(event.get("compare")), "road": list(road),
        "district": event.get("district"), "truck": event.get("truck"),
    }


def main() -> None:
    st.set_page_config(page_title="Scooter Dispatch", page_icon=str(FRONTEND / "icon.png"), layout="wide", initial_sidebar_state="collapsed")
    st.html("""
        <style>
        [data-testid="stMainBlockContainer"] {
            max-width: 1680px;
            padding: 3.25rem clamp(1rem, 2vw, 2rem) 2rem;
        }
        </style>
    """)
    entries = catalog.by_id()
    st.session_state.setdefault("dispatch_scenario", DEFAULT_SCENARIO)
    st.session_state.setdefault("menu_open", True)
    with st.sidebar:
        st.header("Scenario")
        uploaded = st.file_uploader("Load benchmark JSON (our format or shared v2)", type="json")
    selected = st.session_state.dispatch_scenario
    entry = entries.get(selected) or entries[DEFAULT_SCENARIO]
    case = None
    try:
        if uploaded:
            content = uploaded.getvalue()
            raw = json.loads(content)
            if isinstance(raw, dict) and raw.get("version") == 2:
                case = raw
                scenario = catalog.load_case(case)
            else:
                scenario = parse_scenario(content)
        else:
            scenario, case = catalog.load(entry)
            content = entry.id.encode()
    except (ValueError, KeyError, TypeError, IndexError, AttributeError) as error:
        st.error(f"Could not load the scenario. {error}")
        return

    if st.session_state.get("scenario_input") != content:
        st.session_state.scenario_input = content
        st.session_state.live_incidents = {}
        st.session_state.replay_position = {}

    with st.sidebar:
        if st.button("Clear manual road changes", disabled=not st.session_state.live_incidents):
            st.session_state.live_incidents = {}
            st.session_state.replay_position = {}

    incidents = tuple(st.session_state.live_incidents.values())
    simulations = compare_strategies(scenario, scenario.seed, incidents)
    data = dashboard_data(scenario, simulations, incidents)
    data["live"] = True
    data["position"] = st.session_state.replay_position
    data["catalog"] = [item.describe() for item in entries.values()]
    data["selected"] = None if uploaded else entry.id
    data["menu"] = bool(st.session_state.menu_open) and not uploaded
    data["suites"] = catalog.suite_results()
    data["verified"] = verified(case, simulations)
    if uploaded is None and entry.id == CLOSURE_SCENARIO and not incidents:
        data["closureDemo"] = closure_demo(scenario, simulations["annealing"])
    data["closureAvailable"] = uploaded is None and (entry.id != CLOSURE_SCENARIO or bool(data.get("closureDemo")))
    if st.session_state.pop("jump_to_closure", False) and (demo := data.get("closureDemo")):
        data["position"] = {"minute": demo["minute"], "truck": demo["truck"], "play": True}
    report = benchmark_report(scenario, scenario.seed, simulations, incidents)
    st.sidebar.download_button(
        "Download benchmark results",
        data=json.dumps(report, indent=2),
        file_name="dispatch-results.json",
        mime="application/json",
        on_click="ignore",
    )
    html, css, js = dashboard_assets()
    dashboard = st.components.v2.component(
        "scooter_dispatch",
        html=html,
        css=css,
        js=js,
    )
    dashboard(
        data=data,
        key=COMPONENT_KEY,
        on_road_event_change=lambda: remember_incident(scenario),
        on_closure_demo_change=select_closure_demo,
        on_scenario_pick_change=pick_scenario,
        on_open_menu_change=open_menu,
    )


if __name__ == "__main__":
    main()
