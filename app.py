"""Serve the live road controls and replay both dispatch simulations."""

import json
from dataclasses import asdict, replace
from pathlib import Path

import streamlit as st

from scenario import DATA, Incident, Scenario, parse_scenario, road_key
from simulator import BENCHMARKS, Simulation, benchmark_report, compare_strategies


FRONTEND = Path(__file__).with_name("dashboard")
COMPONENT_KEY = "dispatch_replay"
SCENARIO_FILES = {"Workday": "workday", **{name.title(): name for name in BENCHMARKS}}
CLOSURE_SCENARIO = "Hard"


def dashboard_data(
    scenario: Scenario, simulations: dict[str, Simulation], incidents: tuple[Incident, ...] = (),
) -> dict:
    """Serialize measured routes and the dispatch decisions available at each update."""
    events = sorted((*scenario.incidents, *incidents), key=lambda incident: incident.minute)
    return {
        "districts": [asdict(district) for district in scenario.city.districts.values()],
        "roads": scenario.city.roads,
        "trucks": [asdict(truck) for truck in scenario.trucks],
        "name": scenario.name,
        "start": scenario.start_minute,
        "duration": scenario.duration,
        "periods": [asdict(period) for period in scenario.periods],
        "seed": scenario.seed,
        "incidents": [asdict(incident) for incident in events],
        "hasRentals": bool(scenario.demand),
        "runs": {
            strategy: {
                "frames": [asdict(snapshot) for snapshot in simulation.snapshots],
                "plans": [{"start": minute, **asdict(plan)} for minute, plan in simulation.plans.items()],
                "fleet": simulation.route_sheet(),
                "results": simulation.results(),
            }
            for strategy, simulation in simulations.items()
        },
    }


def dashboard_markup() -> str:
    """Load the view shared by Streamlit and the standalone demo."""
    return (FRONTEND / "index.html").read_text(encoding="utf-8")


def dashboard_script() -> str:
    """Load the 3D city bundle, the flat fallback map and the replay as one frontend module."""
    names = ("vendor/fonts.js", "vendor/city3d.bundle.js", "city.js", "replay.js")
    return "\n".join((FRONTEND / name).read_text(encoding="utf-8") for name in names)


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
    with st.sidebar:
        st.header("Scenario")
        selected = st.selectbox("Built-in scenario", tuple(SCENARIO_FILES), key="dispatch_scenario")
        uploaded = st.file_uploader("Load benchmark JSON", type="json")
    content = uploaded.getvalue() if uploaded else (DATA / f"{SCENARIO_FILES[selected]}.json").read_bytes()
    try:
        scenario = parse_scenario(content)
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
    if uploaded is None and selected == CLOSURE_SCENARIO and not incidents:
        data["closureDemo"] = closure_demo(scenario, simulations["annealing"])
    data["closureAvailable"] = uploaded is None and (selected != CLOSURE_SCENARIO or bool(data.get("closureDemo")))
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
    dashboard = st.components.v2.component(
        "scooter_dispatch",
        html=dashboard_markup(),
        css=(FRONTEND / "style.css").read_text(encoding="utf-8"),
        js=dashboard_script(),
    )
    dashboard(
        data=data,
        key=COMPONENT_KEY,
        on_road_event_change=lambda: remember_incident(scenario),
        on_closure_demo_change=select_closure_demo,
    )


if __name__ == "__main__":
    main()
