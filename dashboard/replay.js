const TRUCK_COLORS = ["#6cdeee", "#ffcb78", "#e4adff", "#b8ec86"];
const DISTRICT_COLORS = {shortage: "#ff9a9f", target: "#79deb9", surplus: "#b7caff"};
const MAP_WIDTH = 760;
const MAP_HEIGHT = 405;
const PLAYBACK_RATE = 6;

function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
}

function svg(tag, attributes = {}) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
}

function positionAlong(path, districts, progress) {
    const points = path.nodes.map(id => districts[id]);
    let remaining = progress * path.distance;
    for (let index = 1; index < points.length; index += 1) {
        const from = points[index - 1];
        const to = points[index];
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        if (length && remaining < length) {
            const part = remaining / length;
            return {x: from.x + part * (to.x - from.x), y: from.y + part * (to.y - from.y)};
        }
        remaining -= length;
    }
    return points.at(-1);
}

function truckAt(truck, stops, districts, minute) {
    const completed = stops.findLast(stop => stop.minute <= minute);
    const next = stops.find(stop => stop.minute > minute);
    const cargo = completed?.action === "pickup" ? completed.actual : 0;
    const lastDistrict = districts[completed?.district ?? truck.location];
    if (!next || minute < next.departure) {
        return {position: lastDistrict, cargo, status: "Parked at " + lastDistrict.name};
    }

    const destination = districts[next.district];
    if (minute >= next.arrival) {
        const activity = next.action === "pickup" ? "Loading" : "Unloading";
        return {position: destination, cargo, status: activity + " at " + destination.name};
    }
    const progress = (minute - next.departure) / (next.arrival - next.departure);
    return {
        position: positionAlong(next.path, districts, progress),
        cargo,
        status: "Driving to " + destination.name,
        activePath: next.path.nodes,
    };
}

function createMap(host, data, districts, label) {
    const drawing = svg("svg", {viewBox: "0 0 760 405", role: "img", "aria-label": label});
    const values = Object.values(districts);
    const xMin = Math.min(...values.map(district => district.x));
    const xMax = Math.max(...values.map(district => district.x));
    const yMin = Math.min(...values.map(district => district.y));
    const yMax = Math.max(...values.map(district => district.y));
    const scale = Math.min((MAP_WIDTH - 164) / Math.max(1, xMax - xMin), (MAP_HEIGHT - 116) / Math.max(1, yMax - yMin));
    const project = point => [
        MAP_WIDTH / 2 + (point.x - (xMin + xMax) / 2) * scale,
        MAP_HEIGHT / 2 - (point.y - (yMin + yMax) / 2) * scale,
    ];
    const line = nodes => nodes.map(id => project(districts[id]).join(",")).join(" ");

    for (const [origin, destination] of data.roads) {
        drawing.append(svg("polyline", {points: line([origin, destination]), class: "road"}));
    }

    const routes = data.trucks.map(truck => {
        const planned = svg("polyline", {class: "route planned-route", stroke: truck.color});
        const active = svg("polyline", {class: "route active-route", stroke: truck.color});
        drawing.append(planned, active);
        return {planned, active};
    });

    const districtMarks = values.map(district => {
        const mark = svg("g", {transform: "translate(" + project(district).join(" ") + ")"});
        const title = svg("title");
        const ring = svg("circle", {r: 17, "fill-opacity": .13});
        const dot = svg("circle", {r: 5.5});
        const balance = svg("rect", {x: -30, y: 13, width: 60, height: 24, rx: 5});
        const name = svg("text", {class: "district-name", y: -24});
        const stock = svg("text", {class: "stock", y: 30});
        name.textContent = district.name;
        mark.append(title, ring, dot, balance, name, stock);
        drawing.append(mark);
        return {district, title, ring, dot, balance, stock};
    });

    const truckMarks = data.trucks.map(truck => {
        const marker = svg("g", {"data-truck": truck.id});
        const title = svg("title");
        const circle = svg("circle", {r: 14.5, fill: truck.color, stroke: "#122734", "stroke-width": 2.5});
        const number = svg("text", {class: "truck-id", y: 6});
        number.textContent = truck.id;
        marker.append(title, circle, number);
        drawing.append(marker);
        return {marker, title};
    });
    host.replaceChildren(drawing);

    let lastPlan;
    let lastFrame;
    return ({frame, plan, trucks}) => {
        if (plan !== lastPlan) {
            data.trucks.forEach((truck, index) => {
                const stops = plan.stops.filter(stop => stop.truck === truck.id);
                const nodes = stops.flatMap((stop, leg) => leg ? stop.path.nodes.slice(1) : stop.path.nodes);
                routes[index].planned.setAttribute("points", line(nodes));
            });
        }
        if (frame !== lastFrame || plan !== lastPlan) {
            for (const mark of districtMarks) {
                const stock = frame.inventory[mark.district.id];
                const target = plan.targets[mark.district.id];
                const status = stock < target ? "shortage" : stock > target ? "surplus" : "target";
                for (const shape of [mark.ring, mark.dot, mark.balance]) {
                    shape.setAttribute("fill", DISTRICT_COLORS[status]);
                }
                mark.stock.textContent = stock + " / " + target;
                mark.title.textContent = mark.district.name + ": " + stock + " available, target " + target;
            }
        }

        trucks.forEach((state, index) => {
            const [x, y] = project(state.position);
            const nearby = trucks.filter(other => Math.hypot(other.position.x - state.position.x, other.position.y - state.position.y) < .18);
            const offset = (nearby.indexOf(state) - (nearby.length - 1) / 2) * 28;
            truckMarks[index].marker.setAttribute("transform", "translate(" + (x + offset) + " " + y + ")");
            truckMarks[index].title.textContent = "Truck " + data.trucks[index].id + ": " + state.status;
            routes[index].active.setAttribute("points", line(state.activePath ?? []));
        });
        lastPlan = plan;
        lastFrame = frame;
    };
}

function prepareRun(run, trucks) {
    const stops = run.plans.flatMap(plan => plan.stops);
    const routes = Object.fromEntries(trucks.map(truck => [truck.id, stops.filter(stop => stop.truck === truck.id)]));
    return {...run, routes, stops};
}

function distanceAt(stops, minute) {
    return stops.reduce((distance, stop) => {
        if (minute >= stop.arrival) return distance + stop.path.distance;
        if (minute <= stop.departure) return distance;
        return distance + stop.path.distance * (minute - stop.departure) / (stop.arrival - stop.departure);
    }, 0);
}

function renderFleet(host, plan, trucks, truckStates, districts, minute, clock) {
    const cards = trucks.map((truck, index) => {
        const state = truckStates[index];
        const card = element("article", "truck-card");
        const header = element("header", "truck-header");
        const number = element("span", "truck-number", truck.id);
        number.style.backgroundColor = truck.color;
        number.setAttribute("aria-hidden", "true");
        const description = element("div");
        description.append(element("h3", "", "Truck " + truck.id), element("p", "truck-status", state.status));
        header.append(number, description, element("span", "truck-cargo", state.cargo + " / " + truck.capacity + " loaded"));
        card.append(header);

        const stops = plan.stops.filter(stop => stop.truck === truck.id);
        if (!stops.length) {
            card.append(element("p", "no-transfers", "No deliveries in this plan."));
            return card;
        }

        const transfers = element("ul", "transfer-list");
        for (let index = 0; index < stops.length; index += 2) {
            const pickup = stops[index];
            const delivery = stops[index + 1];
            const row = element("li", "transfer");
            row.append(element("p", "transfer-route", districts[pickup.district].name + " → " + districts[delivery.district].name));
            let detail = pickup.quantity + " scooters planned · due " + clock(delivery.minute);
            if (minute >= delivery.minute) {
                detail = delivery.actual + " of " + pickup.quantity + " delivered · " + clock(delivery.minute);
            } else if (minute >= pickup.minute) {
                detail = pickup.actual + " on board · due " + clock(delivery.minute);
            }
            if (minute >= pickup.departure && minute < delivery.minute) row.dataset.state = "active";
            row.append(element("p", "transfer-details", detail));
            transfers.append(row);
        }
        card.append(transfers);
        return card;
    });
    host.replaceChildren(...cards);
}

export default function renderDashboard({parentElement, data}) {
    const byId = id => parentElement.querySelector("#" + id);
    const set = (id, value) => {
        const node = byId(id);
        const text = String(value);
        if (node.textContent !== text) node.textContent = text;
    };
    const clock = minute => {
        const total = data.start + Math.floor(minute);
        return String(Math.floor(total / 60) % 24).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
    };
    const districts = Object.fromEntries(data.districts.map(district => [district.id, district]));
    const trucks = data.trucks.map((truck, index) => ({...truck, color: TRUCK_COLORS[index % TRUCK_COLORS.length]}));
    const mapData = {...data, trucks};
    const views = {
        dispatch: createMap(byId("dispatch-map"), mapData, districts, "Recommended dispatch map"),
        greedy: createMap(byId("greedy-map"), mapData, districts, "Greedy planner map"),
        annealing: createMap(byId("annealing-map"), mapData, districts, "Simulated Annealing map"),
    };
    const runs = Object.fromEntries(Object.entries(data.runs).map(([name, run]) => [name, prepareRun(run, trucks)]));
    const timeline = byId("timeline-input");
    const playButton = byId("play-button");
    const controller = new AbortController();
    const listen = (id, event, handler) => byId(id).addEventListener(event, handler, {signal: controller.signal});

    let minute = 0;
    let compare = false;
    let playback = null;
    let previousAnimationTime;
    let lastFleetMinute = -1;

    timeline.max = data.duration;
    set("scenario-period", "Morning peak simulation · " + clock(0) + "–" + clock(data.duration));
    const ticks = runs.annealing.plans.map(plan => plan.start).concat(data.duration);
    byId("time-ticks").replaceChildren(...ticks.map(tick => element("span", "", clock(tick))));

    function showResults() {
        const greedy = runs.greedy.frames.at(-1);
        const annealing = runs.annealing.frames.at(-1);
        const total = greedy.served + greedy.missed;
        set("comparison-context", "Both planners replay the same " + total + " rental requests (seed " + data.seed + "). The timeline controls both maps.");
        for (const [strategy, result] of [["greedy", greedy], ["annealing", annealing]]) {
            const share = total ? (100 * result.served / total).toFixed(1) : "0.0";
            set(strategy + "-final", "By " + clock(data.duration) + " · " + result.served + "/" + total + " served (" + share + "%) · " + result.distance.toFixed(1) + " km");
        }
        const servedDifference = annealing.served - greedy.served;
        const distanceDifference = annealing.distance - greedy.distance;
        const comparison = servedDifference ? Math.abs(servedDifference) + (servedDifference > 0 ? " more requests" : " fewer requests") : "the same number of requests";
        const distance = Math.abs(distanceDifference) < .05 ? "drove the same distance" : "drove " + Math.abs(distanceDifference).toFixed(1) + " km " + (distanceDifference > 0 ? "farther" : "less");
        set("comparison-outcome", "By the end, Simulated Annealing served " + comparison + " and " + distance + ".");
    }

    function stateAt(run) {
        return {
            frame: run.frames[Math.floor(minute)],
            plan: run.plans.findLast(plan => plan.start <= minute),
            trucks: trucks.map(truck => truckAt(truck, run.routes[truck.id], districts, minute)),
        };
    }

    function render() {
        timeline.value = minute;
        timeline.setAttribute("aria-valuetext", clock(minute));
        set("clock", clock(minute));
        if (compare) {
            for (const name of ["greedy", "annealing"]) {
                const state = stateAt(runs[name]);
                views[name](state);
                set(name + "-served", state.frame.served + " / " + (state.frame.served + state.frame.missed));
                set(name + "-missed", state.frame.missed);
                set(name + "-distance", distanceAt(runs[name].stops, minute).toFixed(1) + " km");
            }
        } else {
            const state = stateAt(runs.annealing);
            views.dispatch(state);
            if (lastFleetMinute !== Math.floor(minute)) {
                const end = Math.min(state.plan.start + data.interval, data.duration);
                set("plan-period", "Dispatch plan · " + clock(state.plan.start) + "–" + clock(end));
                set("dispatch-served", state.frame.served);
                set("dispatch-missed", state.frame.missed);
                set("dispatch-cargo", state.frame.on_trucks);
                renderFleet(byId("fleet"), state.plan, trucks, state.trucks, districts, minute, clock);
                lastFleetMinute = Math.floor(minute);
            }
        }
    }

    function pause() {
        if (playback !== null) cancelAnimationFrame(playback);
        playback = null;
        previousAnimationTime = undefined;
        playButton.textContent = minute === data.duration ? "Replay" : "Play";
    }

    function advance(now) {
        if (previousAnimationTime !== undefined) {
            minute = Math.min(data.duration, minute + (now - previousAnimationTime) * PLAYBACK_RATE / 1000);
        }
        previousAnimationTime = now;
        render();
        if (minute === data.duration) pause();
        else playback = requestAnimationFrame(advance);
    }

    function switchView(showComparison) {
        compare = showComparison;
        byId("dispatch-view").hidden = compare;
        byId("comparison-view").hidden = !compare;
        byId("dispatch-button").setAttribute("aria-pressed", String(!compare));
        byId("compare-button").setAttribute("aria-pressed", String(compare));
        render();
    }

    listen("timeline-input", "input", event => {
        minute = Number(event.target.value);
        pause();
        render();
    });
    listen("play-button", "click", () => {
        if (playback !== null) {
            pause();
            return;
        }
        if (minute === data.duration) minute = 0;
        playButton.textContent = "Pause";
        playback = requestAnimationFrame(advance);
    });
    listen("reset-button", "click", () => {
        minute = 0;
        pause();
        render();
    });
    listen("dispatch-button", "click", () => switchView(false));
    listen("compare-button", "click", () => switchView(true));

    showResults();
    switchView(false);
    return () => {
        controller.abort();
        if (playback !== null) cancelAnimationFrame(playback);
    };
}
