// Build the 3D city bundle and the embedded fonts for the dashboard.
import {execFileSync} from "node:child_process";
import {readFileSync, writeFileSync} from "node:fs";
import {build} from "esbuild";

const here = path => new URL(path, import.meta.url).pathname;
execFileSync("node", [here("./merge-models.mjs")], {stdio: "inherit"});
await build({
    entryPoints: [here("./src/city.js")],
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2020",
    loader: {".glb": "base64"},
    legalComments: "inline",
    banner: {js: "/* Scooter Dispatch 3D city. three.js (MIT) and Kenney models (CC0). Built by tools/city/build.mjs. */"},
    outfile: here("../../dashboard/vendor/city3d.bundle.js"),
});
const font = (family, file, weights) => `@font-face {
    font-family: "${family}";
    src: url(data:font/woff2;base64,${readFileSync(here("./node_modules/" + file)).toString("base64")}) format("woff2");
    font-weight: ${weights};
    font-style: normal;
    font-display: swap;
}`;
const fonts = `${font("Geist", "geist/dist/fonts/geist-sans/Geist-Variable.woff2", "100 900")}
${font("Geist Mono", "geist/dist/fonts/geist-mono/GeistMono-Variable.woff2", "100 900")}
${font("Doto", "@fontsource-variable/doto/files/doto-latin-full-normal.woff2", "100 900")}
${font("Inter", "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", "100 900")}
${font("Space Grotesk", "@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2", "300 700")}
${font("Space Mono", "@fontsource/space-mono/files/space-mono-latin-400-normal.woff2", "400")}
${font("Space Mono", "@fontsource/space-mono/files/space-mono-latin-700-normal.woff2", "700")}`;
// Font faces must live in the document, not in a component's shadow root, so a script installs them.
writeFileSync(here("../../dashboard/vendor/fonts.js"), `/* Geist, Geist Mono, Doto, Inter, Space Grotesk and Space Mono (SIL Open Font License 1.1), embedded so the dashboard works offline. */
if (typeof document !== "undefined" && !document.getElementById("scooter-dispatch-fonts")) {
    const style = document.createElement("style");
    style.id = "scooter-dispatch-fonts";
    style.textContent = ${JSON.stringify("${fonts}")};
    document.head.append(style);
}
`.replace('"${fonts}"', JSON.stringify(fonts)));
console.log("Built dashboard/vendor/city3d.bundle.js and dashboard/vendor/fonts.js");
