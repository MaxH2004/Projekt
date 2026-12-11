import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenApiDocument } from "./common/openapi.js";
import { createTestApp, type TestApp } from "./test-support.js";

interface ExpressLayer {
  readonly route?: { readonly path: string; readonly methods: Record<string, boolean> };
  readonly handle?: { readonly stack?: ExpressLayer[] };
}

/** Extracts every registered HTTP route from the NestJS Express adapter as `METHOD /path/{param}`. */
function registeredRoutes(app: TestApp["app"]): string[] {
  const instance = app.getHttpAdapter().getInstance() as { _router?: { stack?: ExpressLayer[] }; router?: { stack?: ExpressLayer[] } };
  const stack = instance.router?.stack ?? instance._router?.stack ?? [];
  const routes = new Set<string>();
  const walk = (layers: ExpressLayer[]) => {
    for (const layer of layers) {
      if (layer.route) {
        const path = layer.route.path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
        for (const [method, enabled] of Object.entries(layer.route.methods)) {
          if (enabled && ["get", "post", "put", "patch", "delete"].includes(method)) {
            routes.add(`${method.toUpperCase()} ${path}`);
          }
        }
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack);
      }
    }
  };
  walk(stack);
  return [...routes].sort();
}

/** Collects every `$ref` string inside a JSON value. */
function collectRefs(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, out);
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (key === "$ref" && typeof child === "string") out.push(child);
      else collectRefs(child, out);
    }
  }
  return out;
}

let api: TestApp;

beforeAll(async () => {
  api = await createTestApp();
});

afterAll(() => api.close());

describe("OpenAPI specification", () => {
  it("serves a valid OpenAPI 3.1 document matching every registered API route", async () => {
    const res = await api.request("GET", "/openapi.json");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as OpenApiDocument;
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info.title.length).toBeGreaterThan(0);
    expect(doc.components.securitySchemes).toHaveProperty("sessionCookie");
    expect(doc.components.schemas).toHaveProperty("ErrorResponse");

    const documented: string[] = [];
    for (const [path, methods] of Object.entries(doc.paths)) {
      for (const method of Object.keys(methods)) {
        documented.push(`${method.toUpperCase()} ${path}`);
      }
    }
    documented.sort();

    const actual = registeredRoutes(api.app);
    expect(actual.length).toBeGreaterThan(50);
    expect(documented).toEqual(actual);
  });

  it("resolves every schema reference inside components.schemas", async () => {
    const doc = (await (await api.request("GET", "/openapi.json")).json()) as OpenApiDocument;
    const refs = collectRefs(doc.paths);
    expect(refs.length).toBeGreaterThan(20);
    for (const ref of refs) {
      expect(ref).toMatch(/^#\/components\/schemas\/[A-Za-z0-9_]+$/);
      const name = ref.slice("#/components/schemas/".length);
      expect(doc.components.schemas, ref).toHaveProperty(name);
    }
  });
});
