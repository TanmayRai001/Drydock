import type * as t from "@babel/types";
import type { Finding, FlowStep, Severity, SnippetLine, SourceFile } from "../../types";
import { findingId } from "../../util";
import { redactAll, redactQuoted, secretValuesIn } from "../secrets";
import { lineOf, type Node } from "./ast";

/** The kind of dangerous operation a value reaches. Sanitisers clear taint per context. */
export type SinkContext = "sql" | "nosql" | "command" | "code" | "xss" | "redirect" | "path";

/** Where the user-controlled value came from. */
export type SourceKind = "query" | "body" | "params" | "headers" | "cookies" | "dom" | "event" | "action" | "upload";

export interface Taint {
  kind: SourceKind;
  /** Source expression as written, e.g. `req.query.id`. */
  label: string;
  /** Source step first, then one pass step per variable the value moved through. */
  steps: FlowStep[];
  /** True when the value is the whole request object (`req.body`), not one field of it. */
  whole: boolean;
  /** Variables (and the source text) the value travelled through; used to match validation guards. */
  vars: string[];
  /** Contexts this value has already been made safe for (e.g. encodeURIComponent -> redirect). */
  cleared: SinkContext[];
  /** Internal: created inside the expression currently being evaluated. */
  fresh: boolean;
}

/** A coarse description of a string being built: literal text plus the parts we could not prove safe. */
export interface StrShape {
  text: string;
  unsafe: Node[];
  /** True when at least one literal fragment was concatenated or interpolated with something. */
  built: boolean;
}

export interface VarState {
  taints: Taint[];
  /** Value is provably not user-controlled (literal, number, constant). */
  safe: boolean;
  /** When the value is a string built by concatenation/interpolation. */
  shape?: StrShape;
  /** Last expression assigned (for one-level look-through of objects). */
  def?: Node;
}

export class Scope {
  readonly vars = new Map<string, VarState>();
  constructor(readonly parent: Scope | null) {}

  lookup(name: string): VarState | undefined {
    return this.vars.get(name) ?? this.parent?.lookup(name);
  }

  /** True when `name` is bound in a function scope (a parameter or local), hiding a module-level import. */
  shadows(name: string): boolean {
    if (this.vars.has(name)) return this.parent !== null;
    return this.parent ? this.parent.shadows(name) : false;
  }

  declare(name: string, st: VarState): void {
    this.vars.set(name, st);
  }

  /** Assign to an existing binding (wherever it lives) or create it here. */
  assign(name: string, st: VarState): void {
    if (!this.owner(name)?.vars.set(name, st)) this.vars.set(name, st);
  }

  private owner(name: string): Scope | null {
    if (this.vars.has(name)) return this;
    return this.parent ? this.parent.owner(name) : null;
  }
}

export interface FnCtx {
  node: Node;
  parent: FnCtx | null;
  scope: Scope;
  /** Identifiers that hold the incoming HTTP request (req, request, first handler param). */
  reqNames: Set<string>;
  /** Identifiers that hold the HTTP response (res, response, second handler param). */
  resNames: Set<string>;
  /** Identifiers whose `.params` / `.searchParams` are Next.js route input. */
  propsNames: Set<string>;
  /** Identifiers holding a serverless event (`event.body`). */
  eventNames: Set<string>;
  /** Text of values that were passed through validation calls (isInt(id), re.test(x), allow.includes(u)). */
  guards: Set<string>;
  /** Text of values whose runtime type is checked (`typeof x !== "string"`), so they cannot be objects. */
  typeChecked: Set<string>;
  /** Function (or an enclosing one) contains a path containment check (basename/startsWith/relative). */
  pathGuard: boolean;
}

export interface ImportInfo {
  source: string;
  /** "default", "*" or the named export. */
  imported: string;
}

export interface ReportInput {
  ruleId: string;
  severity: Severity;
  confidence: "high" | "medium";
  title: string;
  node: Node;
  evidence?: string;
  flow?: FlowStep[];
  /** Distinguishes two findings of the same rule on one line. */
  extra?: string;
}

/** A string literal assigned to a secret-looking key somewhere in the project's code (e.g. config files). */
export interface ConfigSecret {
  file: string;
  line: number;
  /** The literal itself. Used only to redact it from findings; never reported. */
  value: string;
}

/** Most findings one rule may report in one file; past this, more rows add noise, not signal. */
export const MAX_FINDINGS_PER_RULE_PER_FILE = 25;

function clip(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}


export class FileCtx {
  readonly lines: string[];
  readonly imports = new Map<string, ImportInfo>();
  readonly findings: Finding[] = [];
  /** Nodes enclosing the one being visited (outermost first), maintained by the analyzer. */
  readonly ancestors: Node[] = [];
  private readonly seen = new Set<string>();
  /** Free-form per-file markers rules use to avoid repeating themselves. */
  readonly notes = new Set<string>();
  /** "page" for app/ pages and layouts, "route" for route handlers, else null. */
  readonly nextKind: "page" | "route" | null;
  useServerFile = false;
  /** Request fields a route handler only reaches after a format check (express-validator), keyed by handler node. */
  readonly validatedFields = new Map<Node, Set<string>>();
  /** Build scripts and CLI tooling: inputs come from the developer, so untraced findings are not reported. */
  readonly isTooling: boolean;
  /** Raw secret values in this file (provider keys, high-entropy assignments), computed on first use. */
  private secretValues: string[] | null = null;
  /** Hardcoded secret string literals rules identified (JWT/session secrets). Redacted when quoted. */
  private readonly secretLiterals = new Set<string>();
  /** Memoised regex tests over function/file text, so N sinks in one function scan its text once. */
  private readonly textTests = new Map<string, boolean>();
  private readonly perRule = new Map<string, number>();

  constructor(
    readonly file: SourceFile,
    /** Secret-looking keys with literal values found across the project, keyed by property name. */
    readonly configSecrets: Map<string, ConfigSecret> = new Map(),
  ) {
    this.lines = file.content.split(/\r?\n/);
    // The newline that ends the last line does not start another one.
    if (this.lines.length > 1 && this.lines[this.lines.length - 1] === "") this.lines.pop();
    const p = file.path;
    if (/(^|\/)app\/(.*\/)?route\.[cm]?[jt]sx?$/.test(p)) this.nextKind = "route";
    else if (/(^|\/)app\/(.*\/)?(page|layout|default|template|opengraph-image|twitter-image)\.[cm]?[jt]sx?$/.test(p)) this.nextKind = "page";
    else this.nextKind = null;
    this.isTooling = /(^|\/)(Gruntfile|gulpfile|Jakefile|Gulpfile)\.[cm]?[jt]s$|^(scripts?|tools|bin|benchmarks?|perf|extra|\.scripts|\.github|\.hygen|remix\.init)\/|\/(benchmarks?)\/|(^|\/)[\w.-]+\.config\.[cm]?[jt]s$/.test(p);
    for (const cs of configSecrets.values()) if (cs.file === p) this.addSecretLiteral(cs.value);
  }

  /** Register a hardcoded secret literal so no finding from this file shows it in full. */
  addSecretLiteral(value: string): void {
    if (value) this.secretLiterals.add(value);
  }

  /** Secret literals registered for this file, for the scan-wide redaction pass. */
  get literals(): string[] {
    return [...this.secretLiterals];
  }

  /** Redact secrets *before* any truncation, so a cut can never leave most of a secret visible. */
  private redactText(s: string): string {
    if (this.secretValues === null) this.secretValues = secretValuesIn(this.file.content, this.file.kind);
    const out = this.secretValues.length ? redactAll(s, this.secretValues) : s;
    return this.secretLiterals.size ? redactQuoted(out, this.secretLiterals) : out;
  }

  /** Source text of a node for display: whitespace collapsed, secrets redacted, clipped to `max`. */
  text(n: Node, max = 80): string {
    const start = n.start ?? 0;
    // Never copy a whole 300 KB function just to show 80 characters of it.
    const end = Math.min(n.end ?? 0, start + max * 8 + 1024);
    return clip(this.redactText(this.file.content.slice(start, end).replace(/\s+/g, " ").trim()), max);
  }

  code(line: number): string {
    return clip(this.redactText((this.lines[line - 1] ?? "").trim()), 120);
  }

  /** `re.test(whole file)`, memoised per key. */
  testFileText(key: string, re: RegExp): boolean {
    let v = this.textTests.get(`file:${key}`);
    if (v === undefined) {
      v = re.test(this.file.content);
      this.textTests.set(`file:${key}`, v);
    }
    return v;
  }

  /** `re.test(text of node n)`, memoised per node and key. */
  testNodeText(n: Node, key: string, re: RegExp, lower = false): boolean {
    const k = `${n.start}:${n.end}:${key}`;
    let v = this.textTests.get(k);
    if (v === undefined) {
      const text = this.file.content.slice(n.start ?? 0, n.end ?? 0);
      v = re.test(lower ? text.toLowerCase() : text);
      this.textTests.set(k, v);
    }
    return v;
  }

  step(kind: FlowStep["kind"], label: string, n: Node): FlowStep {
    const line = lineOf(n);
    return { kind, label, line, code: this.code(line) };
  }

  /** Module a local identifier was imported or required from. */
  moduleOf(name: string | null): ImportInfo | undefined {
    return name ? this.imports.get(name) : undefined;
  }

  report(r: ReportInput): void {
    // In build/benchmark tooling only report what was traced from real request input.
    if (this.isTooling && r.confidence === "medium" && !r.flow) return;
    const key = `${r.ruleId}:${r.node.start}:${r.extra ?? ""}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const count = this.perRule.get(r.ruleId) ?? 0;
    if (count >= MAX_FINDINGS_PER_RULE_PER_FILE) return;
    this.perRule.set(r.ruleId, count + 1);
    const line = lineOf(r.node);
    const endLine = Math.min(r.node.loc?.end.line ?? line, line + 4);
    const f: Finding = {
      id: findingId(r.ruleId, this.file.path, line, `${r.node.loc?.start.column ?? 0}${r.extra ?? ""}`),
      ruleId: r.ruleId,
      severity: r.severity,
      title: this.redactText(r.title),
      file: this.file.path,
      line,
      snippet: this.snippet(line, endLine),
      inTestCode: this.file.inTestCode,
      confidence: r.confidence,
    };
    if (r.evidence) f.evidence = this.redactText(r.evidence);
    if (r.flow && r.flow.length) f.flow = r.flow;
    this.findings.push(f);
  }

  /** Context lines around a finding, each redacted from the raw line *then* clipped. */
  private snippet(line: number, endLine: number): SnippetLine[] {
    const out: SnippetLine[] = [];
    const last = Math.min(this.lines.length, endLine + 3);
    for (let n = Math.max(1, line - 3); n <= last; n++) out.push({ n, text: this.displayLine(n), hit: n >= line && n <= endLine });
    return out;
  }

  private displayLine(n: number): string {
    const red = this.redactText(this.lines[n - 1] ?? "");
    return red.length > 240 ? red.slice(0, 240) + " …" : red;
  }

  /**
   * Re-redact everything once the whole file has been walked: a secret literal registered late
   * (e.g. the JWT secret on line 40) may sit in the context lines of a finding reported earlier.
   */
  finalize(): void {
    if (this.secretLiterals.size === 0) return;
    for (const f of this.findings) {
      f.snippet = f.snippet.map((l) => ({ ...l, text: this.displayLine(l.n) }));
      f.title = this.redactText(f.title);
      if (f.evidence) f.evidence = this.redactText(f.evidence);
      if (f.flow) f.flow = f.flow.map((s) => ({ ...s, label: this.redactText(s.label), code: this.code(s.line) }));
    }
  }
}

export type Checker = (node: Node, fn: FnCtx, fc: FileCtx) => void;

/** A rule registers checkers per AST node type; the analyzer calls them during its single ordered walk. */
export interface CodeRule {
  id: string;
  on: Partial<Record<t.Node["type"], Checker>>;
}
