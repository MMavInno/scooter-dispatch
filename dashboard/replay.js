const TRUCK_COLORS = ["#3fd5ff", "#ffb547", "#ff6bb5", "#a5e75c"];
const DISTRICT_TYPES = {
    housing: ["Residential area", "#95bdff", "M-9-1 0-8 9-1 M-6-3V8H6V-3 M-1 8V2H2V8"],
    transit: ["Transit hub", "#7ee9ea", "M-6 5V-5Q-6-8 0-8T6-5V5Z M-6 0H6 M-3 3H-2 M2 3H3 M-5 5-8 8 M5 5 8 8"],
    business: ["Business district", "#adc6e1", "M-5 8V-8H5V8 M-8 8H8 M-2-5H2 M-2-1H2 M-2 3H2"],
    shopping: ["Shopping district", "#d0b6ff", "M-8-3H8L7 8H-7Z M-3-3V-5A3 3 0 0 1 3-5V-3"],
    park: ["Park", "#8ce0b7", "M0-9-7 0H-4L-8 5H8L4 0H7Z M0 5V9"],
    dining: ["Dining district", "#ffaa9d", "M-8-8V-2Q-5 1-2-2V-8 M-5-8V9 M5-8Q1-5 1 1H5 M5-8V9"],
    depot: ["Service depot", "#e7c491", "M-8-1 0-8 8-1V8H-8Z M-5 8V0H5V8 M-5 3H5 M-5 5H5"],
    district: ["District", "#8eced4", "M-6-6H6V6H-6Z M-2-2H2V2H-2Z"],
};
const TRAIL_WINDOWS = [[14, 8, 0.25], [8, 3, 0.56], [3, 0, 1]];
// A soft light follows the pointer inside buttons.
function setupButtonLight(parentElement, signal) {
    const root = parentElement.querySelector(".dashboard");
    if (!root) return;
    // Feed the pointer position to the hover light on every button.
    root.addEventListener("pointermove", event => {
        const button = event.target.closest?.("button");
        if (!button) return;
        const box = button.getBoundingClientRect();
        button.style.setProperty("--mx", event.clientX - box.left + "px");
        button.style.setProperty("--my", event.clientY - box.top + "px");
    }, {signal, passive: true});
}
const mountedReplays = new WeakMap();
// Start menu: choose the source (shared or ours), then a group, then a case.
const SOURCES = [["shared", "Shared benchmark"], ["ours", "Our benchmarks"]];
const launcherState = {source: null, sections: {}};

function suiteLine(suite) {
    if (!suite) return "";
    const groups = Object.values(suite);
    const total = groups.reduce((sum, entry) => sum + entry.cases, 0);
    const solved = groups.reduce((sum, entry) => sum + (entry.annealing?.complete ?? 0), 0);
    const weighted = key => {
        const rows = groups.filter(entry => entry[key]?.mean_distance_km != null);
        const count = rows.reduce((sum, entry) => sum + entry[key].complete, 0);
        return rows.reduce((sum, entry) => sum + entry[key].mean_distance_km * entry[key].complete, 0) / Math.max(1, count);
    };
    const saving = Math.round((1 - weighted("annealing") / weighted("shared_greedy")) * 100);
    return solved + " / " + total + " solved by our planner · " + saving + "% fewer km than their greedy";
}

function setupLauncher(parentElement, data, setTriggerValue, signal) {
    const launcher = parentElement.querySelector("#launcher");
    const root = parentElement.querySelector(".dashboard");
    const menuButton = parentElement.querySelector("#menu-button");
    if (!launcher || !root) return;
    const hasCatalog = Array.isArray(data.catalog) && data.catalog.length && setTriggerValue;
    menuButton.hidden = !hasCatalog;
    const open = Boolean(hasCatalog && data.menu);
    launcher.hidden = !open;
    launcher.classList.remove("is-leaving");
    root.classList.toggle("has-launcher", open);
    globalThis.__scooterIntroActive = open;
    if (!hasCatalog) return;
    menuButton.addEventListener("click", () => setTriggerValue("open_menu", Date.now()), {signal});
    if (!open) return;

    const current = data.catalog.find(item => item.id === data.selected);
    launcherState.source ??= "shared";  // open on the graded set first
    if (current) launcherState.sections[current.group] ??= current.section;
    const pick = id => {
        launcher.classList.add("is-leaving");
        root.classList.add("is-entering");
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        setTimeout(() => setTriggerValue("scenario_pick", id), reduced ? 0 : 320);
    };
    const sourceBar = parentElement.querySelector("#launcher-source");
    const tabs = parentElement.querySelector("#launcher-tabs");
    const list = parentElement.querySelector("#launcher-list");
    const summary = parentElement.querySelector("#launcher-summary");

    function draw() {
        const source = launcherState.source;
        sourceBar.replaceChildren(...SOURCES.map(([id, label]) => {
            const button = element("button", "", label);
            button.type = "button";
            button.setAttribute("aria-pressed", String(id === source));
            button.addEventListener("click", () => {
                launcherState.source = id;
                draw();
            }, {signal});
            return button;
        }));
        const active = sourceBar.querySelector('[aria-pressed="true"]');
        requestAnimationFrame(() => {
            sourceBar.style.setProperty("--pill-x", active.offsetLeft + "px");
            sourceBar.style.setProperty("--pill-w", active.offsetWidth + "px");
            sourceBar.classList.add("has-pill");
        });
        summary.textContent = suiteLine(data.suites?.[source]);
        const items = data.catalog.filter(item => item.group === source);
        const sections = [...new Set(items.map(item => item.section))];
        if (!sections.includes(launcherState.sections[source])) launcherState.sections[source] = sections[0];
        const section = launcherState.sections[source];
        tabs.replaceChildren(...sections.map(name => {
            const tab = element("button", "launcher-tab", name);
            tab.type = "button";
            tab.setAttribute("role", "tab");
            tab.setAttribute("aria-selected", String(name === section));
            tab.addEventListener("click", () => {
                launcherState.sections[source] = name;
                draw();
            }, {signal});
            return tab;
        }));
        list.replaceChildren(...items.filter(item => item.section === section).map(item => {
            const row = element("li");
            const button = element("button", "launcher-row");
            button.type = "button";
            button.title = item.summary;
            if (item.id === data.selected) button.setAttribute("aria-current", "true");
            button.append(element("span", "row-label", item.label), element("span", "row-meta", item.meta || ""));
            button.addEventListener("click", () => pick(item.id), {signal});
            row.append(button);
            return row;
        }));
    }
    draw();
}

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

function mapButton(mark, label, activate) {
    mark.setAttribute("role", "button");
    mark.setAttribute("tabindex", "0");
    mark.setAttribute("aria-label", label);
    mark.addEventListener("click", activate);
    mark.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            activate();
        }
    });
}

function createMap(host, data, districts, label, handlers = {}) {
    const city3d = globalThis.ScooterCity3D;
    if (city3d?.supported()) {
        const {normalize} = cityCamera(Object.values(districts), Boolean(handlers.onDistrict));
        const city = city3d.create(host, data, districts, label, handlers, {
            element, svg, mapButton, DISTRICT_TYPES, TRAIL_WINDOWS, roadKey, travelledRoads, normalize,
        });
        if (city) return city;
    }
    host.classList.remove("is-3d", "is-compact");
    const {onDistrict, onTruck} = handlers;
    const values = Object.values(districts);
    const wide = Boolean(onDistrict);
    const camera = cityCamera(values, wide);
    const {view, project} = camera;
    const drawing = svg("svg", {
        id: host.id + "-drawing",
        viewBox: "0 0 " + view.width + " " + view.height,
        role: wide ? "group" : "img",
        "aria-label": label,
    });
    drawCity(drawing, camera, values, data.roads, wide);

    const line = nodes => nodes.map(id => project(districts[id]).join(",")).join(" ");
    const path = roads => roads.map(road => pointPath(road.map(id => project(districts[id])))).join("");
    const roadMarks = data.roads.map(road => {
        const mark = svg("polyline", {points: line(road), class: "road"});
        const [from, to] = road.map(id => project(districts[id]));
        const position = from.map((value, i) => (value + to[i]) / 2);
        const sign = svg("g", {class: "closure-marker", transform: "translate(" + position.join(" ") + ")",
            "aria-hidden": "true", hidden: ""});
        sign.append(svg("circle", {r: 8}), svg("path", {d: "M-3-3L3 3M3-3L-3 3"}));
        const bed = svg("polyline", {points: line(road), class: "road-bed"});
        drawing.append(bed, mark);
        return {mark, sign, key: roadKey(road)};
    });

    const originalRoute = svg("path", {class: "original-route"});
    drawing.append(originalRoute);
    const plannedRoutes = data.trucks.map((truck, index) => {
        const planned = svg("path", {
            class: "route", stroke: truck.color, "stroke-dashoffset": (index % 2) * 7,
        });
        drawing.append(planned);
        return planned;
    });
    const trails = data.trucks.map(truck => TRAIL_WINDOWS.map(([, , opacity]) => {
        const glow = svg("path", {class: "trail-glow", stroke: truck.color, opacity});
        const trail = svg("path", {class: "travel-trail", stroke: truck.color, opacity});
        drawing.append(glow, trail);
        return {glow, trail};
    }));
    const detourRoute = svg("path", {class: "detour-route"});
    drawing.append(detourRoute, ...roadMarks.map(road => road.sign));

    const districtMarks = values.map(district => {
        const [type, color, iconPath] = DISTRICT_TYPES[district.kind] ?? DISTRICT_TYPES.district;
        const mark = svg("g", {"data-district": district.id, transform: "translate(" + project(district).join(" ") + ")"});
        if (onDistrict) mapButton(mark, "Inspect " + district.name, () => onDistrict(district.id));
        const title = svg("title");
        const hit = svg("rect", {x: -33, y: -20, width: 66, height: 59, fill: "transparent"});
        const outline = svg("circle", {class: "district-outline", r: 17});
        const plate = svg("circle", {class: "district-plate", r: 13, stroke: color});
        const icon = svg("path", {class: "district-icon", d: iconPath, stroke: color, transform: "scale(.84)"});
        const balance = svg("rect", {class: "stock-badge", x: -27, y: 18, width: 54, height: 21, rx: 5});
        const name = svg("text", {class: "district-name", y: -23});
        const stock = svg("text", {class: "stock", y: 33});
        name.textContent = district.name;
        mark.append(title, hit, outline, plate, icon, balance, name, stock);
        drawing.append(mark);
        return {district, type, mark, title, balance, stock};
    });

    const truckMarks = data.trucks.map((truck, index) => {
        const marker = svg("g", {"data-truck": truck.id});
        if (onTruck) mapButton(marker, "Highlight van " + truck.id, () => onTruck(truck.id));
        const title = svg("title");
        const badgeX = index % 2 ? 29 : -29;
        const badgeY = Math.floor(index / 2) * 23;
        const tether = svg("line", {x1: 0, y1: 0, x2: badgeX, y2: badgeY, stroke: truck.color, "stroke-width": 1.8});
        const anchor = svg("path", {d: "M6 0-4 4-4-4Z", fill: truck.color, stroke: "#e5f8fc", "stroke-width": 1.2});
        const circle = svg("circle", {class: "truck-badge", cx: badgeX, cy: badgeY, r: 10.5, fill: truck.color, stroke: "#0d1822", "stroke-width": 1.5});
        const number = svg("text", {class: "truck-id", x: badgeX, y: badgeY + 4.2});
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
    let lastTruck;
    let lastDemo;
    return ({frame, plan, trucks, fleet, minute, selectedDistrict, blocked, selectedTruck = null, demo = null}) => {
        if (blocked !== lastBlocked) {
            for (const {key, mark, sign} of roadMarks) {
                mark.classList.toggle("blocked-road", blocked.has(key));
                sign.toggleAttribute("hidden", !blocked.has(key));
            }
            lastBlocked = blocked;
        }
        if (selectedTruck !== lastTruck) {
            data.trucks.forEach((truck, index) => {
                const focused = truck.id === selectedTruck;
                const muted = selectedTruck !== null && !focused;
                for (const layer of [plannedRoutes[index], ...trails[index].flatMap(({glow, trail}) => [glow, trail]),
                    truckMarks[index].marker]) {
                    layer.classList.toggle("van-muted", muted);
                    layer.classList.toggle("van-focused", focused);
                }
                if (onTruck) truckMarks[index].marker.setAttribute("aria-pressed", String(focused));
            });
            lastTruck = selectedTruck;
        }
        if (demo !== lastDemo) {
            originalRoute.setAttribute("d", demo ? path(demo.originalRoads) : "");
            detourRoute.setAttribute("d", demo ? path(demo.detourRoads) : "");
            lastDemo = demo;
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
                plannedRoutes[index].setAttribute("d", path([...uniqueRoads.values()]));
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
                const [fromX, fromY] = project(state.road.from);
                const [toX, toY] = project(state.road.to);
                const angle = Math.atan2(toY - fromY, toX - fromX) * 180 / Math.PI;
                anchor.setAttribute("transform", "rotate(" + angle + ")");
            }
            title.textContent = "Van " + truck.id + ": " + state.status +
                (state.road ? " via " + state.road.from.name + " → " + state.road.to.name : "");
            TRAIL_WINDOWS.forEach(([start, end], band) => {
                const trace = travelledRoads(fleet[truck.id].roads, minute - start, minute - end)
                    .map(segment => pointPath(segment.map(project))).join("");
                const {glow, trail} = trails[index][band];
                glow.setAttribute("d", trace);
                trail.setAttribute("d", trace);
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

function renderFleet(host, plan, trucks, truckStates, districts, minute, clock, selectedTruck) {
    const cards = trucks.map((truck, index) => {
        const state = truckStates[index];
        const card = element("article", "truck-card");
        card.hidden = selectedTruck !== null && truck.id !== selectedTruck;
        const header = element("div", "truck-header");
        const badge = element("span", "truck-number", truck.id);
        badge.style.backgroundColor = truck.color;
        badge.style.setProperty("--van", truck.color);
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

function renderRouteSheets(host, trucks, run, districts, clock, tick = 1) {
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
                " · " + Math.round((item.end - item.start) / (tick || 1) * 10) / 10 + " min · " + item.text));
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
    const tick = data.tick || 1;
    const minutesOf = ticks => Math.round(ticks / tick * 10) / 10;
    const clock = (minute, showSeconds = false) => {
        const totalSeconds = Math.floor((data.start + minute / tick) * 60 + 1e-7);
        const hours = String(Math.floor(totalSeconds / 3600) % 24).padStart(2, "0");
        const minutes = String(Math.floor(totalSeconds / 60) % 60).padStart(2, "0");
        const seconds = String(totalSeconds % 60).padStart(2, "0");
        return hours + ":" + minutes + (showSeconds ? ":" + seconds : "");
    };
    const districts = Object.fromEntries(data.districts.map(district => [district.id, district]));
    const trucks = data.trucks.map((truck, index) => ({...truck, color: TRUCK_COLORS[index % TRUCK_COLORS.length]}));
    const demo = data.closureDemo;
    const mapData = {...data, trucks};
    const order = data.districts.map(district => district.id);
    for (const run of Object.values(data.runs)) {
        run.frames = run.frames.map(frame => Array.isArray(frame.inventory)
            ? {...frame, inventory: Object.fromEntries(order.map((id, index) => [id, frame.inventory[index]]))}
            : frame);
    }
    const runs = Object.fromEntries(Object.entries(data.runs).map(([name, run]) => [name, prepareRun(run, districts)]));
    const initialTargets = runs.annealing.plans[0].targets;
    const initialInventory = runs.annealing.frames[0].inventory;
    const initialDistrict = Object.keys(initialTargets).reduce((largest, district) =>
        initialTargets[district] - initialInventory[district] > initialTargets[largest] - initialInventory[largest]
            ? district : largest);
    let selectedDistrict = Object.hasOwn(districts, data.position?.district) ? data.position.district : initialDistrict;
    let selectedTruck = trucks.some(truck => truck.id === data.position?.truck) ? data.position.truck : null;
    globalThis.__scooterIntroActive = Boolean(data.menu && data.catalog && setTriggerValue);
    const views = {
        dispatch: createMap(byId("dispatch-map"), mapData, districts, "Dispatch map with selectable vans and districts", {
            onDistrict: id => {
                selectedDistrict = id;
                render();
            },
            onTruck: id => focusTruck(selectedTruck === id ? null : id),
        }),
    };
    const timeline = byId("timeline-input");
    const playButton = byId("play-button");
    const speed = byId("speed-input");
    const roadInput = byId("road-input");
    const roadButton = byId("road-button");
    const controller = new AbortController();
    const listen = (id, event, handler) => byId(id).addEventListener(event, handler, {signal: controller.signal});
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setupButtonLight(parentElement, controller.signal);
    setupLauncher(parentElement, data, setTriggerValue, controller.signal);
    showVerified();
    byId("pillar-key").hidden = !byId("dispatch-map").classList.contains("is-3d");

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
        " scooters · " + trucks.length + (trucks.length === 1 ? " van" : " vans");
    const nextDay = data.start + data.duration >= 1440 ? " next day" : "";
    set("scenario-period", data.name + " · " + clock(0) + "–" + clock(data.duration) + nextDay + " · " + fleetLabel);
    set("comparison-heading", data.name + " results");
    const ticks = data.periods.map(period => period.start).concat(data.duration);
    const timeTicks = ticks.length > 2 ? ticks : [0, Math.round(data.duration / 2), data.duration];
    byId("time-ticks").replaceChildren(...timeTicks.map(tick => {
        const label = element("span", "", clock(tick));
        label.style.left = (tick / data.duration) * 100 + "%";
        return label;
    }));
    const periodButtons = data.periods.length === 1 ? [] : data.periods.map(period => {
        const button = element("button", "period-button", period.name);
        button.type = "button";
        button.addEventListener("click", () => seek(period.start), {signal: controller.signal});
        return button;
    });
    byId("period-jumps").replaceChildren(...periodButtons);
    byId("period-bands").replaceChildren(...data.periods.map(period => {
        const band = element("span", "period-band");
        band.dataset.period = period.name.toLowerCase();
        band.style.left = (period.start / data.duration) * 100 + "%";
        band.style.width = ((period.end - period.start) / data.duration) * 100 + "%";
        return band;
    }));
    byId("period-jumps").hidden = !periodButtons.length;

    const truckFilters = [{id: null, label: "All vans"}, ...trucks.map(truck => ({...truck, label: "Van " + truck.id}))]
        .map(({id, label, color}) => {
            const button = element("button", "van-button", label);
            button.type = "button";
            if (color) {
                const dot = element("i", "van-dot");
                dot.style.backgroundColor = color;
                dot.style.color = color;
                dot.setAttribute("aria-hidden", "true");
                button.prepend(dot);
            }
            button.addEventListener("click", () => focusTruck(id), {signal: controller.signal});
            return {id, button};
        });
    byId("van-filter").replaceChildren(...truckFilters.map(filter => filter.button));

    const liveRoads = Boolean(data.live && setTriggerValue && data.roads.length);
    byId("road-controls").hidden = !liveRoads && !data.incidents.length;
    byId("live-road-controls").hidden = !liveRoads;
    byId("jump-to-incident").hidden = !data.incidents.length;
    byId("replay-closure").hidden = !data.closureAvailable || (!demo && !setTriggerValue) || Boolean(data.verified);
    const roadLabel = road => road.map(id => districts[id].name).join(" ↔ ");
    const options = data.roads.map(road => {
        const option = element("option", "", roadLabel(road));
        option.value = roadKey(road);
        return option;
    });
    roadInput.replaceChildren(...options);
    if (data.position?.road) roadInput.value = roadKey(data.position.road);

    if (demo) {
        const routeNames = roads => [roads[0][0], ...roads.map(([, end]) => end)]
            .map(id => districts[id].name).join(" → ");
        const delay = minutesOf(demo.detourEta - demo.originalEta);
        set("closure-detail", clock(demo.minute) + " · " + roadLabel(demo.road) + " closed · Van " + demo.truck +
            " delivery to " + districts[demo.destination].name);
        set("original-eta", clock(demo.originalEta));
        set("detour-eta", clock(demo.detourEta));
        set("eta-change", (delay > 0 ? "+" : "") + delay + " min");
        set("original-path", routeNames(demo.originalRoads));
        set("detour-path", routeNames(demo.detourRoads));
    }

    function showVerified() {
        const box = byId("verified");
        const result = data.verified;
        box.hidden = !result;
        if (!result) return;
        const rows = [["annealing", "Annealing"], ["greedy", "Greedy"], ["shared_greedy", "Their greedy"]];
        const ours = result.annealing;
        set("verified-status", !ours.valid ? "Rejected" : ours.complete ? "Complete" : ours.unmet_target + " short");
        byId("verified-status").dataset.state = !ours.valid ? "bad" : ours.complete ? "good" : "warn";
        byId("verified-grid").replaceChildren(...rows.map(([key, label]) => {
            const row = element("div", "verified-row");
            const value = result[key];
            const text = !value ? "—" : !value.valid ? "invalid" :
                value.makespan_minutes + " min · " + value.distance_km + " km" + (value.complete ? "" : " · " + value.unmet_target + " short");
            row.append(element("dt", "", label), element("dd", "", text));
            if (key === "annealing") row.classList.add("is-ours");
            return row;
        }));
    }

    function showResults() {
        const total = runs.greedy.results.served + runs.greedy.results.missed;
        const conditions = data.incidents.length ? " Equal road incident schedules." : "";
        set("comparison-context", (data.hasRentals
            ? "Both planners replay the same " + total + " rental requests (seed " + data.seed + ")."
            : "Both planners start with the same fleet, inventory and district targets.") + conditions);
        for (const [strategy, run] of Object.entries(runs)) {
            const result = run.results;
            const rentals = data.hasRentals ? result.served + "/" + total + " served · " : "";
            const makespan = result.makespan_minutes === null ? "Incomplete" : minutesOf(result.makespan_minutes) + " min makespan";
            set(strategy + "-final", rentals + result.distance_km.toFixed(2) + " km · " +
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
            renderRouteSheets(byId(strategy + "-route-sheets"), trucks, run, districts, clock, tick);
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
            rides: run.rides || [],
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
            byId("closure-key").hidden = !blocked.size;
        }
        roadButton.disabled = updatingRoad || Math.ceil(minute) >= data.duration;
        set("road-button", updatingRoad ? "Updating routes…" : blocked.has(roadInput.value) ? "Reopen road" : "Block road");
    }

    function render() {
        timeline.value = minute;
        timeline.style.setProperty("--fill", (minute / data.duration) * 100 + "%");
        const time = clock(minute, true);
        timeline.setAttribute("aria-valuetext", time + (data.start + minute >= 1440 ? " next day" : ""));
        set("clock", time);
        showRoadStatus();
        const showDemo = !compare && demo && minute >= demo.minute;
        byId("closure-analysis").hidden = !showDemo;
        byId("map-incident").hidden = !showDemo;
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
            const showDetour = showDemo && minute < demo.detourEta && (selectedTruck === null || selectedTruck === demo.truck);
            byId("detour-key").hidden = !showDetour;
            views.dispatch({...state, selectedDistrict, selectedTruck, demo: showDetour ? demo : null});
            showDistrict(state);
            const fleetUpdate = Math.floor(minute) + "|" + selectedTruck;
            if (lastFleetUpdate !== fleetUpdate) {
                const period = data.periods[activePeriod];
                set("plan-period", period.name + " · Plan until " + clock(state.plan.end));
                set("map-focus", selectedTruck === null ? "All vans" : "Van " + selectedTruck + " highlighted");
                truckFilters.forEach(({id, button}) => button.setAttribute("aria-pressed", String(id === selectedTruck)));
                const next = state.plan.stops.filter(stop => stop.order.action === "delivery" && stop.minute > minute
                    && (selectedTruck === null || selectedTruck === stop.truck))
                    .sort((a, b) => a.minute - b.minute)[0];
                set("next-delivery", next
                    ? clock(next.minute) + " · Van " + next.truck + " to " + districts[next.order.district].name
                    : "No pending deliveries.");
                set("dispatch-served", state.frame.served);
                set("dispatch-shortage", state.frame.shortage);
                set("dispatch-cargo", state.frame.on_trucks);
                renderFleet(byId("fleet"), state.plan, trucks, state.trucks, districts, minute, clock, selectedTruck);
                lastFleetUpdate = fleetUpdate;
            }
        }
    }

    function pause() {
        if (playback !== null) cancelAnimationFrame(playback);
        playback = null;
        previousAnimationTime = undefined;
        parentElement.querySelector(".dashboard")?.classList.remove("is-playing");
        playButton.textContent = minute === data.duration ? "Replay" : "Play";
    }

    function seek(value) {
        minute = value;
        pause();
        render();
    }

    function advance(now) {
        if (previousAnimationTime !== undefined) {
            minute = Math.min(data.duration, minute + (now - previousAnimationTime) * Number(speed.value) * tick / 1000);
        }
        previousAnimationTime = now;
        render();
        if (minute === data.duration) pause();
        else playback = requestAnimationFrame(advance);
    }

    function play() {
        if (minute === data.duration) minute = 0;
        playButton.textContent = "Pause";
        parentElement.querySelector(".dashboard")?.classList.add("is-playing");
        playback = requestAnimationFrame(advance);
    }

    function focusTruck(id) {
        selectedTruck = id;
        render();
    }

    function startClosure() {
        if (!demo) {
            setTriggerValue("closure_demo", true);
            return;
        }
        pause();
        minute = demo.minute;
        selectedTruck = demo.truck;
        speed.value = "3";
        switchView(false);
        if (!reducedMotion) play();
    }

    function switchView(showComparison) {
        compare = showComparison;
        byId("dispatch-workspace").dataset.view = compare ? "comparison" : "dispatch";
        byId("dispatch-view").hidden = compare;
        byId("fleet-panel").hidden = compare;
        byId("comparison-view").hidden = !compare;
        if (compare && !views.greedy) {
            views.greedy = createMap(byId("greedy-map"), mapData, districts, "Greedy planner map");
            views.annealing = createMap(byId("annealing-map"), mapData, districts, "Simulated Annealing map");
        }
        byId("dispatch-button").setAttribute("aria-pressed", String(!compare));
        byId("compare-button").setAttribute("aria-pressed", String(compare));
        const active = byId(compare ? "compare-button" : "dispatch-button");
        const viewSwitch = active.parentElement;
        viewSwitch.style.setProperty("--pill-x", active.offsetLeft + "px");
        viewSwitch.style.setProperty("--pill-w", active.offsetWidth + "px");
        viewSwitch.classList.toggle("has-pill", active.offsetWidth > 0);
        render();
    }

    listen("timeline-input", "input", event => seek(Number(event.target.value)));
    listen("play-button", "click", () => {
        if (playback !== null) {
            pause();
            return;
        }
        play();
    });
    listen("reset-button", "click", () => seek(0));
    listen("dispatch-button", "click", () => switchView(false));
    listen("compare-button", "click", () => switchView(true));
    listen("routing-compare", "click", () => {
        switchView(true);
        byId("comparison-view").scrollIntoView({block: "start"});
    });
    if (!byId("replay-closure").hidden) listen("replay-closure", "click", startClosure);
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
        setTriggerValue("road_event", {
            minute: effectiveMinute, road, closed, compare, district: selectedDistrict, truck: selectedTruck,
        });
    });

    showResults();
    switchView(compare);
    if (data.position?.play && demo) {
        speed.value = "3";
        if (!reducedMotion) play();
    }
    const cleanup = () => {
        controller.abort();
        for (const view of Object.values(views)) view.dispose?.();
        if (playback !== null) cancelAnimationFrame(playback);
        if (mountedReplays.get(parentElement) === cleanup) mountedReplays.delete(parentElement);
    };
    mountedReplays.set(parentElement, cleanup);
    return cleanup;
}
