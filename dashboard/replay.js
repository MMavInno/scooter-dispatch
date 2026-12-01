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
const TRAIL_WINDOWS = [[8, 5, 0.28], [5, 2, 0.58], [2, 0, 0.96]];
const mountedReplays = new WeakMap();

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

function roadKey(ends) {
    return JSON.stringify([...ends].sort());
}

function legFraction(road, minute) {
    return Math.max(0, Math.min(1, (minute - road.start) / (road.end - road.start)));
}

function roadPosition(road, fraction) {
    return {
        x: road.from.x + fraction * (road.to.x - road.from.x),
        y: road.from.y + fraction * (road.to.y - road.from.y),
    };
}

function truckAt(truck, {roads, stops}, districts, minute, waiting = false) {
    const completed = stops.findLast(stop => stop.end <= minute);
    const cargo = completed?.action === "pickup" ? completed.actual : 0;
    const road = roads.findLast(road => road.start <= minute);
    if (road && minute < road.end) {
        return {position: roadPosition(road, legFraction(road, minute)), road, cargo, status: "Driving"};
    }
    const district = road?.to ?? districts[truck.location];
    const handling = stops.find(stop => stop.start <= minute && minute < stop.end);
    if (handling) {
        const activity = handling.action === "pickup" ? "Loading" : "Unloading";
        return {position: district, cargo, status: activity + " at " + district.name};
    }
    const status = waiting ? "Waiting for a route" : "Parked at " + district.name;
    return {position: district, cargo, status};
}

// Clip each timed road crossing to the selected part of the fading trail.
function travelledRoads(roads, start, end) {
    const segments = [];
    for (const road of roads) {
        if (road.end <= start || road.start >= end) continue;
        segments.push([roadPosition(road, legFraction(road, start)), roadPosition(road, legFraction(road, end))]);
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

    const roadMarks = data.roads.map(road => {
        const mark = svg("polyline", {points: line(road), class: "road"});
        drawing.append(mark);
        return {mark, key: roadKey(road)};
    });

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
    let lastBlocked;
    return ({frame, plan, trucks, fleet, minute, selectedDistrict, blocked}) => {
        if (blocked !== lastBlocked) {
            for (const {key, mark} of roadMarks) mark.classList.toggle("blocked-road", blocked.has(key));
            lastBlocked = blocked;
        }
        if (frame !== lastFrame || plan !== lastPlan) {
            data.trucks.forEach((truck, index) => {
                const stops = plan.stops.filter(stop => stop.truck === truck.id && stop.minute > minute);
                const uniqueRoads = new Map();
                for (const stop of stops) {
                    const nodes = stop.path.nodes;
                    for (let i = 1; i < nodes.length; i += 1) {
                        const endpoints = [nodes[i - 1], nodes[i]].sort();
                        const key = roadKey(endpoints);
                        if (!blocked.has(key)) uniqueRoads.set(key, endpoints);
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
            title.textContent = "Van " + truck.id + ": " + state.status +
                (state.road ? " via " + state.road.from.name + " → " + state.road.to.name : "");
            TRAIL_WINDOWS.forEach(([start, end], band) => {
                const trace = travelledRoads(fleet[truck.id].roads, minute - start, minute - end)
                    .map(([from, to]) => "M" + project(from).join(",") + "L" + project(to).join(",")).join(" ");
                trails[index][band].setAttribute("d", trace);
            });
        });
        lastPlan = plan;
        lastFrame = frame;
    };
}

function prepareRun(run, districts) {
    const fleet = Object.fromEntries(Object.entries(run.fleet).map(([id, van]) => [
        id,
        {stops: van.stops, roads: van.roads.map(road => ({
            ...road, from: districts[road.origin], to: districts[road.destination],
        }))},
    ]));
    return {...run, fleet, roads: Object.values(fleet).flatMap(van => van.roads)};
}

function distanceAt(roads, minute) {
    return roads.reduce((distance, road) => distance + road.distance * legFraction(road, minute), 0);
}

function renderFleet(host, plan, trucks, truckStates, districts, minute, clock) {
    const cards = trucks.map((truck, index) => {
        const state = truckStates[index];
        const card = element("article", "truck-card");
        const header = element("div", "truck-header");
        const badge = element("span", "truck-number", truck.id);
        badge.style.backgroundColor = truck.color;
        badge.setAttribute("aria-hidden", "true");
        const description = element("div");
        description.append(element("h3", "", "Van " + truck.id), element("p", "truck-status", state.status));
        if (state.road) description.append(element("p", "truck-road", state.road.from.name + " → " + state.road.to.name));
        header.append(badge, description, element("span", "truck-cargo", state.cargo + " / " + truck.capacity + " loaded"));
        card.append(header);

        const nextStops = plan.stops.filter(stop => stop.truck === truck.id && stop.minute > minute).slice(0, 2);
        if (!nextStops.length) {
            card.append(element("p", "no-transfers", plan.waiting.includes(truck.id)
                ? "Waiting for a reachable route." : "No pending stops."));
            return card;
        }
        const list = element("ul", "transfer-list");
        for (const stop of nextStops) {
            const row = element("li", "transfer");
            const label = stop.order.action === "pickup" ? "Pick up " : "Drop off ";
            row.append(element("p", "transfer-route", label + stop.order.quantity + " · " + districts[stop.order.district].name),
                element("p", "transfer-details", "By " + clock(stop.minute)));
            list.append(row);
        }
        card.append(list);
        return card;
    });
    host.replaceChildren(...cards);
}

function renderRouteSheets(host, trucks, run, districts, clock) {
    const sheets = trucks.map(truck => {
        const {roads, stops} = run.fleet[truck.id];
        const sheet = element("details", "van-sheet");
        sheet.append(element("summary", "", "Van " + truck.id + " · " + stops.filter(stop => stop.action === "delivery").length + " deliveries"));
        const list = element("ol", "sheet-steps");
        const entries = [
            ...roads.map(road => ({
                start: road.start, end: road.recorded_until,
                text: road.from.name + " → " + road.to.name + (road.recorded_until < road.end ? " (in progress)" : ""),
            })),
            ...stops.map(stop => ({start: stop.start, end: stop.end, text:
                (stop.action === "pickup" ? "Pick up " : "Drop off ") + stop.actual + " · " + districts[stop.district].name})),
        ].sort((a, b) => a.start - b.start);
        for (const item of entries) {
            list.append(element("li", "", clock(item.start) + "–" + clock(item.end) +
                " · " + (item.end - item.start) + " min · " + item.text));
        }
        sheet.append(entries.length ? list : element("p", "", "No assigned stops."));
        return sheet;
    });
    host.replaceChildren(...sheets);
}

export {prepareRun, truckAt, distanceAt, travelledRoads};

export default function renderDashboard({parentElement, data, setTriggerValue}) {
    mountedReplays.get(parentElement)?.();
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
    const runs = Object.fromEntries(Object.entries(data.runs).map(([name, run]) => [name, prepareRun(run, districts)]));
    const initialTargets = runs.annealing.plans[0].targets;
    const initialInventory = runs.annealing.frames[0].inventory;
    const initialDistrict = Object.keys(initialTargets).reduce((largest, district) =>
        initialTargets[district] - initialInventory[district] > initialTargets[largest] - initialInventory[largest]
            ? district : largest);
    let selectedDistrict = Object.hasOwn(districts, data.position?.district) ? data.position.district : initialDistrict;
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
    const speed = byId("speed-input");
    const roadInput = byId("road-input");
    const roadButton = byId("road-button");
    const controller = new AbortController();
    const listen = (id, event, handler) => byId(id).addEventListener(event, handler, {signal: controller.signal});

    let minute = data.position?.minute ?? 0;
    let compare = Boolean(data.position?.compare);
    let playback = null;
    let previousAnimationTime;
    let lastFleetUpdate;
    let lastDistrictUpdate;
    let lastIncidentIndex = -2;
    let blocked = new Set();
    let updatingRoad = false;

    timeline.max = data.duration;
    parentElement.querySelectorAll("[data-rental-metric]").forEach(node => node.hidden = !data.hasRentals);
    const fleetLabel = data.districts.reduce((sum, district) => sum + district.scooters, 0) +
        " scooters · " + trucks.length + " vans";
    const nextDay = data.start + data.duration >= 1440 ? " next day" : "";
    set("scenario-period", data.name + " · " + clock(0) + "–" + clock(data.duration) + nextDay + " · " + fleetLabel);
    set("comparison-heading", data.name + " results");
    const ticks = data.periods.map(period => period.start).concat(data.duration);
    const timeTicks = ticks.length > 2 ? ticks : [0, Math.round(data.duration / 2), data.duration];
    byId("time-ticks").replaceChildren(...timeTicks.map(tick => element("span", "", clock(tick))));
    const periodButtons = data.periods.length === 1 ? [] : data.periods.map(period => {
        const button = element("button", "period-button", period.name);
        button.type = "button";
        button.addEventListener("click", () => seek(period.start), {signal: controller.signal});
        return button;
    });
    byId("period-jumps").replaceChildren(...periodButtons);

    const liveRoads = Boolean(data.live && setTriggerValue && data.roads.length);
    byId("road-controls").hidden = !liveRoads && !data.incidents.length;
    byId("live-road-controls").hidden = !liveRoads;
    byId("jump-to-incident").hidden = !data.incidents.length;
    const roadLabel = road => road.map(id => districts[id].name).join(" ↔ ");
    const options = data.roads.map(road => {
        const option = element("option", "", roadLabel(road));
        option.value = roadKey(road);
        return option;
    });
    roadInput.replaceChildren(...options);
    if (data.position?.road) roadInput.value = roadKey(data.position.road);

    function showResults() {
        const total = runs.greedy.results.served + runs.greedy.results.missed;
        const conditions = data.incidents.length ? " Equal road incident schedules." : "";
        set("comparison-context", (data.hasRentals
            ? "Both planners replay the same " + total + " rental requests (seed " + data.seed + ")."
            : "Both planners start with the same fleet, inventory and district targets.") + conditions);
        for (const [strategy, run] of Object.entries(runs)) {
            const result = run.results;
            const rentals = data.hasRentals ? result.served + "/" + total + " served · " : "";
            const makespan = result.makespan_minutes === null ? "Incomplete" : result.makespan_minutes + " min makespan";
            set(strategy + "-final", rentals + result.distance_km.toFixed(1) + " km · " +
                result.unresolved_scooters + " below target · " + makespan);
            const readiness = result.period_readiness;
            byId(strategy + "-readiness").hidden = !readiness.length;
            if (readiness.length) {
                const shortfalls = readiness.map(row => {
                    const count = Object.values(row.deficits).reduce((sum, value) => sum + value, 0);
                    return row.period + " " + count;
                });
                set(strategy + "-readiness", "Opening stock shortfalls · " + shortfalls.join(" · "));
            }
            renderRouteSheets(byId(strategy + "-route-sheets"), trucks, run, districts, clock);
        }
        set("comparison-outcome", data.hasRentals
            ? "Results include the full replay. The figures under each map follow the slider."
            : "Makespan is measured from the start until the final delivery.");
    }

    function stateAt(run) {
        const plan = run.plans.findLast(plan => plan.start <= minute);
        return {
            frame: run.frames[Math.floor(minute)],
            plan,
            fleet: run.fleet,
            trucks: trucks.map(truck => truckAt(truck, run.fleet[truck.id], districts, minute, plan.waiting.includes(truck.id))),
            blocked,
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
        const next = state.plan.stops.filter(stop =>
            stop.order.action === "delivery" && stop.order.district === selectedDistrict && stop.minute > minute)
            .sort((a, b) => a.minute - b.minute)[0];
        const last = Object.entries(state.fleet).flatMap(([truck, van]) =>
            van.stops.filter(stop => stop.action === "delivery" && stop.district === selectedDistrict && stop.end <= minute)
                .map(stop => ({...stop, truck}))).sort((a, b) => b.end - a.end)[0];
        set("district-title", districts[selectedDistrict].name);
        set("district-stock", available + " available / " + target + " target · " + status);
        set("district-next", next
            ? "Due " + clock(next.minute) + " · Van " + next.truck + " · " + next.order.quantity + " planned"
            : "No pending delivery in this plan");
        byId("district-last").hidden = !last;
        if (last) set("district-last", "Delivered " + last.actual + " at " + clock(last.end) + " · Van " + last.truck);
        lastDistrictUpdate = update;
    }

    function showRoadStatus() {
        const index = data.incidents.findLastIndex(event => event.minute <= minute);
        if (index !== lastIncidentIndex) {
            blocked = new Set();
            for (const event of data.incidents.slice(0, index + 1)) {
                if (event.closed) blocked.add(roadKey(event.road));
                else blocked.delete(roadKey(event.road));
            }
            const event = data.incidents[index];
            set("incident-summary", event ? clock(event.minute) + " · " + roadLabel(event.road) +
                (event.closed ? " closed · Routes recalculated" : " reopened · Routes recalculated") :
                data.incidents.length ? "Next incident at " + clock(data.incidents[0].minute) : "All roads open");
            lastIncidentIndex = index;
        }
        roadButton.disabled = updatingRoad || Math.ceil(minute) >= data.duration;
        set("road-button", updatingRoad ? "Updating routes…" : blocked.has(roadInput.value) ? "Reopen road" : "Block road");
    }

    function render() {
        timeline.value = minute;
        const time = clock(minute, true);
        timeline.setAttribute("aria-valuetext", time + (data.start + minute >= 1440 ? " next day" : ""));
        set("clock", time);
        showRoadStatus();
        const activePeriod = data.periods.findLastIndex(period => period.start <= minute);
        periodButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(index === activePeriod)));
        if (compare) {
            for (const name of ["greedy", "annealing"]) {
                const state = stateAt(runs[name]);
                views[name](state);
                set(name + "-served", state.frame.served + " / " + (state.frame.served + state.frame.missed));
                set(name + "-shortage", state.frame.shortage);
                set(name + "-distance", distanceAt(runs[name].roads, minute).toFixed(1) + " km");
            }
        } else {
            const state = stateAt(runs.annealing);
            views.dispatch({...state, selectedDistrict});
            showDistrict(state);
            if (lastFleetUpdate !== Math.floor(minute)) {
                const period = data.periods[activePeriod];
                set("plan-period", period.name + " · Plan until " + clock(state.plan.end));
                const next = state.plan.stops.filter(stop => stop.order.action === "delivery" && stop.minute > minute)
                    .sort((a, b) => a.minute - b.minute)[0];
                set("next-delivery", next
                    ? clock(next.minute) + " · Van " + next.truck + " to " + districts[next.order.district].name
                    : "No pending deliveries.");
                set("dispatch-served", state.frame.served);
                set("dispatch-shortage", state.frame.shortage);
                set("dispatch-cargo", state.frame.on_trucks);
                renderFleet(byId("fleet"), state.plan, trucks, state.trucks, districts, minute, clock);
                lastFleetUpdate = Math.floor(minute);
            }
        }
    }

    function pause() {
        if (playback !== null) cancelAnimationFrame(playback);
        playback = null;
        previousAnimationTime = undefined;
        playButton.textContent = minute === data.duration ? "Replay" : "Play";
    }

    function seek(value) {
        minute = value;
        pause();
        render();
    }

    function advance(now) {
        if (previousAnimationTime !== undefined) {
            minute = Math.min(data.duration, minute + (now - previousAnimationTime) * Number(speed.value) / 1000);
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

    listen("timeline-input", "input", event => seek(Number(event.target.value)));
    listen("play-button", "click", () => {
        if (playback !== null) {
            pause();
            return;
        }
        if (minute === data.duration) minute = 0;
        playButton.textContent = "Pause";
        playback = requestAnimationFrame(advance);
    });
    listen("reset-button", "click", () => seek(0));
    listen("dispatch-button", "click", () => switchView(false));
    listen("compare-button", "click", () => switchView(true));
    listen("road-input", "change", showRoadStatus);
    if (data.incidents.length) {
        listen("jump-to-incident", "click", () => seek(data.incidents[0].minute));
    }
    listen("road-button", "click", () => {
        if (!liveRoads || updatingRoad || Math.ceil(minute) >= data.duration) return;
        const road = JSON.parse(roadInput.value);
        const closed = !blocked.has(roadInput.value);
        updatingRoad = true;
        // Apply at the next simulation tick so a vehicle already on a road can clear it.
        const effectiveMinute = Math.ceil(minute);
        seek(effectiveMinute);
        setTriggerValue("road_event", {minute: effectiveMinute, road, closed, compare, district: selectedDistrict});
    });

    showResults();
    switchView(compare);
    const cleanup = () => {
        controller.abort();
        if (playback !== null) cancelAnimationFrame(playback);
        if (mountedReplays.get(parentElement) === cleanup) mountedReplays.delete(parentElement);
    };
    mountedReplays.set(parentElement, cleanup);
    return cleanup;
}
