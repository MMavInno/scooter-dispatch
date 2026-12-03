# Scooter Dispatch

<img src="docs/images/app-icon-black.webp" alt="Scooter Dispatch icon" width="96" align="left">
A dispatcher dashboard for shared scooters. Pick a benchmark from the start
menu, watch the vans rebalance a 3D city, close roads while they drive, and
compare Greedy and Simulated Annealing on the same inputs. Every shared
benchmark route is checked by the shared benchmark's own evaluator.

<br clear="left">

**[Open live demo](https://mmavinno.github.io/scooter-dispatch/)** · [Try the offline replay](#try-the-offline-replay) · [Run locally](#local-setup) · [Benchmark results](#measured-benchmark-results) · [Team MMMDS](#team-mmmds)

![The workday city in the morning: vans on their routes, scooters parked at each district and the dispatch rail on the right](docs/images/dispatch-day.jpg)

**What you see on the map**

- **Scooters.** Each district's plaza holds one small scooter for every
  scooter in stock, in parking rows. The label **7 / 29** reads 7 available
  against a target of 29; red means a shortage, green on target, blue a
  surplus. In the workday, customers ride scooters along the roads between
  districts, each marked by a small blue light.
- **Vans.** Numbered badges follow the vans. The bar under a badge fills with
  the scooters on board (up to 10). Dashed lines are planned routes and fading
  trails are the roads just driven.
- **The city.** Buildings follow the districts: towers by the business
  centre, houses by housing, warehouses by the depot, a park with a pond and
  fountain, a hospital and a stadium. Lighting follows the simulation clock,
  and windows and street lamps light up at night. Drag to orbit, use the
  buttons to zoom, and double-click to reset the view.

| Start menu | Night | Shared benchmark, hard |
|---|---|---|
| ![Benchmark menu](docs/images/benchmark-menu.jpg) | ![The city at night](docs/images/dispatch-night.jpg) | ![A 64-node shared case](docs/images/shared-hard.jpg) |

## Run the full app on Windows

1. Install Python 3.12 or 3.13.
2. On the repository's main page, choose **Code → Download ZIP**. If you
   already have a local Git clone, run `git pull` in it.
3. If you downloaded a ZIP, extract it first. Open the local project folder
   in File Explorer and double-click `run.bat` next to `app.py`.
4. Keep the console open while using the dashboard. If a browser tab does not
   open automatically, open the **Local URL** printed in the console.

The launcher creates `.venv` and installs the Python dependencies on the first
run. The full app supports manual closures, custom benchmark inputs, and
result downloads.

## Try the offline replay

Download [the browser replay](docs/index.html) using **Download raw file** on
GitHub, then open the HTML file in a browser and choose a benchmark from the
start menu. The replay works offline and includes every case in the menu.

## How to use the dashboard

### 0. Choose a benchmark

The start menu switches between two sources. **Shared benchmark** holds the
cases every team is graded on: one case for each difficulty and period, plus
the nine control cases. **Our benchmarks** holds harder stress tests we built
in the same format (**Stress**) and the full-day city (**Classic**). Each row
shows the case's size: nodes, vans, scooters to move and road closures. Select **Benchmarks** in the header to return
to the menu. For shared-format cases, the side panel shows what the shared
evaluator measured for our planners and for the shared greedy baseline.

### 1. Read the dispatch plan

Open **Dispatch** to follow the Simulated Annealing plan. Select a van in
**Fleet tracking** or on the map to highlight its routes and next delivery.
**Fleet & deliveries** shows the pickup and drop-off instructions. A label
such as **15 / 41** shows 15 scooters available against a target of 41.
Select a district to see its delivery details below the playback controls.

Use the slider or jump to **Morning**, **Daytime**, **Evening**, or **Night**.
Dashed lines show planned routes. Fading trails follow the roads the vans
just traveled.

### 2. Simulate a road closure

In the Streamlit app, move the clock to **07:04** in **Workday**, choose
**North Housing ↔ Rail Station**, and select **Block road**. The closed road
turns red and the dispatch plan updates at the selected time. A van already on
the road clears it before following the new route. To reopen the road at a
later time, move the clock and select **Reopen road**.

Select **Replay 07:06 closure** in either version to follow a recorded detour
in the Hard benchmark. The map highlights the closed road, shows the original
and revised routes, and displays their delivery ETAs.

![The 07:06 closure replay: the closed road is striped red, Van 2 follows its detour, and the panel shows the original ETA 07:32, the detour ETA 07:46 and a 14-minute delay](docs/images/closure-replay.jpg)

<details>
<summary>Play the 07:06 detour (17 seconds)</summary>

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/closure-replay.jpg">
  <img src="docs/images/readme-closure.gif" alt="Van 2 follows its detour after the 07:06 road closure, and the delivery ETA changes from 07:32 to 07:46" width="100%">
</picture>

</details>

### 3. Compare the planners

Open **Compare planners**. Both planners use the same starting stock, vans,
traffic and incidents. Each van starts empty. On the workday scenario both
planners also use identical rental requests. The metrics under the maps
follow the slider. The summaries show the outcome of the whole run.

Expand **Route sheets** under either planner to see the ordered van stops,
pickup and drop-off quantities, road segments and actual travel times.
**Makespan** is the number of minutes from the benchmark start until the
last delivery, with **Incomplete** shown when the stock targets or queued
work remain unfinished at the end. **Total van distance** sums kilometers
driven by every van, including empty legs and detours. It is exported as
`distance_km`.

![Greedy and Simulated Annealing side by side on a shared hard case, with their final distance and makespan](docs/images/compare-planners.jpg)

## Measured benchmark results

### Shared benchmark: all 1,000 cases

Our plans are converted to the shared solution format with the exact roads
each van drove, then replayed by the shared evaluator (`benchmarks/shared/benchmark.py`).
"Their greedy" is the shared benchmark's own baseline, scored the same way.
Means cover completed cases.

| Difficulty | Cases | Annealing solved | Annealing km | Annealing makespan | Their greedy km | Their greedy makespan | Our greedy solved |
|---|---:|---:|---:|---:|---:|---:|---:|
| Easy | 331 | 331 | 15.81 | 24.0 min | 18.39 | 25.0 min | 331 |
| Medium | 330 | 330 | 62.54 | 60.1 min | 71.80 | 61.8 min | 330 |
| Hard | 330 | 330 | 196.90 | 107.6 min | 216.46 | 112.1 min | 326 |
| Control | 9 | 9 | 2.96 | 5.3 min | 2.96 | 5.3 min | 9 |

In the recorded run, Simulated Annealing solved every case and drove 14%,
13% and 9% fewer kilometres than the shared greedy on easy, medium and hard cases. The
control case `edge_closure_detour` matches the shared README exactly: 8
minutes and 4.9 km. Per-case rows are in `benchmarks/results/shared_all.csv`.

### Our stress tests

Six cases in the shared format, within the brief's limits, generated by
`tools/stress_benchmarks.py` and scored by the same evaluator.

| Case | What makes it hard | Annealing | Their greedy |
|---|---|---|---|
| Closure cascade | Seven roads close across the middle while 80 scooters cross it | Complete · 173.6 km | Complete · 122.6 km |
| Night marathon | Two vans move 150 scooters overnight; bridges close every two hours | Complete · 251.9 km · 352 min | Complete · 331.7 km · 430 min |
| One-way morning | Northbound roads take almost three times longer | 18 scooters short, valid | Rejected: deadline exceeded |
| One bridge left | One of two bridges closes at minute 15 | 33 short, valid | Rejected: deadline exceeded |
| Rush hour gridlock | 110 scooters leave a jammed centre; three closures | Complete · 115.8 km | Complete · 120.3 km |
| Two vans, far apart | Six round trips each, corner to corner | Complete · 153.5 km | Complete · 156.4 km |

### Classic city

These simulator runs use seed 26. Both planners met every stock target on
the three benchmarks in `--suite`.

| Benchmark | Greedy total van distance | Greedy makespan | Annealing total van distance | Annealing makespan |
|---|---:|---:|---:|---:|
| Easy | 3.16 km | 12 min | 3.16 km | 12 min |
| Medium | 45.68 km | 72 min | 40.37 km | 58 min |
| Hard | 92.02 km | 106 min | 71.38 km | 85 min |

On the full workday, Greedy served **801 / 944** requests and drove **304.50
km**. Simulated Annealing served **861 / 944** and drove **413.16 km**. In
this run, Annealing met the opening stock targets in all four periods.
Across seeds 26–35, Greedy averaged **84.3% served** and **373.89 km**.
Annealing averaged **90.3% served** and **368.85 km**. It met the 10:00
opening stock target in **5 of 10 runs**. Rail Station was below target in
all five misses.

## For developers

### Local setup

Use Python 3.12 or 3.13. Run the commands from the repository root.

**Windows PowerShell**

Use the [Windows launcher](#run-the-full-app-on-windows) or run these commands.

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

### Model and algorithms

- **Stock targets.** The forecast estimates the largest cumulative stock draw
  from expected rentals and returns. Each period ends with a preparation
  window for the next period. Night dispatch prepares the next morning.
  Charging is automatic in the model.
- **Roads.** A* finds the earliest arrival over the road graph. A road's
  travel time includes the traffic at the time the van passes through it.
  The heuristic uses straight-line travel at free-flow speed. New closures
  exclude the road from subsequent routing decisions. If a laden van has no
  reachable route, it waits with its cargo until a route becomes available.
- **Assignments.** Jobs carry up to ten scooters in the bundled fleet. The
  greedy assignment rule serves as the baseline and helps construct candidate
  schedules. Simulated Annealing, the course algorithm for scheduling, explores
  job order (via swap, insert and 2-opt reverse neighborhood moves) and
  preferred vans, prioritizing scheduled scooters, then distance, then
  completion time. If a load still misses the deadline, the planner tries
  swapping destinations between equal-sized loads from different origins.
  It tests up to 160 such pairs and keeps the best schedule by the same
  criteria. A* optimizes each road path for arrival time under the current
  conditions.
- **Simulation.** Rentals remove stock at departure and return it at arrival.
  Vans pick up and drop off stock only at the end of handling. Unserved
  rentals and stock shortfalls remain visible as separate metrics.

### Benchmarks and input files

```sh
python -m shared_benchmark                       # the shared cases in benchmarks/shared/cases
python -m shared_benchmark path/to/benchmarks_v2/cases --output all.csv --summary summary.json
python -m shared_benchmark benchmarks/stress     # our stress tests
python tools/stress_benchmarks.py                # regenerate the stress tests
python -m simulator --suite
python -m simulator --all-scenarios --seed 26 --runs 10 --summary benchmark-summary.json
python -m simulator --seed 26 --runs 10
python -m simulator --scenario data/hard.json --output results.json
python -m unittest discover -s tests -v
node --test tests/test_replay.mjs
```

Run `python -m simulator --scenario data/assignment_trap.json` to try the
two-depot scenario. Greedy is 8 scooters short at the 10:00 deadline. With
reassignment, the two vans meet every stock target by 09:59 and drive
3.00 km in total.

Shared benchmark cases (format version 2) load directly: roads are directed,
with a length and a travel time per period, and closures shut both
directions. The simulator steps in quarter minutes for these cases and
rounds each road up, so a submitted path never runs ahead of the evaluator's
replay. Stops take one step in the simulator and none in the evaluator.

Use Node.js 22.7 or later for the replay test. The CLI and the Streamlit
**Load benchmark JSON** control accept our format and the shared format. Start with
[the fixed-target example](data/hard.json) or [the demand-based example](data/workday.json).

District coordinates are in kilometers. The roads are two-way district ID
pairs. The van speed is in km/h and the handling time is in minutes.
`start_minute` is minutes after midnight. All period, demand, traffic and
incident times are relative to the simulation start. Traffic factors of 1 or
higher scale the time spent on a road. Set an incident's `closed` field to
`false` to reopen that road. Specify `targets` for a fixed-target benchmark
or `demand` profiles for rental-driven stock targets.

Use **Download benchmark results** or `--output` to export the incident
schedule, allocations, route sheets, makespan and stock shortfalls.
Use `--summary` for a smaller JSON report with per-seed results, completion
counts, average distance, and an opening-stock breakdown by district.
Its mean makespan includes completed runs only and is null when no run
completed. Each per-seed result keeps the district deficits as scooter counts.

### Repository layout

```text
app.py              Streamlit entry point, start menu and live road controls
catalog.py          Scenarios in the start menu
scenario.py         Scenario loading, demand generation and time-dependent A*
planner.py          Stock targets, Greedy and Simulated Annealing
simulator.py        Rental and van events, benchmark CLI and reports
shared_benchmark.py Shared-format loader, solution export and evaluator runs
export_demo.py      Builds the offline replay
dashboard/          Dashboard, 3D city bundle, fonts and flat fallback map
benchmarks/shared/  Shared evaluator and the cases shown in the menu
benchmarks/stress/  Our stress tests
benchmarks/results/ Measured results
tools/city/         Source and build of the 3D city bundle
data/               Workday and classic fixed-target inputs
docs/               Generated browser replay and images
tests/              Routing, simulation, shared benchmark and replay tests
```

### Build the browser replay

```sh
python -m export_demo
```

This regenerates `docs/index.html` from the measured runs.

### Publish the browser demo

After the hackathon submission deadline, make the repository public and select
**Settings → Pages → Source → GitHub Actions**. In the **Actions** tab, run
**Publish browser demo** from `main` for the first deployment. The GitHub
Pages settings show the published URL when the deployment succeeds.

The workflow rebuilds the demo from the source and benchmark inputs after
every push to `main`. While the repository is private, Actions verifies
the build. The published demo replays the bundled scenarios and the recorded
road closure. The Streamlit app needs a Python host to run custom scenarios
and recalculate new road incidents.
[GitHub Pages publishing sources](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

### Build the 3D city

The dashboard loads `dashboard/vendor/city3d.bundle.js`, which contains
three.js, the city scene and the models. To change the scene, edit
`tools/city/src/city.js` and rebuild:

```sh
cd tools/city
npm install
npm run build
```

### References

- **A\* and Simulated Annealing** — Week 6 of Introduction to Artificial Intelligence at Innopolis University.
- **City map** — Original procedural city layout from the scenario coordinates.
- **3D models** — Kenney City Kit (Commercial, Suburban, Industrial, Roads), Car Kit, Nature Kit and Retro Urban Kit (CC0), [kenney.nl](https://kenney.nl). The hospital, stadium, fountain, ponds, rivers and scooters are drawn in code.
- **three.js** — MIT licence. **Fonts** — Geist, Geist Mono and Inter (SIL Open Font License 1.1).
- **Shared benchmark** — cases and evaluator from the benchmark team of the hackathon, in `benchmarks/shared`.

## Team MMMDS

Introduction to Artificial Intelligence Hackathon · Innopolis University

| Member | Contribution | Email |
|---|---|---|
| **Marat Mavlanov**<br>Lead Developer | Core logic, algorithms and simulator | [m.mavlanov@innopolis.university](mailto:m.mavlanov@innopolis.university) |
| **Maksim Bodulev**<br>Frontend Developer | 3D UI, slides and map optimization | [m.bodulev@innopolis.university](mailto:m.bodulev@innopolis.university) |
| **Svyatoslav Stanko**<br>Software Developer | Windows launcher and Simulated Annealing PR | [s.stanko@innopolis.university](mailto:s.stanko@innopolis.university) |
| **David Danielian**<br>Frontend Developer | Map redesign, CLI and GitHub repository | [d.danielian@innopolis.university](mailto:d.danielian@innopolis.university) |
| **Mikhail Petrunin**<br>Software Developer | Depot reassignment PR | [m.petrunin@innopolis.university](mailto:m.petrunin@innopolis.university) |
