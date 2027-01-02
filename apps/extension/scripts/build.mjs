import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";

const extensionRoot = resolve(import.meta.dirname, "..");
const outputName = process.env.TRACER_EXTENSION_OUTPUT_DIR ?? "dist";
// The swap below recursively removes the previous output. Never allow it to
// select source folders or arbitrary paths supplied by the environment.
if (!/^(?:release|dist(?:-[a-z0-9_-]+)?)$/.test(outputName)) {
  throw new Error("Use dist, a dist- prefixed preview directory, or release for extension output");
}
if (outputName === "release") await import("./validate-release.mjs");
const outDir = resolve(extensionRoot, outputName);
const nextDir = resolve(extensionRoot, `.${outputName}-next`);
const previousDir = resolve(extensionRoot, `.${outputName}-previous`);
const sourceDir = resolve(extensionRoot, "src");

const esbuild = resolve(extensionRoot, "..", "..", "node_modules", ".bin", "esbuild");
const definitions = [
  `--define:import.meta.env.MODE=${JSON.stringify("production")}`,
  `--define:import.meta.env.VITE_TRACER_STARTUP_TRACE=${JSON.stringify(process.env.VITE_TRACER_STARTUP_TRACE === "1")}`,
  `--define:import.meta.env.VITE_TRACER_API_BASE_URL=${JSON.stringify(process.env.VITE_TRACER_API_BASE_URL ?? "http://127.0.0.1:4000")}`,
  `--define:import.meta.env.VITE_TRACER_DASHBOARD_BASE_URL=${JSON.stringify(process.env.VITE_TRACER_DASHBOARD_BASE_URL ?? "http://127.0.0.1:5173")}`,
  `--define:import.meta.env.VITE_TRACER_USER_ID=${JSON.stringify(process.env.VITE_TRACER_USER_ID ?? "dev-user-tracer")}`,
  `--define:import.meta.env.VITE_TRACER_SAVED_PRICE_DROP_OVERRIDES=${JSON.stringify(process.env.VITE_TRACER_SAVED_PRICE_DROP_OVERRIDES ?? "{}")}`,
];

function bundle(entry, output, format, globalName) {
  const args = [
    resolve(sourceDir, `${entry}.ts`),
    "--bundle",
    `--format=${format}`,
    "--platform=browser",
    "--target=chrome120",
    // Compact packaging while preserving identifiers and diagnostic messages.
    "--minify-whitespace",
    `--outfile=${resolve(nextDir, output)}`,
    ...definitions,
  ];
  if (globalName) args.push(`--global-name=${globalName}`);
  const result = spawnSync(esbuild, args, { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`Failed to bundle ${entry}.`);
  const syntaxCheck = spawnSync(process.execPath, ["--check", resolve(nextDir, output)], { stdio: "inherit" });
  if (syntaxCheck.status !== 0) throw new Error(`Generated ${output} has invalid JavaScript.`);
}

async function copyDirectory(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = resolve(source, entry.name);
    const destinationPath = resolve(destination, entry.name);
    if (entry.isDirectory()) await copyDirectory(sourcePath, destinationPath);
    else if (entry.isFile()) await copyFile(sourcePath, destinationPath);
  }
}

await rm(nextDir, { recursive: true, force: true });
await mkdir(nextDir, { recursive: true });
try {
  await copyDirectory(resolve(extensionRoot, "public"), nextDir);

  if (outputName === "release") {
    const manifestPath = resolve(nextDir, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.host_permissions = manifest.host_permissions.filter((pattern) => pattern.startsWith("https://"));
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  bundle("background", "background.js", "esm");
  bundle("popup", "popup.js", "esm");
  bundle("watchlistCapture", "watchlistCapture.js", "iife", "Tracer_watchlistCapture");
  bundle("savedMonitoringCapture", "savedMonitoringCapture.js", "iife", "Tracer_savedMonitoringCapture");
  const monitorCapturePath = resolve(nextDir, "savedMonitoringCapture.js");
  await writeFile(monitorCapturePath, `${await readFile(monitorCapturePath, "utf8")}\nTracer_savedMonitoringCapture.readSavedMonitoringProduct();\n`);

  const popupSource = await readFile(resolve(extensionRoot, "popup.html"), "utf8");
  const popupHtml = popupSource.replace(
    '<script type="module" src="/src/popup.ts"></script>',
    '<script type="module" src="/popup.js"></script>',
  );
  if (popupHtml === popupSource) throw new Error("Could not replace the popup source entry point.");
  await writeFile(resolve(nextDir, "popup.html"), popupHtml);

  // A developer can load dist directly in Chrome. Check its actual popup
  // just like the Store package before replacing a working installation.
  const verify = resolve(extensionRoot, "../../scripts/verify-extension-popup.mjs");
  const result = spawnSync(process.execPath, [verify, "--staged", outputName], { stdio: "inherit" });
  if (result.status !== 0) throw new Error("The staged extension failed the popup checks.");

  await rm(previousDir, { recursive: true, force: true });
  let hadPreviousBuild = false;
  try {
    await rename(outDir, previousDir);
    hadPreviousBuild = true;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  try {
    await rename(nextDir, outDir);
  } catch (error) {
    if (hadPreviousBuild) await rename(previousDir, outDir);
    throw error;
  }
  await rm(previousDir, { recursive: true, force: true });
} finally {
  await rm(nextDir, { recursive: true, force: true });
}
