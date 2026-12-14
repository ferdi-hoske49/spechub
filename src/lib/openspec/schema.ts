import "server-only";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";

/**
 * SpecHub's own OpenSpec schema (`schemas/spechub/`): the vanilla `spec-driven` workflow adapted to SpecHub –
 * non-interactive generation (assumptions / open questions instead of asking), acceptance-criteria traceability,
 * agent/human task ownership (`[human]` tasks), no branch/PR tasks, and apply rules for Claude Code.
 *
 * Changes use it unless the repository configures a custom schema of its own (openspec/config.yaml with a schema
 * other than `spec-driven`). OpenSpec resolves a change's schema from the project (openspec/schemas/<name>/), so
 * publishing installs the schema into the repository (and updates an older copy).
 */
export const SPECHUB_SCHEMA = "spechub";
const VANILLA_SCHEMA = "spec-driven";
const SCHEMA_REPO_DIR = `openspec/schemas/${SPECHUB_SCHEMA}`;

export function bundledSchemaDir(): string {
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), "schemas", SPECHUB_SCHEMA);
}

/** `version:` of a schema.yaml (0 when missing). */
export function schemaVersionOf(yaml: string | null | undefined): number {
  const m = yaml?.match(/^version:\s*(\d+)\s*$/m);
  return m ? Number(m[1]) : 0;
}

/** `schema:` of an openspec/config.yaml or a change's .openspec.yaml (null when missing). */
export function schemaNameOf(yaml: string | null | undefined): string | null {
  return yaml?.match(/^schema:\s*["']?([^\s"'#]+)/m)?.[1] ?? null;
}

/** The schema a new change in a repository uses: the repository's own custom schema, else SpecHub's. */
export function changeSchemaFor(repoConfig: string | null | undefined): string {
  const configured = schemaNameOf(repoConfig);
  return configured && configured !== VANILLA_SCHEMA ? configured : SPECHUB_SCHEMA;
}

export function defaultOpenspecConfig(): string {
  return `schema: ${SPECHUB_SCHEMA}\n`;
}

let cached: { files: { rel: string; content: string }[]; version: number } | null = null;

/** Files of the bundled schema, relative to its directory (schema.yaml, templates/*). */
export async function bundledSchema(): Promise<{ files: { rel: string; content: string }[]; version: number }> {
  if (cached && process.env.NODE_ENV === "production") return cached;
  const root = bundledSchemaDir();
  const files: { rel: string; content: string }[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) files.push({ rel: path.relative(root, full).split(path.sep).join("/"), content: await fs.readFile(full, "utf8") });
    }
  };
  await walk(root);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const version = schemaVersionOf(files.find((f) => f.rel === "schema.yaml")?.content);
  if (!version) throw new Error(`Bundled OpenSpec schema at ${root} has no schema.yaml with a version.`);
  cached = { files, version };
  return cached;
}

/** Copies the bundled schema into <openspecDir>/schemas/spechub unless an equal or newer copy is there already. */
export async function installSchemaInto(openspecDir: string): Promise<void> {
  const target = path.join(openspecDir, "schemas", SPECHUB_SCHEMA);
  const existing = fsSync.existsSync(path.join(target, "schema.yaml")) ? await fs.readFile(path.join(target, "schema.yaml"), "utf8") : null;
  const bundled = await bundledSchema();
  if (existing !== null && schemaVersionOf(existing) >= bundled.version) return;
  await fs.rm(target, { recursive: true, force: true });
  for (const f of bundled.files) {
    const file = path.join(target, f.rel);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, f.content);
  }
}

/**
 * The OpenSpec setup files a published change needs in a repository on top of its artifacts:
 * openspec/config.yaml (when missing), the change's .openspec.yaml (when the draft has none) and SpecHub's schema
 * (when the change uses it and the repository has no copy or an older one).
 */
export async function openspecSetupFiles(opts: {
  changeId: string;
  /** .openspec.yaml of the draft (null = none – a default one is added). */
  changeMeta: string | null;
  read: (repoPath: string) => Promise<string | null>;
}): Promise<{ path: string; content: string }[]> {
  const files: { path: string; content: string }[] = [];
  const config = (await opts.read("openspec/config.yaml")) ?? (await opts.read("openspec/config.yml"));
  if (config === null) files.push({ path: "openspec/config.yaml", content: defaultOpenspecConfig() });
  const schema = schemaNameOf(opts.changeMeta) ?? changeSchemaFor(config);
  if (opts.changeMeta === null) files.push({ path: `openspec/changes/${opts.changeId}/.openspec.yaml`, content: changeMeta(schema) });
  if (schema === SPECHUB_SCHEMA) {
    const bundled = await bundledSchema();
    const installed = schemaVersionOf(await opts.read(`${SCHEMA_REPO_DIR}/schema.yaml`));
    if (installed < bundled.version) files.push(...bundled.files.map((f) => ({ path: `${SCHEMA_REPO_DIR}/${f.rel}`, content: f.content })));
  }
  return files;
}

export function changeMeta(schema: string): string {
  return `schema: ${schema}\ncreated: ${new Date().toISOString().slice(0, 10)}\n`;
}
