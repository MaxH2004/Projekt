import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActionButton, Form } from "./client.js";
import { Badge, Card, EmptyState, Field, PageHeader } from "./index.js";

describe("@hv/ui", () => {
  it("links Field label and hint to its control", () => {
    const html = renderToStaticMarkup(
      <Field label="Rent" hint="Monthly amount" wide>
        <input name="rent" />
      </Field>,
    );
    expect(html).toContain('class="field wide"');
    const forMatch = /for="([^"]+)"/.exec(html);
    expect(forMatch).not.toBeNull();
    const id = forMatch![1]!;
    expect(html).toContain(`id="${id}"`);
    expect(html).toContain(`aria-describedby="${id}-hint"`);
    expect(html).toContain(`id="${id}-hint"`);
    expect(html).toContain("Monthly amount");
  });

  it("renders Field without aria-describedby when no hint is given", () => {
    const html = renderToStaticMarkup(
      <Field label="Name">
        <input name="name" />
      </Field>,
    );
    expect(html).toContain('class="field"');
    expect(html).not.toContain("aria-describedby");
  });

  it("renders layout primitives with the shared classes", () => {
    const card = renderToStaticMarkup(
      <Card title="Expenses" actions={<button type="button">Add</button>}>
        <p>Body</p>
      </Card>,
    );
    expect(card).toContain('<section class="card">');
    expect(card).toContain("<h2>Expenses</h2>");
    expect(card).toContain("<p>Body</p>");

    const header = renderToStaticMarkup(<PageHeader title="Reports" />);
    expect(header).toContain("<h1>Reports</h1>");

    const empty = renderToStaticMarkup(<EmptyState message="Nothing yet." />);
    expect(empty).toBe('<p class="card muted">Nothing yet.</p>');

    expect(renderToStaticMarkup(<Badge label="Open" />)).toBe('<span class="badge">Open</span>');
    expect(renderToStaticMarkup(<Badge label="Done" tone="ok" />)).toBe('<span class="badge ok">Done</span>');
  });

  it("renders Form and ActionButton", () => {
    const noop = async () => ({});
    const form = renderToStaticMarkup(
      <Form action={noop} submit="Save">
        <input name="x" />
      </Form>,
    );
    expect(form).toContain('<form class="form">');
    expect(form).toContain('<button type="submit">Save</button>');

    const button = renderToStaticMarkup(<ActionButton action={noop} label="Cancel" />);
    expect(button).toContain('<button type="button" class="secondary">Cancel</button>');
  });
});
