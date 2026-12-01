"""Serve a client-side replay of both Python simulations."""

from dataclasses import asdict
from pathlib import Path

import streamlit as st

from scenario import Scenario, load_scenario
from simulator import compare_strategies


FRONTEND = Path(__file__).with_name("dashboard")


def dashboard_data(scenario: Scenario) -> dict:
    """Export the same rental experiment and its planned legs for each view."""
    simulations = compare_strategies(scenario, scenario.seed)
    return {
        "districts": [asdict(district) for district in scenario.city.districts.values()],
        "roads": scenario.city.roads,
        "trucks": [asdict(truck) for truck in scenario.trucks],
        "start": scenario.start_minute,
        "duration": scenario.duration,
        "interval": scenario.planning_interval,
        "seed": scenario.seed,
        "runs": {
            strategy: {
                "frames": [asdict(snapshot) for snapshot in simulation.snapshots],
                "plans": [
                    {
                        "start": minute,
                        "targets": plan.targets,
                        "stops": [
                            {
                                **asdict(stop),
                                "path": {"nodes": stop.path.nodes},
                                "actual": simulation.executed[stop],
                            }
                            for stop in plan.stops
                        ],
                    }
                    for minute, plan in simulation.plans.items()
                ],
            }
            for strategy, simulation in simulations.items()
        },
    }


def dashboard_markup() -> str:
    """Load the view shared by Streamlit and the standalone demo."""
    basemap = (FRONTEND / "basemap.svg").read_text(encoding="utf-8")
    markup = (FRONTEND / "index.html").read_text(encoding="utf-8")
    return f'<template id="city-basemap">{basemap}</template>{markup}'


def main() -> None:
    st.set_page_config(page_title="Scooter Dispatch", layout="wide")
    dashboard = st.components.v2.component(
        "scooter_dispatch",
        html=dashboard_markup(),
        css=(FRONTEND / "style.css").read_text(encoding="utf-8"),
        js=(FRONTEND / "replay.js").read_text(encoding="utf-8"),
    )
    dashboard(data=dashboard_data(load_scenario()), key="dispatch_replay")


if __name__ == "__main__":
    main()
