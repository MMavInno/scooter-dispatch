// Merge the Kenney models the city uses into one GLB with shared textures.
import {readdirSync, writeFileSync} from "node:fs";
import {Document, NodeIO} from "@gltf-transform/core";
import {ALL_EXTENSIONS} from "@gltf-transform/extensions";
import {dedup, prune, weld, quantize, mergeDocuments, unpartition} from "@gltf-transform/functions";

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const target = new Document();
target.createBuffer();
const scene = target.createScene("models");
const files = readdirSync(new URL("./models", import.meta.url), {recursive: true})
    .filter(name => name.endsWith(".glb")).sort();
for (const path of files) {
    const file = path.split("/").pop();
    const source = await io.read(new URL("./models/" + path, import.meta.url).pathname);
    const map = mergeDocuments(target, source);
    const root = target.createNode(file.replace(/\.glb$/, ""));
    for (const sourceScene of source.getRoot().listScenes()) {
        for (const child of sourceScene.listChildren()) root.addChild(map.get(child));
    }
    scene.addChild(root);
}
for (const extra of target.getRoot().listScenes()) if (extra !== scene) extra.dispose();
target.getRoot().setDefaultScene(scene);
await target.transform(unpartition(), dedup(), weld(), prune(), quantize());
const glb = await io.writeBinary(target);
writeFileSync(new URL("./city-models.glb", import.meta.url), glb);
console.log("city-models.glb", (glb.byteLength / 1024).toFixed(0), "KB");
