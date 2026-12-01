const TRUCK_COLORS = ["#1764ab", "#ac4e18", "#8a509f", "#397848"];
const DISTRICT_TYPES = {
    housing: ["Residential area", "#3f6398", "M-9-1 0-8 9-1 M-6-3V8H6V-3 M-1 8V2H2V8"],
    transit: ["Transit hub", "#176d7d", "M-6 5V-5Q-6-8 0-8T6-5V5Z M-6 0H6 M-3 3H-2 M2 3H3 M-5 5-8 8 M5 5 8 8"],
    business: ["Business district", "#55677d", "M-5 8V-8H5V8 M-8 8H8 M-2-5H2 M-2-1H2 M-2 3H2"],
    shopping: ["Shopping district", "#815188", "M-8-3H8L7 8H-7Z M-3-3V-5A3 3 0 0 1 3-5V-3"],
    park: ["Park", "#356d4e", "M0-9-7 0H-4L-8 5H8L4 0H7Z M0 5V9"],
    dining: ["Dining district", "#9d5346", "M-8-8V-2Q-5 1-2-2V-8 M-5-8V9 M5-8Q1-5 1 1H5 M5-8V9"],
    depot: ["Service depot", "#806532", "M-8-1 0-8 8-1V8H-8Z M-5 8V0H5V8 M-5 3H5 M-5 5H5"],
    district: ["District", "#426e75", "M-6-6H6V6H-6Z M-2-2H2V2H-2Z"],
};
const MAP_WIDTH = 760;
const MAP_HEIGHT = 405;
const PLAYBACK_RATE = 6;
const TRAIL_WINDOWS = [[8, 5, 0.28], [5, 2, 0.58], [2, 0, 0.96]];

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

function legFraction(stop, minute) {
    if (minute >= stop.arrival) return 1;
    if (minute <= stop.departure) return 0;
    return (minute - stop.departure) / (stop.arrival - stop.departure);
}

function roadPosition(road, distance) {
    const fraction = distance / road.length;
    return {
        x: road.from.x + fraction * (road.to.x - road.from.x),
        y: road.from.y + fraction * (road.to.y - road.from.y),
    };
}

function positionAlong(stop, fraction, destination) {
    let remaining = fraction * stop.length;
    for (const road of stop.roads) {
        if (remaining < road.length) return {position: roadPosition(road, remaining), road};
        remaining -= road.length;
    }
    return {position: destination};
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
    return {
        ...positionAlong(next, legFraction(next, minute), destination),
        cargo,
        status: "Driving to " + destination.name,
    };
}

// Clip recent travel to the road segments crossed during the time window.
function travelledRoads(stops, start, end) {
    const segments = [];
    for (const stop of stops) {
        if (stop.arrival <= start || stop.departure >= end || !stop.length) continue;
        let from = legFraction(stop, start) * stop.length;
        let to = legFraction(stop, end) * stop.length;
        for (const road of stop.roads) {
            const begin = Math.max(0, from);
            const finish = Math.min(road.length, to);
            if (begin < finish) segments.push([roadPosition(road, begin), roadPosition(road, finish)]);
            from -= road.length;
            to -= road.length;
            if (to <= 0) break;
        }
    }
    return segments;
}

function createMap(host, data, districts, label, onDistrict) {
    const drawing = svg("svg", {viewBox: "0 0 760 405", role: onDistrict ? "group" : "img", "aria-label": label});
    const basemap = svg("g", {class: "city-basemap", "aria-hidden": "true"});
    for (const layer of data.basemap.children) basemap.append(layer.cloneNode(true));
    drawing.append(basemap);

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

    for (const road of data.roads) {
        drawing.append(svg("polyline", {points: line(road), class: "road"}));
    }

    const plannedRoutes = data.trucks.map((truck, index) => {
        const planned = svg("path", {
            class: "route", stroke: truck.color, "stroke-dashoffset": (index % 2) * 7,
        });
        drawing.append(planned);
        return planned;
    });
    const trails = data.trucks.map(truck => TRAIL_WINDOWS.map(([, , opacity]) => {
        const trail = svg("path", {class: "travel-trail", stroke: truck.color, opacity});
        drawing.append(trail);
        return trail;
    }));

    const districtMarks = values.map(district => {
        const [type, color, iconPath] = DISTRICT_TYPES[district.kind] ?? DISTRICT_TYPES.district;
        const mark = svg("g", {"data-district": district.id, transform: "translate(" + project(district).join(" ") + ")"});
        if (onDistrict) {
            mark.setAttribute("role", "button");
            mark.setAttribute("tabindex", "0");
            mark.setAttribute("aria-label", "Inspect " + district.name);
            mark.addEventListener("click", () => onDistrict(district.id));
            mark.addEventListener("keydown", event => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onDistrict(district.id);
                }
            });
        }
        const title = svg("title");
        const hit = svg("rect", {x: -30, y: -21, width: 60, height: 66, fill: "transparent"});
        const outline = svg("rect", {class: "district-outline", x: -20, y: -20, width: 40, height: 40, rx: 10});
        const plate = svg("rect", {class: "district-plate", x: -16, y: -16, width: 32, height: 32, rx: 8, stroke: color});
        const icon = svg("path", {class: "district-icon", d: iconPath, stroke: color});
        const balance = svg("rect", {class: "stock-badge", x: -29, y: 22, width: 58, height: 22, rx: 7});
        const name = svg("text", {class: "district-name", y: -25});
        const stock = svg("text", {class: "stock", y: 38});
        name.textContent = district.name;
        mark.append(title, hit, outline, plate, icon, balance, name, stock);
        drawing.append(mark);
        return {district, type, mark, title, balance, stock};
    });

    const scaleBar = svg("g", {
        class: "map-scale",
        transform: "translate(" + (MAP_WIDTH - scale - 24) + " " + (MAP_HEIGHT - 30) + ")",
        "aria-hidden": "true",
    });
    scaleBar.append(svg("path", {d: "M0-4V0H" + scale + "V-4"}));
    const scaleLabel = svg("text", {x: scale / 2, y: 15});
    scaleLabel.textContent = "1 km";
    scaleBar.append(scaleLabel);
    drawing.append(scaleBar);

    const truckMarks = data.trucks.map((truck, index) => {
        const marker = svg("g", {"data-truck": truck.id});
        const title = svg("title");
        const badgeX = index % 2 ? 28 : -28;
        const badgeY = 3 + Math.floor(index / 2) * 25;
        const tether = svg("line", {x1: 0, y1: 0, x2: badgeX, y2: badgeY, stroke: truck.color, "stroke-width": 1.8});
        const anchor = svg("path", {d: "M6 0-4 4-4-4Z", fill: truck.color, stroke: "#fff", "stroke-width": 1.25});
        const circle = svg("circle", {cx: badgeX, cy: badgeY, r: 12, fill: truck.color, stroke: "#fff", "stroke-width": 2});
        const number = svg("text", {class: "truck-id", x: badgeX, y: badgeY + 5});
        number.textContent = truck.id;
        marker.append(title, tether, anchor, circle, number);
        drawing.append(marker);
        return {marker, title, anchor, tether};
    });
    host.replaceChildren(drawing);

    let lastPlan;
    let lastFrame;
    let lastDistrict;
    return ({frame, plan, trucks, truckStops, minute, selectedDistrict}) => {
        if (plan !== lastPlan) {
            data.trucks.forEach((truck, index) => {
                const stops = plan.stops.filter(stop => stop.truck === truck.id);
                const uniqueRoads = new Map();
                for (const stop of stops) {
                    for (const road of stop.roads) {
                        const endpoints = [road.from.id, road.to.id].sort();
                        uniqueRoads.set(JSON.stringify(endpoints), endpoints);
                    }
                }
                const strokes = [...uniqueRoads.values()].map(([start, end]) =>
                    "M" + project(districts[start]).join(",") + "L" + project(districts[end]).join(","));
                plannedRoutes[index].setAttribute("d", strokes.join(" "));
            });
        }
        if (frame !== lastFrame || plan !== lastPlan) {
            for (const mark of districtMarks) {
                const stock = frame.inventory[mark.district.id];
                const target = plan.targets[mark.district.id];
                const status = stock < target ? "shortage" : stock > target ? "surplus" : "target";
                mark.balance.setAttribute("data-stock-status", status);
                mark.stock.textContent = stock + " / " + target;
                mark.title.textContent = mark.district.name + " (" + mark.type + "): " + stock + " available, target " + target;
            }
        }
        if (selectedDistrict !== lastDistrict) {
            for (const item of districtMarks) {
                item.mark.setAttribute("aria-pressed", String(item.district.id === selectedDistrict));
            }
            lastDistrict = selectedDistrict;
        }

        trucks.forEach((state, index) => {
            const truck = data.trucks[index];
            const [x, y] = project(state.position);
            const {marker, title, anchor, tether} = truckMarks[index];
            marker.setAttribute("transform", "translate(" + x + " " + y + ")");
            anchor.setAttribute("visibility", state.road ? "visible" : "hidden");
            tether.setAttribute("x1", state.road ? 0 : (index % 2 ? 16 : -16));
            if (state.road) {
                const {from, to} = state.road;
                const angle = Math.atan2(from.y - to.y, to.x - from.x) * 180 / Math.PI;
                anchor.setAttribute("transform", "rotate(" + angle + ")");
            }
            title.textContent = "Truck " + truck.id + ": " + state.status +
                (state.road ? " via " + state.road.from.name + " → " + state.road.to.name : "");
            TRAIL_WINDOWS.forEach(([start, end], band) => {
                const trace = travelledRoads(truckStops[truck.id], minute - start, minute - end)
                    .map(([from, to]) => "M" + project(from).join(",") + "L" + project(to).join(",")).join(" ");
                trails[index][band].setAttribute("d", trace);
            });
        });
        lastPlan = plan;
        lastFrame = frame;
    };
}

function prepareRun(run, trucks, districts) {
    const plans = run.plans.map(plan => ({
        ...plan,
        stops: plan.stops.map(stop => {
            const points = stop.path.nodes.map(id => districts[id]);
            const roads = [];
            for (let index = 1; index < points.length; index += 1) {
                const from = points[index - 1];
                const to = points[index];
                const length = Math.hypot(to.x - from.x, to.y - from.y);
                if (length > 0) roads.push({from, to, length});
            }
            return {...stop, roads, length: roads.reduce((sum, road) => sum + road.length, 0)};
        }),
    }));
    const stops = plans.flatMap(plan => plan.stops);
    const routes = Object.fromEntries(trucks.map(truck => [truck.id, stops.filter(stop => stop.truck === truck.id)]));
    return {...run, plans, routes, stops};
}

function distanceAt(stops, minute) {
    return stops.reduce((distance, stop) => distance + stop.length * legFraction(stop, minute), 0);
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
        if (state.road) {
            description.append(element("p", "truck-road", state.road.from.name + " → " + state.road.to.name));
        }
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

export {prepareRun, truckAt, distanceAt, travelledRoads};

export default function renderDashboard({parentElement, data}) {
    const byId = id => parentElement.querySelector("#" + id);
    const set = (id, value) => {
        const node = byId(id);
        const text = String(value);
        if (node.textContent !== text) node.textContent = text;
    };
    const clock = (minute, showSeconds = false) => {
        const totalSeconds = Math.floor((data.start + minute) * 60 + 1e-7);
        const hours = String(Math.floor(totalSeconds / 3600) % 24).padStart(2, "0");
        const minutes = String(Math.floor(totalSeconds / 60) % 60).padStart(2, "0");
        const seconds = String(totalSeconds % 60).padStart(2, "0");
        return hours + ":" + minutes + (showSeconds ? ":" + seconds : "");
    };
    const districts = Object.fromEntries(data.districts.map(district => [district.id, district]));
    const trucks = data.trucks.map((truck, index) => ({...truck, color: TRUCK_COLORS[index % TRUCK_COLORS.length]}));
    const mapData = {...data, trucks, basemap: byId("city-basemap").content.firstElementChild};
    const runs = Object.fromEntries(Object.entries(data.runs).map(([name, run]) => [name, prepareRun(run, trucks, districts)]));
    const initialTargets = runs.annealing.plans[0].targets;
    const initialInventory = runs.annealing.frames[0].inventory;
    let selectedDistrict = Object.keys(initialTargets).reduce((largest, district) =>
        initialTargets[district] - initialInventory[district] > initialTargets[largest] - initialInventory[largest]
            ? district : largest);
    const views = {
        dispatch: createMap(byId("dispatch-map"), mapData, districts, "Recommended dispatch map", id => {
            selectedDistrict = id;
            render();
        }),
        greedy: createMap(byId("greedy-map"), mapData, districts, "Greedy planner map"),
        annealing: createMap(byId("annealing-map"), mapData, districts, "Simulated Annealing map"),
    };
    const timeline = byId("timeline-input");
    const playButton = byId("play-button");
    const controller = new AbortController();
    const listen = (id, event, handler) => byId(id).addEventListener(event, handler, {signal: controller.signal});

    let minute = 0;
    let compare = false;
    let playback = null;
    let previousAnimationTime;
    let lastFleetUpdate;
    let lastDistrictUpdate;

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
            truckStops: run.routes,
            minute,
        };
    }

    function showDistrict(state) {
        const update = selectedDistrict + "|" + Math.floor(minute);
        if (update === lastDistrictUpdate) return;
        const available = state.frame.inventory[selectedDistrict];
        const target = state.plan.targets[selectedDistrict];
        const gap = available - target;
        const status = gap === 0 ? "On target" : Math.abs(gap) + (gap < 0 ? " below target" : " above target");
        const arrivals = state.plan.stops.filter(stop => stop.action === "delivery" && stop.district === selectedDistrict)
            .sort((a, b) => a.minute - b.minute);
        const next = arrivals.find(stop => stop.minute > minute);
        const last = arrivals.findLast(stop => stop.minute <= minute);
        set("district-title", districts[selectedDistrict].name);
        set("district-stock", available + " available / " + target + " target · " + status);
        set("district-next", next
            ? "Due " + clock(next.minute) + " · Truck " + next.truck + " · " + next.quantity + " planned"
            : "No upcoming delivery in this plan");
        byId("district-last").hidden = !last;
        if (last) set("district-last", "Delivered " + last.actual + " at " + clock(last.minute) + " · Truck " + last.truck);
        lastDistrictUpdate = update;
    }

    function render() {
        timeline.value = minute;
        const playbackTime = clock(minute, true);
        timeline.setAttribute("aria-valuetext", playbackTime);
        set("clock", playbackTime);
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
            views.dispatch({...state, selectedDistrict});
            showDistrict(state);
            const fleetUpdate = [Math.floor(minute), ...state.trucks.map(truck => truck.road?.from.id)].join("|");
            if (lastFleetUpdate !== fleetUpdate) {
                const end = Math.min(state.plan.start + data.interval, data.duration);
                set("plan-period", "Dispatch plan · " + clock(state.plan.start) + "–" + clock(end));
                const next = state.plan.stops.filter(stop => stop.action === "delivery" && stop.minute > minute)
                    .sort((a, b) => a.minute - b.minute)[0];
                set("next-delivery", next
                    ? clock(next.minute) + " · Truck " + next.truck + " to " + districts[next.district].name
                    : "No deliveries left in this plan.");
                set("dispatch-served", state.frame.served);
                set("dispatch-missed", state.frame.missed);
                set("dispatch-cargo", state.frame.on_trucks);
                renderFleet(byId("fleet"), state.plan, trucks, state.trucks, districts, minute, clock);
                lastFleetUpdate = fleetUpdate;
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
