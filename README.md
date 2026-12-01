# Scooter Dispatch

Scooter Dispatch rebalances a shared scooter fleet during the morning peak
from 07:00 to 10:00 in a simulated city with seven districts, a service depot,
and two trucks. The dashboard shows scooter shortages, planned routes, and the
effect of deliveries on available stock.

## Run locally

Use Python 3.12 or 3.13. Run the commands from the repository root.

### Windows PowerShell

```powershell
python -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements.txt
& .\.venv\Scripts\python.exe -m streamlit run app.py
```

### macOS and Linux

```sh
python3 -m venv .venv
./.venv/bin/python -m pip install -r requirements.txt
./.venv/bin/python -m streamlit run app.py
```

## Use the dashboard

- **Dispatch** is the operator's view of the recommended Simulated Annealing
  plan. Start with **Next delivery**, then use the fleet cards to see the
  truck's current road, load, destination, and other assigned deliveries.
- The map uses icons for district types and color for stock status. Each
  stock label shows available scooters and the forecast target. Dashes
  show the current plan. A fading trail shows the roads driven in the last
  eight simulated minutes. The arrow shows the truck's position and direction.
  Select a district to see its stock and the deliveries in the current plan.
  The map draws on deck.gl's [TripsLayer](https://deck.gl/docs/api-reference/geo-layers/trips-layer)
  and works offline with the built-in scenario.
- The illustrated city backdrop uses the visual hierarchy of a light
  basemap, inspired by [CARTO](https://docs.carto.com/carto-user-manual/maps/basemaps)
  and the [Mapbox map design guide](https://www.mapbox.com/insights/map-design-process).
  Buildings, local streets, parks, and the river provide context for the
  fictional city. Only the roads identified in the legend as **Routing road**
  are used by the planners.
- **Play** runs the replay. Drag the timeline to inspect a moment, or select
  **Reset** to return to the start.
- **Compare planners** shows both runs side by side at the same time. The
  morning peak benchmark reports the share of requests served and total
  truck distance. The figures under each map show results up to the selected time.

## How the planner works

1. **Forecast.** Estimate departures and returns in the next hour. The stock
   target includes the expected net demand and the district reserve.
2. **Rebalance.** Prioritize the largest shortages and find the nearest district
   with a surplus. Limit each transfer to a truck's capacity.
3. **Route.** A* uses straight-line distance as a heuristic to find paths
   through the road network. The greedy planner assigns each job to the truck
   that can complete it earliest.
4. **Improve.** Simulated Annealing tries different job orders and recomputes
   the truck assignments. The score combines distance, delivery delay
   weighted by load, and a penalty for scooters that cannot be delivered
   within the planning window.
5. **Replay.** Execute rentals and truck stops on one clock. Scooters become
   available after rental return or unloading. A request is missed when the
   origin has no available scooters at departure.

The A* and Simulated Annealing implementations draw on Week 6 of Introduction
to Artificial Intelligence at Innopolis University.

## Reproduce the experiment

The scenario is in `data/morning.json`. Coordinates are in kilometers and
event times are in minutes from the start. The demand profile gives the
expected number of trips for each origin, destination, and time window. The
generator samples departure times with a fixed seed. Both planners replay the
same synthetic requests from the same initial stock and fleet positions.

Run the following with your virtual environment's Python:

```sh
python -m unittest discover -s tests -v
python -m simulator --seed 26 --runs 10
```

The browser's movement and distance calculation can also be tested with
`node --test tests/test_replay.mjs` on Node.js 22.7 or later.

Pass `--scenario` to use another scenario JSON file. The simulator calculates
the share of requests served and total truck distance for each run.

The simulation runs in Python. Its recorded events and stock snapshots are
sent to the browser once. The replay uses the same road segments to interpolate
truck positions and calculate distance traveled. The clock displays seconds
to make changes within a minute visible while scrubbing.
