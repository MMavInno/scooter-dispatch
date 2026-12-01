import assert from "node:assert/strict";
import {test} from "node:test";
import {distanceAt, prepareRun, travelledRoads, truckAt} from "../dashboard/replay.js";

test("the marker and distance follow the same road geometry without a serialized length", () => {
    const districts = {
        depot: {id: "depot", name: "Depot", x: 0, y: 0},
        junction: {id: "junction", name: "Junction", x: 3, y: 0},
        park: {id: "park", name: "Park", x: 3, y: 4},
    };
    const truck = {id: "1", location: "depot"};
    const stops = [
        {
            truck: "1", district: "depot", action: "pickup", actual: 2,
            departure: 0, arrival: 0, minute: 2, path: {nodes: ["depot"]},
        },
        {
            truck: "1", district: "park", action: "delivery", actual: 2,
            departure: 2, arrival: 20, minute: 22, path: {nodes: ["depot", "junction", "park"]},
        },
    ];
    const run = prepareRun({plans: [{start: 0, stops}]}, [truck], districts);
    const halfway = truckAt(truck, run.routes["1"], districts, 11);

    assert.deepEqual(halfway.position, {x: 3, y: 0.5});
    assert.equal(halfway.road.from.id, "junction");
    assert.equal(halfway.road.to.id, "park");
    assert.equal(halfway.cargo, 2);
    assert.equal(distanceAt(run.stops, 0), 0);
    assert.equal(distanceAt(run.stops, 11), 3.5);
    assert.equal(distanceAt(run.stops, 20), 7);
    assert.equal(distanceAt(run.stops, 22), 7);
    assert.deepEqual(truckAt(truck, run.routes["1"], districts, 20).position, districts.park);
    assert.equal(truckAt(truck, run.routes["1"], districts, 22).cargo, 0);

    const trail = travelledRoads(run.stops, 8, 11);
    assert.equal(trail.length, 2);
    assert.deepEqual(trail[0][1], {x: 3, y: 0});
    assert.deepEqual(trail[1][0], {x: 3, y: 0});
    assert.deepEqual(trail[1][1], halfway.position);
    assert.deepEqual(travelledRoads(run.stops, -8, 0), []);
    assert.deepEqual(travelledRoads(run.stops, 20, 22), []);
});
