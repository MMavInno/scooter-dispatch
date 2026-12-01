"""Display the dispatch plan and the outcome of an actual simulation."""

import plotly.graph_objects as go
import streamlit as st

from planner import Plan
from scenario import Scenario, load_scenario
from simulator import Simulation, Snapshot, compare_strategies


STATUS_COLORS = {"Дефицит": "#d64b55", "Цель достигнута": "#19856d", "Избыток": "#476aab"}
TRUCK_COLORS = ("#7359ba", "#e98b27")


def clock_time(scenario: Scenario, minute: int) -> str:
    hours, minutes = divmod(scenario.start_minute + minute, 60)
    return f"{hours % 24:02d}:{minutes:02d}"


def city_map(scenario: Scenario, snapshot: Snapshot, plan: Plan) -> go.Figure:
    """Draw the roads, planned routes and scooter stocks for the selected minute."""
    districts = scenario.city.districts
    figure = go.Figure()
    road_x, road_y = [], []
    for start, end in scenario.city.roads:
        road_x.extend((districts[start].x, districts[end].x, None))
        road_y.extend((districts[start].y, districts[end].y, None))
    figure.add_scatter(
        x=road_x, y=road_y, mode="lines", line=dict(color="#a1adbe", width=1.5),
        hoverinfo="skip", showlegend=False,
    )

    for index, truck in enumerate(scenario.trucks):
        stops = [stop for stop in plan.stops if stop.truck == truck.id]
        if not stops:
            continue
        route = [stops[0].path.nodes[0]]
        for stop in stops:
            route.extend(stop.path.nodes[1:])
        figure.add_scatter(
            x=[districts[node].x for node in route],
            y=[districts[node].y for node in route],
            mode="lines",
            name=f"Машина {truck.id}",
            line=dict(color=TRUCK_COLORS[index % len(TRUCK_COLORS)], width=4, dash=("solid", "dot")[index % 2]),
            hoverinfo="skip",
        )

    groups = {status: [] for status in STATUS_COLORS}
    for district_id, available in snapshot.inventory.items():
        target = plan.targets[district_id]
        status = "Цель достигнута"
        if available < target:
            status = "Дефицит"
        if available > target:
            status = "Избыток"
        groups[status].append(districts[district_id])

    for status, group in groups.items():
        if not group:
            continue
        labels = [
            f"{district.name}<br>{snapshot.inventory[district.id]} / {plan.targets[district.id]}"
            for district in group
        ]
        figure.add_scatter(
            x=[district.x for district in group],
            y=[district.y for district in group],
            mode="markers+text",
            name=status,
            text=labels,
            textposition="top center",
            textfont=dict(size=14),
            cliponaxis=False,
            marker=dict(size=15, color=STATUS_COLORS[status]),
            hovertemplate="%{text}<extra>%{fullData.name}</extra>",
        )

    x_values = [district.x for district in districts.values()]
    y_values = [district.y for district in districts.values()]
    figure.update_xaxes(visible=False, range=[min(x_values) - 2, max(x_values) + 2])
    figure.update_yaxes(visible=False, range=[min(y_values) - 1.1, max(y_values) + 1.7], scaleanchor="x")
    figure.update_layout(
        height=475, margin=dict(l=12, r=12, t=25, b=35), dragmode=False,
        legend=dict(orientation="h", x=0, y=-0.08),
    )
    return figure


def show_dispatch(scenario: Scenario, simulation: Simulation) -> None:
    minute = st.select_slider(
        "Время симуляции",
        options=list(range(scenario.duration + 1)),
        format_func=lambda value: clock_time(scenario, value),
        key="minute",
    )
    snapshot = simulation.snapshots[minute]
    plan_minute = max(time for time in simulation.plans if time <= minute)
    plan = simulation.plans[plan_minute]
    served, missed, cargo = st.columns(3)
    served.metric("Обслужено", snapshot.served)
    missed.metric("Отказы", snapshot.missed)
    cargo.metric("Самокатов в машинах", snapshot.on_trucks)

    map_column, stops_column = st.columns([3, 2])
    with map_column:
        st.subheader("Карта")
        st.caption("У района показаны доступный и целевой запас.")
        st.plotly_chart(city_map(scenario, snapshot, plan), config={"displayModeBar": False})

    with stops_column:
        st.subheader(f"Рекомендация на {clock_time(scenario, plan_minute)}")
        rows = []
        for stop in sorted(plan.stops, key=lambda item: (item.minute, item.truck)):
            actual_quantity = str(simulation.executed[stop]) if stop.minute <= minute else "—"
            rows.append(
                {
                    "Время": clock_time(scenario, stop.minute),
                    "Машина": stop.truck,
                    "Район": scenario.city.districts[stop.district].name,
                    "Действие": "Забрать" if stop.action == "pickup" else "Доставить",
                    "План": stop.quantity,
                    "Факт": actual_quantity,
                }
            )
        if rows:
            st.dataframe(rows, hide_index=True)
        else:
            st.info("На этот час перевозок нет.")


def show_comparison(simulations: dict[str, Simulation], seed: int) -> None:
    st.subheader("Результаты за утренний период")
    st.caption(f"Один поток синтетических заявок для обеих стратегий. Seed {seed}.")
    rows = []
    for strategy, name in (("greedy", "Жадный"), ("annealing", "Simulated Annealing")):
        final = simulations[strategy].final
        rows.append(
            {
                "Стратегия": name,
                "Обслужено": final.served,
                "Отказы": final.missed,
                "Доля обслуженных": f"{final.service_rate:.1%}",
                "Пробег, км": round(final.distance, 1),
            }
        )
    st.dataframe(rows, hide_index=True)


def main() -> None:
    st.set_page_config(page_title="Пульт диспетчера самокатов", layout="wide")
    scenario = load_scenario()
    st.title("Пульт диспетчера самокатов")
    st.caption(
        f"Утренний сценарий · {clock_time(scenario, 0)}–{clock_time(scenario, scenario.duration)} "
        f"· машин: {len(scenario.trucks)}"
    )
    if st.button("Запустить симуляцию", type="primary"):
        st.session_state["simulations"] = compare_strategies(scenario, scenario.seed)
        st.session_state["minute"] = 0

    simulations = st.session_state.get("simulations")
    if simulations is None:
        st.info("Запусти утренний сценарий, чтобы увидеть первый план перевозок.")
        return

    dispatch_tab, comparison_tab = st.tabs(["Диспетчер", "Сравнение"])
    with dispatch_tab:
        show_dispatch(scenario, simulations["annealing"])
    with comparison_tab:
        show_comparison(simulations, scenario.seed)


if __name__ == "__main__":
    main()
