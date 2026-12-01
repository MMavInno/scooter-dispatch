"""Serve the live road controls and replay both dispatch simulations."""

import json
from dataclasses import asdict
from pathlib import Path

import streamlit as st

from scenario import DATA, Incident, Scenario, parse_scenario, road_key
from simulator import BENCHMARKS, Simulation, benchmark_report, compare_strategies


FRONTEND = Path(__file__).with_name("dashboard")
COMPONENT_KEY = "dispatch_replay"
SCENARIO_FILES = {"Workday": "workday", **{name.title(): name for name in BENCHMARKS}}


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
    basemap = (FRONTEND / "basemap.svg").read_text(encoding="utf-8")
    markup = (FRONTEND / "index.html").read_text(encoding="utf-8")
    return f'<template id="city-basemap">{basemap}</template>{markup}'


@st.cache_data
def dashboard_assets() -> tuple[str, str, str]:
    """Cache static frontend HTML, CSS, and JS across Streamlit reruns."""
    return (
        dashboard_markup(),
        (FRONTEND / "style.css").read_text(encoding="utf-8"),
        (FRONTEND / "replay.js").read_text(encoding="utf-8"),
    )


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
        "district": event.get("district"),
    }


def main() -> None:
    st.set_page_config(page_title="Scooter Dispatch", layout="wide")
    with st.sidebar:
        st.header("Scenario")
        selected = st.selectbox("Built-in scenario", tuple(SCENARIO_FILES))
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
    dashboard(data=data, key=COMPONENT_KEY, on_road_event_change=lambda: remember_incident(scenario))


if __name__ == "__main__":
    main()
