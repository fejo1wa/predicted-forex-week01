// Meridian Carry Compass — sandbox entrypoint (Node 22, standard library).
//
// The make.fun sandbox executes this file offline, twice, and scores only
// /output/PREDICTED.json. So the whole job here is to copy the signed bind
// receipt shipped in this repository to the output directory, byte for byte.
// Live trading happens elsewhere (node/bot.mjs on our own machine); nothing
// in this file touches the network or reads a secret.
//
// In the sandbox the repo is mounted at /bot and output goes to /output.
// For a local smoke test those mounts are absent, so fall back to paths
// relative to this file.

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

function receiptSource(): string {
  const mounted = "/bot/PREDICTED.json";
  return existsSync(mounted) ? mounted : join(here, "PREDICTED.json");
}

function receiptDestination(): string {
  if (existsSync("/bot") || existsSync("/output")) {
    return "/output/PREDICTED.json";
  }
  return join(here, "output", "PREDICTED.json");
}

const from = receiptSource();
const to = receiptDestination();
if (!existsSync(from)) {
  console.error(`bind receipt missing at ${from}; cannot score this entry`);
  process.exit(1);
}
mkdirSync(dirname(to), { recursive: true });
copyFileSync(from, to);
console.log(`bind receipt copied: ${from} -> ${to}`);
