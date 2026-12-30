import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";

function pwaPrecachePlugin(): Plugin {
  return {
    name: "averyn-pwa-precache",
    apply: "build",
    generateBundle(_options, bundle) {
      const buildAssets = Object.keys(bundle)
        .filter((fileName) => /\.(?:js|css)$/.test(fileName))
        .map((fileName) => `./${fileName}`);
      const template = readFileSync(resolve(process.cwd(), "src/pwa/sw-template.js"), "utf8");
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: template.replace("const BUILD_ASSETS = __BUILD_ASSETS__;", `const BUILD_ASSETS = ${JSON.stringify(buildAssets)};`),
      });
    },
  };
}

// Distribution policy (see scripts/validation/distribution-policy.json). A build copies only public-distribution/ into dist/, never
// the whole public/ folder: public/ holds original evidence pages with local paths, and .gitignore does not stop a copy. Development
// keeps serving public/ so the local dashboard checks still work. The privacy verifier runs when a build closes and fails the build
// if a private path or a non-permitted file is in dist/.
function distributionPrivacyGuard(): Plugin {
  return {
    name: "averyn-distribution-privacy-guard",
    apply: "build",
    closeBundle() {
      const outDir = resolve(process.cwd(), internalSourcemaps ? "dist-internal" : "dist");
      const args = [resolve(process.cwd(), "scripts/validation/verify_distribution_privacy.mjs"), outDir];
      if (internalSourcemaps) args.push("--allow-sourcemaps");
      const result = spawnSync(process.execPath, args, {
        stdio: "inherit",
      });
      if (result.status !== 0) {
        throw new Error("Distribution privacy check failed: a private path or a non-permitted file is in dist/. See the report above.");
      }
    },
  };
}

const internalSourcemaps = process.env.AVERYN_INTERNAL_SOURCEMAPS === "1";

export default defineConfig(({ command }) => ({
  plugins: [react(), pwaPrecachePlugin(), distributionPrivacyGuard()],
  publicDir: command === "build" ? "public-distribution" : "public",
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["src/testSetup.ts"],
    clearMocks: true,
  },
  build: {
    target: "es2022",
    // No source maps in a distribution by default. An internal debug build keeps them with AVERYN_INTERNAL_SOURCEMAPS=1 and writes
    // to dist-internal/, which Tauri does not embed (tauri.conf.json frontendDist is ../dist). Its privacy check runs with
    // --allow-sourcemaps. The two outputs cannot be mixed by accident.
    outDir: internalSourcemaps ? "dist-internal" : "dist",
    emptyOutDir: true,
    sourcemap: internalSourcemaps,
  },
}));
