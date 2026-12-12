import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActionButton, Form } from "./client.js";
import { Badge, BrandMark, Card, EmptyState, Field, Icon, NavGroup, PageHeader, ProgressBar, StatTile } from "./index.js";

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
      <Card title="Expenses" subtitle="Current year" actions={<button type="button">Add</button>}>
        <p>Body</p>
      </Card>,
    );
    expect(card).toContain('<section class="card">');
    expect(card).toContain("<h2>Expenses</h2>");
    expect(card).toContain("Current year");
    expect(card).toContain("<p>Body</p>");

    const header = renderToStaticMarkup(<PageHeader title="Reports" subtitle="Summary" />);
    expect(header).toContain("<h1>Reports</h1>");
    expect(header).toContain("Summary");

    const empty = renderToStaticMarkup(<EmptyState message="Nothing yet." />);
    expect(empty).toBe('<p class="card muted">Nothing yet.</p>');

    expect(renderToStaticMarkup(<Badge label="Open" />)).toBe('<span class="badge">Open</span>');
    expect(renderToStaticMarkup(<Badge label="Done" tone="ok" />)).toBe('<span class="badge ok">Done</span>');
    expect(renderToStaticMarkup(<Badge label="Late" tone="warn" />)).toBe('<span class="badge warn">Late</span>');
    expect(renderToStaticMarkup(<Badge label="Error" tone="danger" />)).toBe('<span class="badge danger">Error</span>');
  });

  it("renders dashboard tiles, progress bars, nav groups, and icons", () => {
    const tile = renderToStaticMarkup(
      <StatTile
        label="Units"
        value="8"
        hint="7 rented"
        tone="ok"
        icon={<Icon name="building" />}
        footer={<ProgressBar value={87.5} label="Occupancy" />}
      />,
    );
    expect(tile).toContain("stat-inner ok");
    expect(tile).toContain("Units");
    expect(tile).toContain("7 rented");
    expect(tile).toContain('aria-valuenow="88"');
    expect(tile).toContain('aria-hidden="true"');

    const clamped = renderToStaticMarkup(<ProgressBar value={140} label="Over" />);
    expect(clamped).toContain('aria-valuenow="100"');

    const group = renderToStaticMarkup(
      <NavGroup title="Finance">
        <a href="/bank">Bank</a>
      </NavGroup>,
    );
    expect(group).toContain("nav-group-title");
    expect(group).toContain("Finance");

    const mark = renderToStaticMarkup(<BrandMark size={28} />);
    expect(mark).toContain('viewBox="0 0 32 32"');
    expect(mark).toContain('aria-hidden="true"');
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
