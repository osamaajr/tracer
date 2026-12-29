import process from "node:process";

process.env.TRACER_EXTENSION_OUTPUT_DIR = "release";
await import("./build.mjs");
