import assert from "node:assert/strict";
import {test} from "node:test";
import {distanceAt, prepareRun, travelledRoads, truckAt} from "../dashboard/replay.js";

test("the marker, mileage and fading trail use actual time on each road", () => {
    const districts = {
        depot: {id: "depot", name: "Depot", x: 0, y: 0},
        junction: {id: "junction", name: "Junction", x: 3, y: 0},
        park: {id: "park", name: "Park", x: 3, y: 4},
    };
    const truck = {id: "1", location: "depot"};
    const stops = [
        {district: "depot", action: "pickup", start: 0, end: 2, actual: 2},
        {district: "park", action: "delivery", start: 20, end: 22, actual: 2},
    ];
    const roads = [
        {origin: "depot", destination: "junction", start: 2, end: 8, distance: 3},
        {origin: "junction", destination: "park", start: 8, end: 20, distance: 4},
    ];
    const run = prepareRun({fleet: {"1": {roads, stops}}}, districts);
    const van = run.fleet["1"];
    const halfway = truckAt(truck, van, districts, 11);

    assert.deepEqual(halfway.position, {x: 3, y: 1});
    assert.equal(halfway.road.from.id, "junction");
    assert.equal(halfway.road.to.id, "park");
    assert.equal(halfway.cargo, 2);
    assert.equal(distanceAt(run.roads, 0), 0);
    assert.equal(distanceAt(run.roads, 11), 4);
    assert.equal(distanceAt(run.roads, 20), 7);
    assert.equal(distanceAt(run.roads, 22), 7);
    assert.deepEqual(truckAt(truck, van, districts, 20).position, districts.park);
    assert.equal(truckAt(truck, van, districts, 22).cargo, 0);

    const trail = travelledRoads(run.roads, 6, 11);
    assert.equal(trail.length, 2);
    assert.deepEqual(trail[0][1], {x: 3, y: 0});
    assert.deepEqual(trail[1][0], {x: 3, y: 0});
    assert.deepEqual(trail[1][1], halfway.position);
    assert.deepEqual(travelledRoads(run.roads, -8, 0), []);
    assert.deepEqual(travelledRoads(run.roads, 20, 22), []);
});
