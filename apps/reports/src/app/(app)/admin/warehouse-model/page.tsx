import { PageTitle, SectionTitle } from "@/components/ui/Typography";
import { PAGE_SHELL } from "@/components/ui/classnames";
import { requirePagePermission } from "@/lib/require-permission";
import { warehouseConfigured } from "@/lib/data-warehouse";
import { readWarehouseModel } from "@/lib/warehouse-model";
import { STATUS_LABEL, SUBJECT_AREA_LABEL, shortName, type ModelTable, type WarehouseModel } from "@/lib/warehouse-model-shape";
import { WarehouseModelGraph } from "@/components/WarehouseModelGraph";
import { BusinessFlow, BusinessLegend, ConceptualModel } from "@/components/BusinessModel";

// ── Warehouse Model (2026-12-02) ─────────────────────────────────────────────
//
// The warehouse's dimensional model as a picture and as a bus matrix: every fact and
// dimension in the design, built or not, and which fact uses which dimension.
//
// Above it (2026-12-04), the business the model describes: the job's flow from quote to
// warranty with the systems and warehouse tables behind each stage, and the conceptual
// model (domains, entities, how they relate). Those two ARE typed into the app, in
// lib/business-model.ts, which says where they come from; only the tables' statuses are
// looked up. The picture used to be headed "Logical model"; it is the dimensional design,
// so it is headed that now.
//
// Nothing below that is typed into the app. The design is a file in the repo
// (tools/data-warehouse/catalog/model.toml), loaded into the warehouse's catalog, and the
// warehouse itself says which tables exist. So this page cannot drift from either: change
// the file and reload the catalog and the page follows; build a table and its status turns
// to Built by itself. What the two disagree on is listed at the foot of the page.
//
// Read-only, and behind the same permission as Data Management: it is about the data,
// and it shows table names, never rows.
export default async function WarehouseModelPage() {
  await requirePagePermission("data-management:view");

  let model: WarehouseModel | null = null;
  let problem: string | null = null;
  if (!warehouseConfigured()) {
    problem = "This copy of Reports is not connected to the DataWarehouse (DATAWAREHOUSE_URL is not set).";
  } else {
    try {
      model = await readWarehouseModel();
      if (model.facts.length === 0 && model.dimensions.length === 0) {
        problem = "The warehouse's catalog is empty. Load the design with tools/data-warehouse/catalog/load_catalog.py.";
      }
    } catch (err) {
      // Most likely the catalog schema is not there yet (sql/08_catalog.sql not run),
      // or reports_app was not granted it (sql/05_access.sql not re-run).
      problem = `The warehouse's catalog could not be read: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  return (
    <div className={PAGE_SHELL}>
      <PageTitle className="mb-1">Warehouse Model</PageTitle>
      <p className="mb-6 max-w-3xl text-sm text-sdc-gray-600">
        How a job moves through SDC, the things the business keeps track of, and the facts and dimensions in the
        DataWarehouse&apos;s design that hold them. Whether a table is built is read from the warehouse itself.
      </p>

      {problem && <p className="max-w-3xl rounded-md border border-sdc-border bg-sdc-yellow-bg px-4 py-3 text-sm text-sdc-yellow-text">{problem}</p>}

      {model && !problem && (
        <div className="flex max-w-[1100px] flex-col gap-10">
          <section className="flex min-w-0 flex-col gap-3">
            <SectionTitle>Business flow</SectionTitle>
            <p className="max-w-3xl text-sm text-sdc-gray-600">
              A job from quote to warranty, left to right. Select a stage to see who does it, the systems it runs in, the
              dates that mark it and the warehouse tables that hold its data. The stages are the Job lifecycle from the SDC Pipelines map
              (draft, 2026-11-18).
            </p>
            <BusinessLegend />
            <BusinessFlow model={model} />
          </section>

          <section className="flex min-w-0 flex-col gap-3">
            <SectionTitle>Conceptual model</SectionTitle>
            <p className="max-w-3xl text-sm text-sdc-gray-600">
              The business domains, the things in each and how they relate. Select a box to see what it is, the system
              that owns it and where it lives in the warehouse. No columns. This is a draft and has not been reviewed by the business.
            </p>
            <ConceptualModel model={model} />
          </section>

          <section className="flex min-w-0 flex-col gap-3">
            <SectionTitle>Dimensional model</SectionTitle>
            <p className="max-w-3xl text-sm text-sdc-gray-600">
              Facts are on the outside, the dimensions they share are in the middle. Select a box to see what it connects to; click off it to see everything.
            </p>
            <Legend />
            <WarehouseModelGraph model={model} />
          </section>

          <section className="flex min-w-0 flex-col gap-3">
            <SectionTitle>Bus matrix</SectionTitle>
            <p className="max-w-3xl text-sm text-sdc-gray-600">
              One row per fact, one column per dimension. ● means the fact is keyed to the dimension. ○ means it carries the
              source&apos;s code today and gets the key once that dimension is built.
            </p>
            <BusMatrix model={model} />
          </section>

          <Drift model={model} />
        </div>
      )}
    </div>
  );
}

function Legend() {
  const swatch = "inline-block h-3.5 w-6 rounded-[3px] border-[1.5px] border-sdc-navy";
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-sdc-muted">
      <span className="inline-flex items-center gap-2">
        <i className={`${swatch} bg-sdc-gray-100`} style={{ borderWidth: 2.5 }} />
        Built
      </span>
      <span className="inline-flex items-center gap-2">
        <i className={swatch} />
        Planned (on the roadmap)
      </span>
      <span className="inline-flex items-center gap-2">
        <i className={`${swatch} border-dashed`} />
        Proposed (not agreed yet)
      </span>
      <span className="inline-flex items-center gap-2">
        <svg width="26" height="8" aria-hidden="true">
          <path d="M0,4 H26" stroke="var(--sdc-navy)" strokeWidth="1.5" strokeDasharray="3 4" />
        </svg>
        Carries the code today
      </span>
    </div>
  );
}

function statusClass(t: ModelTable): string {
  return t.status === "built" ? "font-semibold text-sdc-navy" : "text-sdc-muted";
}

function BusMatrix({ model }: { model: WarehouseModel }) {
  const link = new Map(model.links.map((l) => [`${l.fact}>${l.dimension}`, l.link]));
  const areas = [...new Set(model.facts.map((f) => f.subjectArea ?? ""))];
  const cell = "border-b border-sdc-border px-2.5 py-2 text-center align-top";
  return (
    <div className="overflow-x-auto rounded-md border border-sdc-border bg-white">
      <table className="w-full min-w-[880px] border-collapse text-sm">
        <thead>
          <tr className="border-b-2 border-sdc-border font-mono text-xs text-sdc-muted">
            <th scope="col" className="px-2.5 py-2 text-left font-medium">fact</th>
            {model.dimensions.map((d) => (
              <th key={d.name} scope="col" className="whitespace-nowrap px-2.5 py-2 font-medium">
                {shortName(d.name)}
              </th>
            ))}
            <th scope="col" className="px-2.5 py-2 font-medium">status</th>
          </tr>
        </thead>
        <tbody>
          {areas.map((area) => (
            <FactRows key={area} label={SUBJECT_AREA_LABEL[area] ?? "Other"} facts={model.facts.filter((f) => (f.subjectArea ?? "") === area)} model={model} link={link} cell={cell} />
          ))}
          <tr>
            <td className="px-2.5 py-2 text-left text-xs text-sdc-muted">Dimension status</td>
            {model.dimensions.map((d) => (
              <td key={d.name} className={`px-2.5 py-2 text-center text-xs ${statusClass(d)}`}>
                {STATUS_LABEL[d.status]}
              </td>
            ))}
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function FactRows({
  label,
  facts,
  model,
  link,
  cell,
}: {
  label: string;
  facts: ModelTable[];
  model: WarehouseModel;
  link: Map<string, "key" | "code">;
  cell: string;
}) {
  return (
    <>
      <tr>
        <td colSpan={model.dimensions.length + 2} className="border-b border-sdc-border px-2.5 pb-2 pt-4 text-left text-note font-semibold uppercase tracking-wider text-sdc-blue-dark">
          {label}
        </td>
      </tr>
      {facts.map((f) => (
        <tr key={f.name}>
          <th scope="row" className="border-b border-sdc-border px-2.5 py-2 text-left align-top font-normal">
            <span className="font-mono font-medium text-sdc-navy">{f.name}</span>
            <span className="block text-xs leading-snug text-sdc-muted">{[f.grain, f.source].filter(Boolean).join(". ")}</span>
          </th>
          {model.dimensions.map((d) => {
            const kind = link.get(`${f.name}>${d.name}`);
            return (
              <td key={d.name} className={`${cell} text-base leading-none`} aria-label={kind === "key" ? "keyed" : kind === "code" ? "code today" : undefined}>
                {kind === "key" ? "●" : kind === "code" ? "○" : ""}
              </td>
            );
          })}
          <td className={`${cell} whitespace-nowrap text-xs ${statusClass(f)}`}>{STATUS_LABEL[f.status]}</td>
        </tr>
      ))}
    </>
  );
}

// Where the design and the warehouse disagree. Empty is the normal state, and says so,
// so a blank section is never mistaken for a check that did not run.
function Drift({ model }: { model: WarehouseModel }) {
  const nothing = model.notInDesign.length === 0 && model.unenforced.length === 0;
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <SectionTitle>Design against the warehouse</SectionTitle>
      {nothing ? (
        <p className="max-w-3xl text-sm text-sdc-gray-600">
          No differences: every table in the warehouse&apos;s dimension and fact schemas is in the design, and every keyed link
          between two built tables is enforced by the warehouse.
        </p>
      ) : (
        <ul className="flex max-w-3xl list-disc flex-col gap-1.5 pl-5 text-sm text-sdc-gray-600">
          {model.notInDesign.map((name) => (
            <li key={name}>
              <span className="font-mono text-sdc-navy">{name}</span> exists in the warehouse and is not in the design file.
            </li>
          ))}
          {model.unenforced.map((l) => (
            <li key={`${l.fact}>${l.dimension}`}>
              <span className="font-mono text-sdc-navy">{l.fact}</span> is designed to be keyed to{" "}
              <span className="font-mono text-sdc-navy">{l.dimension}</span>, and both are built, but the warehouse has no foreign
              key between them.
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
