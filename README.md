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

- **Dispatch** shows the recommended Simulated Annealing plan. Each district
  shows available scooters and its target. The numbered truck markers follow
  the planned roads. The fleet cards show the current truck load, where the
  truck is headed, and the scheduled or completed deliveries.
- **Play** runs the replay. Drag the timeline to inspect a moment, or select
  **Reset** to return to the start.
- **Compare planners** shows both runs side by side at the same time. The
  end-of-run summaries show the share of requests served and total truck
  distance. The figures under each map show results up to the selected time.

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

Pass `--scenario` to use another scenario JSON file. The simulator calculates
the share of requests served and total truck distance for each run.

The simulation runs in Python. Its recorded events and stock snapshots are
sent to the browser once. The browser handles the timeline and interpolates
truck positions along the planned road segments between recorded events.
