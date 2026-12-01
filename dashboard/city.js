// The street grid gives the fictional districts some context. Dispatch paths
// and stock markers use the scenario coordinates and measured simulator routes.
const CITY_VIEW = {width: 1440, height: 640};
const COMPARE_VIEW = {width: 760, height: 420};

function cityCamera(districts, wide) {
    const view = wide ? CITY_VIEW : COMPARE_VIEW;
    const xs = districts.map(district => district.x);
    const ys = districts.map(district => district.y);
    const centerX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const centerY = (Math.min(...ys) + Math.max(...ys)) / 2;
    const extent = Math.max(1, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const normalize = point => [(point.x - centerX) * 9 / extent, (centerY - point.y) * 9 / extent];
    const scale = wide ? 90 : 52;
    const ground = (x, y, height = 0) => {
        const depth = .45 * x + .893 * y;
        const perspective = scale / (1 - .014 * depth);
        return [
            +(view.width * .49 + (.893 * x - .45 * y) * perspective).toFixed(2),
            +(view.height * .52 + (.60 * depth - .84 * height) * perspective).toFixed(2),
        ];
    };
    return {view, normalize, ground, project: point => ground(...normalize(point))};
}

function pointPath(points) {
    return "M" + points.map(point => point.join(",")).join("L");
}

function distanceToRoad(x, y, [[ax, ay], [bx, by]]) {
    const dx = bx - ax;
    const dy = by - ay;
    const length = dx * dx + dy * dy;
    const along = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
    return Math.hypot(x - ax - along * dx, y - ay - along * dy);
}

function drawCity(drawing, camera, districts, roads, wide) {
    const {view, ground, normalize} = camera;
    const city = svg("g", {class: "city-basemap", "aria-hidden": "true"});
    city.append(svg("rect", {width: view.width, height: view.height, fill: "#10141a"}));
    const groundPath = (points, close = false) => pointPath(points.map(([x, y]) => ground(x, y))) + (close ? "Z" : "");

    const promenade = (y, side) => 6.7 + .83 * Math.sin((y + 3) * .28) + side * (1.2 + .12 * Math.cos(y));
    const shoreline = (side, offset = 0) => Array.from({length: 51}, (_, index) => {
        const y = index * .6 - 15;
        return [promenade(y, side) + offset, y];
    });
    const inWater = (x, y) => x > promenade(y, -1) && x < promenade(y, 1);
    const river = [...shoreline(-1), ...shoreline(1).reverse()];
    city.append(svg("path", {d: groundPath(river, true), fill: "#0a1922"}));
    for (const side of [-1, 1]) {
        city.append(
            svg("path", {d: groundPath(shoreline(side)), fill: "none", stroke: "#2b4250", "stroke-width": 2}),
            svg("path", {d: groundPath(shoreline(side, side * .11)), fill: "none", stroke: "#202e38", "stroke-width": 1.4}),
        );
    }

    const park = districts.find(district => district.kind === "park");
    const [parkX, parkY] = park ? normalize(park) : [-4, 5];
    const inPark = (x, y) => Math.hypot((x - parkX) / 1.15, y - parkY) < .85;
    city.append(svg("path", {
        d: groundPath([[-1.04, -.44], [-.46, -.93], [.52, -.80], [1.01, -.33], [.84, .64], [.2, .88], [-.85, .58]]
            .map(([x, y]) => [parkX + x, parkY + y]), true),
        fill: "#152720", stroke: "#253b32", "stroke-width": 1.3,
    }));

    const blockWidth = .68;
    const blockDepth = .86;
    const streets = [[], []];
    for (let column = -24; column <= 24; column += 1) {
        const x = column * blockWidth;
        const lines = streets[column % 4 === 0 ? 1 : 0];
        for (let row = -19; row < 19; row += 1) {
            const y = row * blockDepth;
            if (!inWater(x, y) && !inWater(x, y + blockDepth) && !inPark(x, y + blockDepth / 2)) {
                lines.push(groundPath([[x, y], [x, y + blockDepth]]));
            }
        }
    }
    for (let row = -19; row <= 19; row += 1) {
        const y = row * blockDepth;
        const lines = streets[row % 3 === 0 ? 1 : 0];
        for (const [left, right] of [[-17, promenade(y, -1)], [promenade(y, 1), 17]]) {
            if (Math.abs(y - parkY) < .78 && parkX > left && parkX < right) {
                lines.push(groundPath([[left, y], [parkX - .98, y]]), groundPath([[parkX + .98, y], [right, y]]));
            } else {
                lines.push(groundPath([[left, y], [right, y]]));
            }
        }
    }
    city.append(
        svg("path", {d: streets[0].join(""), fill: "none", stroke: "#262f37", "stroke-width": 1.1}),
        svg("path", {d: streets[1].join(""), fill: "none", stroke: "#22282f", "stroke-width": 7}),
        svg("path", {d: streets[1].join(""), fill: "none", stroke: "#384049", "stroke-width": 1.4}),
    );
    for (const y of [-7 * blockDepth, 2 * blockDepth, 8 * blockDepth]) {
        const d = groundPath([[promenade(y, -1) - .3, y], [promenade(y, 1) + .3, y]]);
        city.append(svg("path", {d, fill: "none", stroke: "#273642", "stroke-width": 9}),
            svg("path", {d, fill: "none", stroke: "#505c63", "stroke-width": 1.5}));
    }

    const office = districts.find(district => district.kind === "business");
    const [officeX, officeY] = office ? normalize(office) : [1, -3];
    const positions = new Map(districts.map(district => [district.id, normalize(district)]));
    const network = roads.map(road => road.map(id => positions.get(id)));
    const routePoints = [...positions.values()];
    let state = 0x54f1541;
    const random = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 4294967296;
    };

    const silhouettes = [];
    for (let row = -17; row < 17; row += 1) {
        for (let column = -22; column < 22; column += 1) {
            const lotCount = wide ? 3 : 2;
            for (let lot = 0; lot < lotCount; lot += 1) {
                const right = lot === 1;
                const front = lot === 2;
                const x = column * blockWidth + (right ? .36 : .10) + .04 * random();
                const y = row * blockDepth + (front ? .49 : .12) + .05 * random();
                const width = .12 + .12 * random();
                const depth = .15 + (wide ? .15 : .24) * random();
                const cx = x + width / 2;
                const cy = y + depth / 2;
                const [sx, sy] = ground(cx, cy);
                if (sx < -65 || sx > view.width + 65 || sy < -35 || sy > view.height + 110) continue;
                if (inWater(cx, cy) || inPark(cx, cy) || random() < .08) continue;
                if (routePoints.some(([px, py]) => Math.hypot(cx - px, cy - py) < .38) ||
                    network.some(road => distanceToRoad(cx, cy, road) < .27)) continue;

                const downtown = Math.exp(-((cx - officeX) ** 2 + (cy - officeY) ** 2) / 8.5);
                const midrise = Math.exp(-((cx + 2.7) ** 2 + (cy - 2.9) ** 2) / 7.5);
                const height = .09 + .24 * random() + (1.55 * downtown + .64 * midrise) * random() ** 1.6;
                silhouettes.push({x, y, width, depth, height, shade: Math.floor(random() * 4)});
            }
        }
    }

    const roofs = ["#35414a", "#303a42", "#3b474f", "#414a4d"];
    const eastFaces = ["#1a242e", "#181f27", "#212a35", "#242e36"];
    const southFaces = ["#27333e", "#242e36", "#2c3742", "#2f3b43"];
    const buildings = svg("g");
    silhouettes.sort((a, b) => .45 * (a.x - b.x) + .893 * (a.y - b.y));
    for (const {x, y, width, depth, height, shade} of silhouettes) {
        const footprint = [[x, y], [x + width, y], [x + width, y + depth], [x, y + depth]];
        const roof = footprint.map(([px, py]) => ground(px, py, height));
        const bottom = footprint.map(([px, py]) => ground(px, py));
        buildings.append(
            svg("path", {d: pointPath([roof[1], roof[2], bottom[2], bottom[1]]) + "Z", fill: eastFaces[shade]}),
            svg("path", {d: pointPath([roof[2], roof[3], bottom[3], bottom[2]]) + "Z", fill: southFaces[shade]}),
            svg("path", {d: pointPath(roof) + "Z", fill: roofs[shade]}),
        );
        if (height > .32 && shade !== 1) {
            const windowLines = [];
            for (let level = .15; level < height - .04; level += .12) {
                windowLines.push(pointPath([
                    ground(x + .04, y + depth, level), ground(x + width - .03, y + depth, level),
                ]));
            }
            buildings.append(svg("path", {d: windowLines.join(""), fill: "none", stroke: shade === 3 ? "#77806b" : "#4d616e",
                "stroke-width": .65, opacity: .63}));
        }
    }
    city.append(buildings);

    // Darken the distant blocks and outer edges while keeping routes legible.
    const shadeId = drawing.id + "-shade";
    const gradient = svg("radialGradient", {id: shadeId, cx: ".48", cy: ".54", r: ".72"});
    gradient.append(svg("stop", {offset: ".32", "stop-color": "#080d13", "stop-opacity": "0"}),
        svg("stop", {offset: "1", "stop-color": "#080d13", "stop-opacity": ".86"}));
    const definitions = svg("defs");
    definitions.append(gradient);
    city.append(definitions, svg("rect", {width: view.width, height: view.height, fill: "url(#" + shadeId + ")"}));
    drawing.append(city);
}
