# Scooter Dispatch

A browser dashboard for rebalancing shared scooters in a simulated city. Follow
two trucks through the 07:00–10:00 morning peak and compare two routing strategies
on the same rental requests.

## Try the demo

Open the [standalone browser demo](docs/index.html) on GitHub, choose **Download raw
file**, then open the downloaded HTML file in a browser. It contains the built-in
morning replay and works offline. For the Python simulator and local setup, see
[For developers](#for-developers).

## How to use the dashboard

### 1. Read the dispatch plan

Open **Dispatch** to follow the recommended Simulated Annealing plan. The
**Next delivery** card tells you which truck is due to arrive, where, and when.
Dashed lines show each truck's route in the current planning window. Fading
trails show where each truck has just driven. Select a district marker to see
its stock and deliveries.

A label such as **6 / 22** means **6 scooters available now / 22 scooters
targeted for the current planning window**. This district is 16 scooters below
its target. The target accounts for expected departures, expected returns, and
the reserve. The stock color shows shortage, on target, or surplus.

![Dispatch at 07:00 with North Housing's stock at six of a target of twenty-two and a delivery due at 07:12](docs/images/dispatch-start.jpg)

### 2. Follow a delivery

Select **Play** to replay the morning or drag the timeline to a specific time.
Try **07:12** with **North Housing** selected. The district details record that
Truck 2 delivered seven scooters. The stock figure also reflects any rentals
and returns that occurred before the selected time. Select **Reset** to start
again at 07:00.

![North Housing selected at 07:12 after Truck 2 delivered seven scooters](docs/images/dispatch-delivery.jpg)

### 3. Compare the planners

Open **Compare planners** to evaluate Greedy and Simulated Annealing. Both use
the same initial fleet and the same 157 requests in the built-in benchmark.
One timeline moves both maps together. The figures under each map show results
up to the selected time. The **By 10:00** summaries show the full-run results.

![Greedy and Simulated Annealing compared at 10:00 with final request and mileage totals](docs/images/compare-planners.jpg)

## For developers

### Repository layout

```text
app.py          Streamlit entry point and replay data
simulator.py    Rentals, truck events, and benchmark command
planner.py      Stock targets, greedy scheduling, and Simulated Annealing
scenario.py     Scenario loading, demand generation, and A* routing
export_demo.py  Builds the standalone browser replay
dashboard/      Shared dashboard markup, styles, JavaScript, and city map
data/           Built-in morning scenario
docs/           Generated demo and guide screenshots
tests/          Python simulation and JavaScript replay tests
```

### Local setup

The simulator uses Python 3.12 or 3.13, Streamlit, and browser-native
JavaScript and SVG. Run the commands from the repository root.

**Windows PowerShell**

```powershell
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
& .\.venv\Scripts\python.exe -m streamlit run app.py
```

**macOS and Linux**

```sh
python3 -m venv .venv
./.venv/bin/python -m pip install -r requirements.txt
./.venv/bin/python -m streamlit run app.py
```

### Planner and benchmark

The simulator estimates each district's stock target for the next hour and
matches shortages to nearby areas with surplus scooters. A* finds shortest
paths on the road graph. Greedy assigns each transfer to the truck that can
finish first. Simulated Annealing tests other task orders and scores them on
distance, time to delivery, and deferred scooters. Both strategies replay the
same requests generated from `data/morning.json`.

Run the following with the virtual environment's Python:

```sh
python -m unittest discover -s tests -v
python -m simulator --seed 26 --runs 10
```

Use `--scenario` to test a different JSON input. The JavaScript replay test
runs with `node --test tests/test_replay.mjs` on Node.js 22.7 or later.

### Build the browser demo

```sh
python -m export_demo
```

This regenerates `docs/index.html` from the dashboard sources and the Python
benchmark. Open the file directly in a browser. GitHub Pages can serve it from
the `/docs` folder on plans that support Pages for this repository's visibility.
[GitHub Pages publishing sources](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

### References

- **A\* and Simulated Annealing** — Week 6 of Introduction to Artificial Intelligence at Innopolis University.
- **City map** — Original schematic artwork informed by [CARTO Basemaps](https://docs.carto.com/carto-user-manual/maps/basemaps) and the [Mapbox map design guide](https://www.mapbox.com/insights/map-design-process).
