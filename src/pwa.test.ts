import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { shouldRegisterPwaServiceWorker } from "./core/pwa";

const manifest = JSON.parse(readFileSync("public/manifest.webmanifest", "utf8")) as {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
};

describe("local installable app shell", () => {
  it("declares standalone launch and scalable icons for common install sizes", () => {
    expect(manifest.name).toContain("Materials Modeling Platform");
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBe("./");
    expect(manifest.scope).toBe("./");
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.map((icon) => icon.sizes)).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    for (const size of ["192x192", "512x512"]) {
      const icon = manifest.icons.find((candidate) => candidate.sizes === size);
      expect(icon).toBeDefined();
      expect(icon!.type).toBe("image/png");
      expect(readFileSync(`public/${icon!.src.replace(/^\.\//, "")}`).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    }
    expect(manifest.icons.find((icon) => icon.sizes === "any")?.type).toBe("image/svg+xml");
  });

  it("keeps service-worker registration production-only and scope-local", () => {
    const entry = readFileSync("src/main.tsx", "utf8");
    const worker = readFileSync("src/pwa/sw-template.js", "utf8");
    expect(entry).toContain("import.meta.env.PROD");
    expect(entry).toContain("nativeDesktop: isTauri()");
    expect(entry).toContain("shouldRegisterPwaServiceWorker");
    expect(entry).toContain("navigator.serviceWorker.register");
    expect(worker).toContain('request.method !== "GET"');
    expect(worker).toContain("new URL(request.url).origin !== self.location.origin");
    expect(worker).toContain('request.mode === "navigate"');
    expect(worker).toContain("averyn-mark-192.png");
    expect(worker).toContain("averyn-mark-512.png");
    expect(worker).toContain("...BUILD_ASSETS");
  });

  it("registers the worker for production browsers and skips native desktop", () => {
    expect(shouldRegisterPwaServiceWorker({
      production: true,
      serviceWorkerSupported: true,
      nativeDesktop: false,
    })).toBe(true);
    expect(shouldRegisterPwaServiceWorker({
      production: true,
      serviceWorkerSupported: true,
      nativeDesktop: true,
    })).toBe(false);
    expect(shouldRegisterPwaServiceWorker({
      production: false,
      serviceWorkerSupported: true,
      nativeDesktop: false,
    })).toBe(false);
    expect(shouldRegisterPwaServiceWorker({
      production: true,
      serviceWorkerSupported: false,
      nativeDesktop: false,
    })).toBe(false);
  });

  it("serves the cached app shell when navigation is offline", async () => {
    const workerSource = readFileSync("src/pwa/sw-template.js", "utf8").replace("const BUILD_ASSETS = __BUILD_ASSETS__;", 'const BUILD_ASSETS = ["./assets/app.js", "./assets/app.css"];');
    const origin = "http://127.0.0.1:4176";
    const workerUrl = `${origin}/sw.js`;
    const listeners = new Map<string, (event: Record<string, unknown>) => void>();
    const entries = new Map<string, Response>();
    const keyOf = (request: string | Request | URL) => new URL(typeof request === "string" ? request : request instanceof URL ? request.href : request.url, workerUrl).href;
    const cache = {
      addAll: async (urls: string[]) => { for (const url of urls) entries.set(keyOf(url), new Response(`cached:${keyOf(url)}`)); },
      put: async (request: string | Request | URL, response: Response) => { entries.set(keyOf(request), response); },
    };
    const cacheStorage = {
      open: async () => cache,
      keys: async () => ["averyn-lattice-shell-v1"],
      delete: async () => true,
      match: async (request: string | Request | URL) => entries.get(keyOf(request)),
    };
    const self = {
      location: { href: workerUrl, origin },
      clients: { claim: async () => undefined },
      addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => listeners.set(type, listener),
    };
    runInNewContext(workerSource, { self, caches: cacheStorage, URL, Response, fetch: async () => { throw new Error("offline"); } });

    let installPromise: Promise<unknown> | undefined;
    listeners.get("install")!({ waitUntil: (promise: Promise<unknown>) => { installPromise = promise; } });
    await installPromise;

    let responsePromise: Promise<Response> | undefined;
    listeners.get("fetch")!({
      request: { method: "GET", url: `${origin}/`, mode: "navigate", destination: "document" },
      respondWith: (promise: Promise<Response>) => { responsePromise = promise; },
    });
    expect(await (await responsePromise!).text()).toBe(`cached:${origin}/`);

    listeners.get("fetch")!({
      request: { method: "GET", url: `${origin}/assets/app.js`, mode: "no-cors", destination: "script" },
      respondWith: (promise: Promise<Response>) => { responsePromise = promise; },
    });
    expect(await (await responsePromise!).text()).toBe(`cached:${origin}/assets/app.js`);
  });
});
