import { useHostContext, useHostLocation, useHostNavigation, usePluginAction, usePluginData } from "@paperclipai/plugin-sdk/ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { coordinatorFor, addComment, checkRecordedDefinitions, fetchIssuePage, get, getDetails, getMeta, pageContexts, saveDefinition, updateIssue, type Meta } from "./api.ts";
import { scan } from "./scan.ts";
import { humanClose } from "./close.ts";
import { blockerCopy } from "./blocker-copy.ts";
import type { Finding, Report } from "./blockers.ts";
import { ROUTE } from "./manifest.ts";
import {
  activityBasis, assess, confirmedDefinition, stuckRuns, suggestionSources, taskOwner,
  type Context, type Details, type Issue, type Outcome, type Related,
} from "./outcomes.ts";
import { createStreams, hasMore, nextPage, streamSpecs, type Stream } from "./paging.ts";
import { de, en } from "./strings.ts";
import styles from "./ui.css";
import { useCoordinatorSidebarLink } from "./coordinator-sidebar-link.ts";

type Copy = typeof en;
type Load<T> = { data?: T; error?: true };
type Assessment = ReturnType<typeof assess>;
type AiEntry = { action: string; createdAt: string; stale: boolean };
type Suggestion = { action: string; sourceIds: string[]; createdAt: string; cached: boolean };
const outcomes: Outcome[] = ["open", "verification", "unverified", "accepted", "rework", "evidence", "verified", "failed", "cancelled"];
const pageSize = 50;
const autoPages = 5;
const fourWeeks = 28 * 24 * 60 * 60 * 1000;
const settled = ["accepted", "verified", "cancelled"];

function useCopy() {
  const [language, setLanguage] = useState(document.documentElement.lang);
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setLanguage(root.lang));
    observer.observe(root, { attributes: true, attributeFilter: ["lang"] });
    return () => observer.disconnect();
  }, []);
  const german = language.toLowerCase().startsWith("de");
  return { copy: german ? de : en, language: german ? "de" : "en" } as const;
}

function format(template: string, values: Record<string, string | number>) {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}

function issuePath(issue: Pick<Issue, "identifier" | "id">) {
  return "/issues/" + encodeURIComponent(issue.identifier || issue.id);
}

function Link({ to, children }: { to: string; children: ReactNode }) {
  const navigation = useHostNavigation();
  return <a {...navigation.linkProps(to)}>{children}</a>;
}

const coordinatorLabel = (language: string) => (language.toLowerCase().startsWith("de") ? de : en).title;

export function CoordinatorOutcomesLink() {
  useCoordinatorSidebarLink(ROUTE, coordinatorLabel, "M5 3h14v18H5zM8 13l3 3 5-6");
  return null;
}

export function OutcomesSidebar() {
  const { copy } = useCopy();
  const navigation = useHostNavigation();
  return <a {...navigation.linkProps(ROUTE)} className="flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent">
    <span aria-hidden="true">✓</span>{copy.title}
  </a>;
}

function assignment(item?: Pick<Related, "assigneeAgentId" | "assigneeUserId">) {
  return item?.assigneeUserId || item?.assigneeAgentId || "";
}

function useDetails(companyId: string, id: string, revision: number, includeComments = true) {
  const key = companyId + "/" + id + ":" + revision;
  const [result, setResult] = useState<{ key: string; value: Load<Details> }>();
  useEffect(() => {
    if (!companyId || !id) return;
    const controller = new AbortController();
    getDetails(companyId, id, controller.signal, includeComments).then(
      (data) => { if (!controller.signal.aborted) setResult({ key, value: { data } }); },
      () => { if (!controller.signal.aborted) setResult({ key, value: { error: true } }); },
    );
    return () => controller.abort();
  }, [companyId, id, key, includeComments]);
  return result?.key === key ? result.value : {};
}

/** Parameters for the worker's `suggest` action; the worker caches per task by source fingerprint. */
function suggestionRequest(details: Details, language: string, options: { force?: boolean; cacheOnly?: boolean }) {
  return {
    issueId: details.issue.id, issueCreatedAt: details.issue.createdAt, basis: activityBasis(details.issue), language,
    sources: suggestionSources(details).map(({ id, text }) => ({ id, text })), ...options,
  };
}

function useAi() {
  const { data: enabled } = usePluginData<boolean>("suggestion-available");
  const suggest = usePluginAction("suggest");
  const cached = usePluginAction("cached-suggestions");
  return { enabled: Boolean(enabled), suggest, cached };
}

function Badge({ outcome, copy }: { outcome: Outcome; copy: Copy }) {
  return <span className="to-badge" data-outcome={outcome}>{copy[outcome]}</span>;
}

function stepLabel(result: Pick<Assessment, "next" | "runs">, copy: Copy, userId?: string | null) {
  const { next, runs } = result;
  if (next.key === "dependency" && userId && next.related?.assigneeUserId === userId) return copy.waitingOnYou;
  if (next.key === "checkRuns") return format(copy.checkRuns, { count: runs.count, error: runs.errorCode || copy.runFailure });
  return copy[next.key];
}

function Next({ result, copy }: { result: Pick<Assessment, "next" | "runs">; copy: Copy }) {
  const { userId } = useHostContext();
  const { next } = result;
  return <>{stepLabel(result, copy, userId)}
    {next.related && <> · <Link to={issuePath(next.related)}>{next.related.identifier || next.related.title}</Link></>}
    {next.approval && <> · <Link to={"/approvals/" + encodeURIComponent(next.approval.id)}>{copy.decision}</Link></>}
  </>;
}

function nextStepText(result: Pick<Assessment, "next" | "runs">, copy: Copy) {
  const { next } = result;
  return stepLabel(result, copy) + (next.related ? " (" + (next.related.identifier || next.related.title) + ")" : "");
}

function AiSuggestion({ details, language, copy, onResult }: {
  details: Details; language: string; copy: Copy; onResult: (suggestion: Suggestion) => void;
}) {
  const ai = useAi();
  const [state, setState] = useState<{ loading?: boolean; error?: boolean; result?: Suggestion }>({});
  const sources = useMemo(() => suggestionSources(details), [details]);
  const usable = ai.enabled && Boolean(details.issue.createdAt);
  // Show a stored suggestion without calling the model when the task's sources are unchanged.
  useEffect(() => {
    if (!usable) return;
    let active = true;
    ai.suggest(suggestionRequest(details, language, { cacheOnly: true })).then((result) => {
      if (active && result) { setState({ result: result as Suggestion }); onResult(result as Suggestion); }
    }, () => undefined);
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usable, details, language]);
  if (!usable) return null;
  async function requestSuggestion() {
    const force = Boolean(state.result);
    setState((previous) => ({ ...previous, loading: true, error: false }));
    try {
      const result = await ai.suggest(suggestionRequest(details, language, { force })) as Suggestion;
      setState({ result });
      onResult(result);
    } catch {
      setState((previous) => ({ ...previous, loading: false, error: true }));
    }
  }
  const { result } = state;
  return <section className="to-ai">
    <div aria-live="polite">
      {result && <>
        <h3>{copy.suggested}</h3>
        <p>{result.action}</p>
        <ul aria-label={copy.notes}>
          {sources.filter(({ id }) => result.sourceIds.includes(id)).map((source) =>
            <li key={source.id}><Link to={source.path}>{source.label}</Link></li>,
          )}
        </ul>
        <p className="to-muted">
          {copy.generatedAt} · {new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(result.createdAt))}
          {result.cached && <> · {copy.cachedNote}</>}
        </p>
      </>}
      {state.loading && <p role="status">{copy.analyzing}</p>}
      {state.error && <p role="alert">{copy.aiError}</p>}
    </div>
    <button type="button" disabled={state.loading} onClick={() => void requestSuggestion()}>{result ? copy.regenerate : copy.suggest}</button>
  </section>;
}

type Mode = "confirm" | "cancel" | "send";

function TaskActions({ details, result, copy, ownerName, aiAction, onChanged, companyOwner }: {
  companyOwner: boolean;
  details: Details; result: Assessment; copy: Copy; ownerName: (id: string) => string;
  aiAction?: string; onChanged: () => void;
}) {
  const { userId } = useHostContext();
  const { issue } = details;
  const [mode, setMode] = useState<Mode | null>(null);
  const [text, setText] = useState("");
  const [status, setStatus] = useState<"saving" | "saved" | "error" | null>(null);
  const field = useId();
  if (settled.includes(result.outcome) && !(result.outcome === "accepted" && taskOwner(issue) === userId)) return null;
  const owner = taskOwner(issue);
  const permission = humanClose(details,userId,companyOwner);
  const confirmBlocker = permission === "owner" ? (owner ? format(copy.ownerOnly, { name: ownerName(owner) }) : copy.noOwner)
    : permission === "failed" ? copy.failedFirst
    : permission === "held" ? copy.resolveFirst
    : null;
  const closed = ["done", "cancelled"].includes(issue.status);

  function start(next: Mode) {
    setMode(next);
    setStatus(null);
    setText(next === "send" ? copy.stepComment + (aiAction || nextStepText(result, copy)) : "");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = text.trim();
    if (mode !== "cancel" && !value) return;
    setStatus("saving");
    try {
      if (mode === "confirm") {
        const fresh = await getDetails(issue.companyId, issue.id, new AbortController().signal);
        if (confirmBlocker || humanClose(fresh,userId,companyOwner) !== permission ||
            fresh.issue.updatedAt !== issue.updatedAt || fresh.issue.status !== issue.status ||
            fresh.document?.latestRevisionId !== details.document?.latestRevisionId) throw new Error();
        if (permission === "confirm") {
          const body = confirmedDefinition(issue, result.definition, value, copy.confirmTitle);
          await saveDefinition(issue.id, body, details.document?.latestRevisionId ?? null);
        }
        if (issue.status !== "done") {
          await updateIssue(issue.id, { status: "done", comment: copy.confirmedComment + value });
          const after = await get<Issue>("/issues/" + issue.id);
          if (after.status !== "done") {
            setMode(null);
            onChanged();
            return;
          }
        }
      } else if (mode === "cancel") {
        await updateIssue(issue.id, { status: "cancelled", comment: value ? copy.cancelledComment + " " + value : copy.cancelledComment });
      } else if (mode === "send") {
        await addComment(issue.id, value);
      }
      setStatus("saved");
      setMode(null);
      onChanged();
    } catch {
      setStatus("error");
    }
  }

  return <section className="to-actions">
    <h3>{copy.decide}</h3>
    {!mode && <div className="to-buttons">
      <button type="button" disabled={Boolean(confirmBlocker)} aria-describedby={confirmBlocker ? field + "-why" : undefined} onClick={() => start("confirm")}>{closed ? copy.confirmDone : copy.closeTask}</button>
      <button type="button" onClick={() => start("send")}>{copy.sendStep}</button>
      {!closed && <button type="button" onClick={() => start("cancel")}>{copy.cancelTask}</button>}
    </div>}
    {!mode && confirmBlocker && <p id={field + "-why"} className="to-muted">{confirmBlocker}</p>}
    {mode && <form onSubmit={(event) => void submit(event)}>
      <label htmlFor={field}>{mode === "confirm" ? copy.evidenceLabel : mode === "cancel" ? copy.cancelReason : copy.stepLabel}</label>
      {mode === "confirm" && <p className="to-muted">{copy.evidenceHint}</p>}
      {mode === "confirm" && result.definition?.criteria.some(({ result: state }) => state === "pending") &&
        <p className="to-muted">{copy.criteria}: {result.definition.criteria.filter(({ result: state }) => state === "pending").map(({ title }) => title).join(", ")}</p>}
      <textarea id={field} rows={4} value={text} required={mode !== "cancel"} maxLength={4000} onChange={(event) => setText(event.target.value)} />
      <div className="to-buttons">
        <button type="submit" disabled={status === "saving"}>{mode === "confirm" ? copy.confirmSubmit : mode === "cancel" ? copy.cancelSubmit : copy.sendSubmit}</button>
        <button type="button" onClick={() => setMode(null)}>{copy.back}</button>
      </div>
    </form>}
    <div aria-live="polite">
      {status === "saving" && <p role="status">{copy.saving}</p>}
      {status === "saved" && <p role="status">{copy.saved}</p>}
      {status === "error" && <p role="alert">{copy.actionError}</p>}
    </div>
  </section>;
}

function TaskDialog({ companyId, id, issue, project, ownerName, close, onChecked, onSuggestion, onMutation, companyOwner }: {
  companyOwner: boolean;
  companyId: string; id: string; issue: Issue | undefined; project: string; close: () => void;
  ownerName: (id: string) => string; onChecked: (details: Details) => void;
  onSuggestion: (issueId: string, entry: AiEntry) => void; onMutation?: () => void;
}) {
  const { copy, language } = useCopy();
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [revision, setRevision] = useState(0);
  const [aiAction, setAiAction] = useState<string>();
  const { data, error } = useDetails(companyId, id, revision);
  const current = data?.issue ?? issue;
  const projectName = current?.project?.name || project;
  const result = current ? assess(current, data) : undefined;
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);
  useEffect(() => {
    if (data) onChecked(data);
  }, [data, onChecked]);
  const issueId = data?.issue.id;
  const handleSuggestion = useCallback((suggestion: Suggestion) => {
    setAiAction(suggestion.action);
    if (issueId) onSuggestion(issueId, { action: suggestion.action, createdAt: suggestion.createdAt, stale: false });
  }, [issueId, onSuggestion]);
  return <dialog ref={ref} className="to-modal" aria-labelledby={heading} onCancel={(event) => {
    event.preventDefault();
    close();
  }}>
    <header>
      <div>
        <p className="to-muted"><span translate="no">{current?.identifier}</span>{projectName && " · " + projectName}</p>
        <h2 id={heading}>{current?.title ?? copy.task}</h2>
      </div>
      <button type="button" onClick={close}>{copy.close}</button>
    </header>
    <div className="to-modal-body">
      {!data && !error && <p role="status">{copy.loading}</p>}
      {error && <div role="alert"><p>{copy.detailError}</p><button type="button" onClick={() => setRevision((value) => value + 1)}>{copy.refresh}</button></div>}
      {data && result && <>
        <section>
          <Badge outcome={result.outcome} copy={copy} />
          {result.review && <p className="to-request"><Link to={issuePath(data.issue) + "#document-coordinator-review"}>
            {result.review.coordinator.name} · {copy[result.review.decision]} · {new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(new Date(result.review.updatedAt))}
          </Link><br />{result.review.reason}</p>}
          <h3>{copy.next}</h3>
          <p><Next result={result} copy={copy} /></p>
          {result.next.owner && <p className="to-muted">{copy.owner} · {ownerName(assignment(result.next.owner))}</p>}
        </section>
        {!settled.includes(result.outcome) && <AiSuggestion details={data} language={language} copy={copy} onResult={handleSuggestion} />}
        <TaskActions details={data} result={result} copy={copy} ownerName={ownerName} aiAction={aiAction} companyOwner={companyOwner}
          onChanged={() => { setRevision((value) => value + 1); onMutation?.(); }} />
        <section>
          <h3>{copy.request}</h3>
          <p className="to-request">{data.issue.description || copy.noDescription}</p>
        </section>
        {(!result.review || data.document) && <section>
          <h3>{copy.criteria}</h3>
          {result.definition ? <>
            <ul>{result.definition.criteria.map((criterion) => <li key={criterion.title}>
              <strong>{criterion.title}</strong> · {copy[criterion.result === "failed" ? "failedCriterion" : criterion.result]}
              {criterion.evidence && <p className="to-request">{criterion.evidence}</p>}
            </li>)}</ul>
            <p className="to-muted"><Link to={issuePath(data.issue) + "#document-definition-of-done"}>{copy.examined}</Link> · {new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(new Date(result.definition.document.updatedAt))}</p>
          </> : <p>{copy.missingDefinition}</p>}
        </section>}
        {(data.children.length > 0 || Boolean(data.issue.blockedBy?.length)) && <section>
          <h3>{copy.links}</h3>
          <ul>{[...new Map([...data.children, ...(data.issue.blockedBy ?? [])].map((item) => [item.id, item])).values()].map((item) =>
            <li key={item.id}><Link to={issuePath(item)}>{item.identifier} · {item.title}</Link></li>,
          )}</ul>
        </section>}
      </>}
    </div>
    <footer>{current && <Link to={issuePath(current)}>{copy.openIssue}</Link>}</footer>
  </dialog>;
}

function Blockers({ companyId, revision, ownerName, projects, open, onReport }: {
  companyId: string; revision: number; ownerName: (id: string) => string; projects: Map<string, string>;
  open: (event: MouseEvent<HTMLAnchorElement>, id: string) => void; onReport: (value: Report | null) => void;
}) {
  const { copy, language } = useCopy();
  const labels = blockerCopy[language];
  const navigation = useHostNavigation();
  const location = useHostLocation();
  const params = new URLSearchParams(location.search);
  const search = params.get("bq") || "";
  const project = params.get("project") || "";
  const reason = params.get("reason") || "";
  const url = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    return ROUTE + "?" + next;
  };
  const filter = (key: string, value: string) => navigation.navigate(url(key, value), { replace: true });
  const [state, setState] = useState<Load<Report>>({});
  const [progress, setProgress] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000)]);
    setState({});
    setProgress("");
    onReport(null);
    scan(companyId, path => get(path, signal), { signal, onProgress: (done, total) => {
      if (!signal.aborted) setProgress(done + "/" + total);
    } }).then(data => {
      if (!controller.signal.aborted) { setState({ data }); onReport(data); }
    }, () => { if (!controller.signal.aborted) setState({ error: true }); });
    return () => controller.abort();
  }, [companyId, revision, onReport]);
  const report = state.data;
  const cases = report?.cases.filter(item => {
    const sources = [item.root, ...item.findings.map(f => f.source)];
    return (!project || sources.some(i => i.projectId === project)) &&
      (!reason || item.findings.some(f => f.reason === reason)) &&
      (!search.trim() || sources.some(i => (i.identifier + " " + i.title).toLowerCase().includes(search.trim().toLowerCase())));
  }) ?? [];
  const action = (finding: Finding) => {
    const [label, instruction] = labels.reasons[finding.reason];
    return <div key={finding.reason} className="to-finding">
      <strong>{label}</strong>
      <p>{instruction}</p>
      <Link to={issuePath(finding.source) + (finding.commentId ? "#comment-" + encodeURIComponent(finding.commentId) : "")}>
        {labels.source} · {finding.source.identifier}{["handoff", "waiting", "stuck"].includes(finding.reason) ? " · " + finding.source.title : ""}
      </Link>
      {["waiting","paused","humanReview"].includes(finding.reason) && <p className="to-muted">{copy.owner} · {ownerName(assignment(finding.source))} · {labels.activity} · {
        new Date(activityBasis(finding.source)).toLocaleString(language, { dateStyle: "medium", timeStyle: "short" })}</p>}
      {finding.reason === "stuck" && <p className="to-muted">{copy.owner} · {ownerName(assignment(finding.source))} · {
        format(labels.failures, { count: stuckRuns(finding.source.recentRuns).count, error: stuckRuns(finding.source.recentRuns).errorCode || copy.runFailure })}</p>}
    </div>;
  };
  return <section className="to-blockers">
    <h2>{labels.title}</h2><p className="to-muted">{labels.hint}</p>
    <div className="to-filters">
      <label>{copy.search}<input name="blocker-search" type="search" autoComplete="off" placeholder={copy.searchHint}
        value={search} onChange={event => filter("bq", event.target.value)} /></label>
      <label>{copy.project}<select value={project} onChange={event => filter("project", event.target.value)}>
        <option value="">{copy.allProjects}</option>
        {[...projects].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>{labels.kind}<select value={reason} onChange={event => filter("reason", event.target.value)}>
        <option value="">{labels.all}</option>
        {Object.entries(labels.reasons).map(([key, value]) => <option key={key} value={key}>{value[0]}</option>)}
      </select></label>
    </div>
    {state.error && <p role="alert">{labels.noData}</p>}
    {!report && !state.error && <p role="status">{labels.pendingScan} <span aria-hidden="true">{progress}</span></p>}
    {report && <>
      {report.partial && <p role="alert">{labels.partial}</p>}
      <p role="status" className="to-muted">{labels.checked} · {report.checked} &nbsp; {labels.cases} · {cases.length}</p>
      <ol className="to-list">
        {cases.map(item => {
          const i = item.root;
          const matches = item.findings.slice().sort((a,b) => Number(b.reason === reason) - Number(a.reason === reason));
          return <li key={i.id} className="to-case">
            <div className="to-row-task">
              <span className="to-badge" data-priority={item.priority}>{labels.priority[item.priority]}</span>
              <p className="to-muted">{i.identifier} · {projects.get(i.projectId ?? "") ?? copy.noProject}</p>
              <a href={navigation.resolveHref(url("task", i.id))} onClick={event => open(event, i.id)}>{i.title}</a>
              <p className="to-muted">{copy.owner} · {ownerName(assignment(i))}</p>
              <p className="to-muted">{labels.activity} · {new Date(item.since).toLocaleString(language, {dateStyle:"medium", timeStyle:"short"})}</p>
              {item.pending > 0 && <p>{labels.pending} · {item.pending}</p>}
            </div>
            <div>{action(matches[0])}
              {matches.length > 1 && <details><summary>{labels.expand} ({matches.length - 1})</summary>
                {matches.slice(1).map(action)}
              </details>}
            </div>
          </li>;
        })}
      </ol>
      {!cases.length && !report.partial && <p>{labels.empty}</p>}
      <p className="to-muted">{labels.scopeHint}</p>
    </>}
  </section>;
}

export function OutcomesPage() {
  const { companyId } = useHostContext();
  return companyId ? <CompanyOutcomes key={companyId} companyId={companyId} /> : <NoCompany />;
}

function NoCompany() {
  const { copy } = useCopy();
  return <p>{copy.selectCompany}</p>;
}

type List = { key: string; issues: Issue[]; more: boolean; loading: boolean; error?: true };

function CompanyOutcomes({ companyId }: { companyId: string }) {
  const { userId } = useHostContext();
  const { copy, language } = useCopy();
  const navigation = useHostNavigation();
  const location = useHostLocation();
  const ai = useAi();
  const query = new URLSearchParams(location.search);
  const term = query.get("q") || "";
  const projectId = query.get("project") || "";
  const resultFilter = query.get("outcome") || "";
  const ownerId = query.get("owner") || "";
  const period = query.get("period") || "recent";
  const activeId = query.get("task") || "";
  const isReview = query.get("view") === "blockers";
  const labels = blockerCopy[language];
  const [report, setReport] = useState<Report | null>(null);
  const [revision, setRevision] = useState(0);
  const [searchTerm, setSearchTerm] = useState(term);
  const [meta, setMeta] = useState<Load<Meta>>({});
  const [list, setList] = useState<List>({ key: "", issues: [], more: false, loading: true });
  const [target, setTarget] = useState({ count: pageSize, budget: autoPages });
  const [checked, setChecked] = useState<Record<string, Details>>({});
  const [contexts, setContexts] = useState<Record<string, Context>>({});
  const [suggestions, setSuggestions] = useState<Record<string, AiEntry>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const pager = useRef<{ key: string; streams: Stream[]; controller: AbortController; loading: boolean }>(null);
  const bulkController = useRef<AbortController>(null);
  const aiRequested = useRef(new Set<string>());
  const trigger = useRef<HTMLAnchorElement | null>(null);
  const openedInList = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearchTerm(term), 300);
    return () => clearTimeout(timer);
  }, [term]);

  useEffect(() => {
    const controller = new AbortController();
    getMeta(companyId, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setMeta({ data }); },
      () => { if (!controller.signal.aborted) setMeta({ error: true }); },
    );
    return () => controller.abort();
  }, [companyId, revision]);

  const loadPage = useCallback(async () => {
    const state = pager.current;
    if (!state || state.loading || !hasMore(state.streams)) return;
    const { key, controller } = state;
    state.loading = true;
    setList((previous) => previous.key === key ? { ...previous, loading: true } : previous);
    try {
      const page = await nextPage(state.streams, pageSize,
        (params, offset, limit) => fetchIssuePage(companyId, params, offset, limit, controller.signal));
      if (controller.signal.aborted) return;
      setList((previous) => {
        if (previous.key !== key) return previous;
        const issues = new Map(previous.issues.map((issue) => [issue.id, issue]));
        for (const issue of page) issues.set(issue.id, issue);
        return { key, issues: [...issues.values()], more: hasMore(state.streams), loading: false };
      });
      // Blocker assignments and run histories refine the next step once the rows are visible.
      void pageContexts(companyId, page, controller.signal, (id, context) => {
        setContexts((previous) => ({ ...previous, [id]: context }));
      }).catch(() => undefined);
      // Review documents refine the outcome badges after the rows are visible.
      void checkRecordedDefinitions(companyId, page, controller.signal, (details) => {
        setChecked((previous) => ({ ...previous, [details.issue.id]: details }));
      }).catch(() => undefined);
    } catch {
      if (!controller.signal.aborted) setList((previous) => previous.key === key ? { ...previous, loading: false, error: true } : previous);
    } finally {
      state.loading = false;
    }
  }, [companyId]);

  const queryKey = JSON.stringify([projectId, searchTerm, resultFilter, period, revision, isReview]);
  useEffect(() => {
    if (isReview) { pager.current = null; return; }
    const controller = new AbortController();
    const specs = streamSpecs({ projectId, q: searchTerm, outcome: resultFilter, period }, new Date(Date.now() - fourWeeks));
    pager.current = { key: queryKey, streams: createStreams(specs), controller, loading: false };
    setChecked({});
    setList({ key: queryKey, issues: [], more: true, loading: true });
    setTarget({ count: pageSize, budget: autoPages });
    void loadPage();
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryKey, loadPage]);

  // Load stored AI suggestions for newly listed tasks.
  useEffect(() => {
    if (!ai.enabled) return;
    const pending = list.issues.filter((issue) => issue.createdAt && !aiRequested.current.has(issue.id));
    if (!pending.length) return;
    pending.forEach(({ id }) => aiRequested.current.add(id));
    for (let offset = 0; offset < pending.length; offset += 100) {
      const items = pending.slice(offset, offset + 100).map((issue) => ({ id: issue.id, createdAt: issue.createdAt, basis: activityBasis(issue) }));
      ai.cached({ items }).then((result) => {
        setSuggestions((previous) => ({ ...previous, ...(result as Record<string, AiEntry>) }));
      }, () => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ai.enabled, list.issues]);

  useEffect(() => {
    if (activeId || !trigger.current) return;
    const target = trigger.current.isConnected ? trigger.current : heading.current;
    target?.focus({ preventScroll: true });
    trigger.current = null;
    openedInList.current = false;
  }, [activeId]);

  const onChecked = useCallback((data: Details) => {
    setChecked((previous) => ({ ...previous, [data.issue.id]: data }));
  }, []);
  const onSuggestion = useCallback((issueId: string, entry: AiEntry) => {
    setSuggestions((previous) => ({ ...previous, [issueId]: entry }));
  }, []);

  const projects = new Map(meta.data?.projects.map((project) => [project.id, project.name]));
  const owners = new Map([...(meta.data?.agents ?? []), ...(meta.data?.people ?? [])].map(({ id, name }) => [id, name]));
  const ownerName = (id: string) => id ? owners.get(id) ?? copy.unknownOwner : copy.unassigned;
  const current = list.key === queryKey;
  const coordinator = coordinatorFor(companyId, meta.data?.agents ?? []);
  const items = (current ? list.issues : []).map((listed) => {
    const detail = checked[listed.id];
    const issue = detail?.issue ?? listed;
    const assessment = assess(issue, detail, contexts[listed.id] ?? detail?.context);
    if (assessment.next.key === "collectEvidence" && coordinator) assessment.next.owner = { assigneeAgentId: coordinator.id };
    return { issue, ...assessment };
  }).filter(({ outcome, next }) => {
    if (resultFilter && outcome !== resultFilter) return false;
    if (ownerId && (assignment(next.owner) || "unassigned") !== ownerId) return false;
    return true;
  }).sort((a, b) => Date.parse(activityBasis(b.issue)) - Date.parse(activityBasis(a.issue)));
  const selectedIssue = (isReview ? report?.cases.map(item => item.root) ?? [] : list.issues)
    .find(({ id, identifier }) => activeId === id || activeId === identifier);

  // Keep loading server pages while client-side filters leave fewer rows than requested.
  useEffect(() => {
    if (!current || list.loading || list.error || !list.more || items.length >= target.count || target.budget <= 0) return;
    setTarget((previous) => ({ ...previous, budget: previous.budget - 1 }));
    void loadPage();
  }, [current, list.loading, list.error, list.more, items.length, target, loadPage]);

  const refreshSuggestion = useCallback(async (issue: Issue, signal?: AbortSignal) => {
    setBusy((previous) => ({ ...previous, [issue.id]: true }));
    try {
      const details = await getDetails(companyId, issue.id, signal ?? new AbortController().signal, true);
      if (!details.issue.createdAt) return;
      const result = await ai.suggest(suggestionRequest(details, language, { force: true })) as Suggestion;
      setSuggestions((previous) => ({ ...previous, [issue.id]: { action: result.action, createdAt: result.createdAt, stale: false } }));
    } finally {
      setBusy((previous) => ({ ...previous, [issue.id]: false }));
    }
  }, [ai, companyId, language]);

  async function refreshAll() {
    const targets = items.filter(({ outcome }) => !settled.includes(outcome)).map(({ issue }) => issue);
    const controller = new AbortController();
    bulkController.current = controller;
    setBulk({ done: 0, total: targets.length });
    for (const [index, issue] of targets.entries()) {
      if (controller.signal.aborted) break;
      await refreshSuggestion(issue, controller.signal).catch(() => undefined);
      setBulk({ done: index + 1, total: targets.length });
    }
    setBulk(null);
  }

  function to(key: string, value: string) {
    const params = new URLSearchParams(location.search);
    if (value) params.set(key, value);
    else params.delete(key);
    return ROUTE + (params.size ? "?" + params.toString() : "");
  }

  function filter(key: string, value: string) {
    navigation.navigate(to(key, value), { replace: true });
  }

  function open(event: MouseEvent<HTMLAnchorElement>, id: string) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    trigger.current = event.currentTarget;
    openedInList.current = true;
    navigation.navigate(to("task", id));
  }

  function close() {
    if (openedInList.current) window.history.back();
    else navigation.navigate(to("task", ""), { replace: true });
  }

  function reload() {
    bulkController.current?.abort();
    aiRequested.current.clear();
    setChecked({});
    setContexts({});
    setSuggestions({});
    setRevision((value) => value + 1);
  }

  return <main className="to-page">
    <style>{styles}</style>
    <header className="to-heading">
      <div><h1 ref={heading} tabIndex={-1}>{copy.title}</h1><p className="to-muted">{copy.subtitle}</p></div>
      <div className="to-buttons">
        {ai.enabled && !isReview && (bulk
          ? <button type="button" onClick={() => bulkController.current?.abort()}>{copy.stop}</button>
          : <button type="button" disabled={!items.length} onClick={() => void refreshAll()}>{copy.refreshAllAi}</button>)}
        <button type="button" onClick={reload}>{copy.refresh}</button>
      </div>
    </header>
    <nav className="to-tabs" aria-label={copy.title}>
      <a {...navigation.linkProps(to("view", ""))} aria-current={!isReview ? "page" : undefined}>{labels.tasks}</a>
      <a {...navigation.linkProps(to("view", "blockers"))} aria-current={isReview ? "page" : undefined}>{labels.blockers}</a>
    </nav>
    {isReview ? <Blockers companyId={companyId} revision={revision} projects={projects}
      ownerName={ownerName} open={open} onReport={setReport} /> : <>
    <div className="to-filters">
      <label>{copy.search}<input name="search" type="search" autoComplete="off" placeholder={copy.searchHint} value={term} onChange={(event) => filter("q", event.target.value)} /></label>
      <label>{copy.project}<select name="project" value={projectId} onChange={(event) => filter("project", event.target.value)}>
        <option value="">{copy.allProjects}</option>
        {[...projects].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>{copy.result}<select name="outcome" value={resultFilter} onChange={(event) => filter("outcome", event.target.value)}>
        <option value="">{copy.allResults}</option>
        {outcomes.map((outcome) => <option key={outcome} value={outcome}>{copy[outcome]}</option>)}
      </select></label>
      <label>{copy.owner}<select name="owner" value={ownerId} onChange={(event) => filter("owner", event.target.value)}>
        <option value="">{copy.allOwners}</option><option value="unassigned">{copy.unassigned}</option>
        {[...owners].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label>{copy.timeframe}<select name="period" value={period} onChange={(event) => filter("period", event.target.value)}>
        <option value="recent">{copy.recent}</option><option value="all">{copy.anyTime}</option>
      </select></label>
    </div>
    <div aria-live="polite">{bulk && <p role="status">{format(copy.refreshingAi, bulk)}</p>}</div>
    {current && list.error && !list.issues.length && <p role="alert">{copy.overviewError}</p>}
    {(!current || (list.loading && !list.issues.length)) && <p role="status">{copy.loading}</p>}
    {current && list.issues.length > 0 && <>
      <p className="to-muted to-caption">{copy.presentation} {format(copy.loadedCount, { count: list.issues.length })}{list.more && " · " + copy.moreAvailable}</p>
      {!items.length && !list.loading ? <p role="status">{copy.empty}</p> : <ul className="to-list">
        {items.map(({ issue, outcome, next, runs, review }) => {
          const project = projects.get(issue.projectId ?? "");
          const suggestion = suggestions[issue.id];
          const stale = suggestion?.stale;
          return <li key={issue.id} className="to-row">
            <div className="to-row-task">
              <p className="to-muted"><span translate="no">{issue.identifier}</span>{project && " · " + project}</p>
              <a href={navigation.resolveHref(to("task", issue.id))} onClick={(event) => open(event, issue.id)}>{issue.title}</a>
            </div>
            <div><Badge outcome={outcome} copy={copy} />
              {review && <p className="to-muted">{review.coordinator.name}{outcome !== review.decision && " · " + copy[review.decision]}</p>}
            </div>
            <div>
              {review && <p className="to-request">{review.reason}</p>}
              {outcome !== "accepted" && <Next result={{ next, runs }} copy={copy} />}
              {next.owner && <p className="to-muted">{ownerName(assignment(next.owner))}</p>}
              {suggestion && !settled.includes(outcome) && <p className="to-ai-line" data-stale={stale || undefined}>
                <span className="to-muted">{copy.suggested}{stale && " · " + copy.outdated}:</span> {suggestion.action}
              </p>}
            </div>
            <div className="to-row-tools">
              {ai.enabled && !settled.includes(outcome) && issue.createdAt &&
                <button type="button" className="to-icon" title={copy.refreshAi} aria-label={copy.refreshAi + ": " + issue.title}
                  disabled={busy[issue.id] || Boolean(bulk)} onClick={() => void refreshSuggestion(issue).catch(() => undefined)}>
                  <span aria-hidden="true" data-spin={busy[issue.id] || undefined}>↻</span>
                </button>}
            </div>
          </li>;
        })}
      </ul>}
      {list.loading && <p role="status">{copy.loadingMore}</p>}
      {list.error && <p role="alert">{copy.overviewError}</p>}
      {list.more && !list.loading && <button className="to-more" type="button"
        onClick={() => setTarget({ count: items.length + pageSize, budget: autoPages })}>{copy.showMore}</button>}
    </>}
    </>}
    {activeId && <TaskDialog key={activeId} companyId={companyId} id={activeId} issue={selectedIssue}
      companyOwner={Boolean(userId && meta.data?.companyOwners.includes(userId))}
      project={projects.get(selectedIssue?.projectId ?? "") ?? ""} ownerName={ownerName} close={close}
      onChecked={onChecked} onSuggestion={onSuggestion} onMutation={isReview ? reload : undefined} />}
  </main>;
}

export function IssueOutcome() {
  const { companyId, entityId } = useHostContext();
  const { copy } = useCopy();
  const result = useDetails(companyId ?? "", entityId ?? "", 0, false);
  const assessment = result.data ? assess(result.data.issue, result.data) : null;
  if (!companyId || !entityId) return null;
  return <section className="to-inline">
    <style>{styles}</style>
    <h3>{copy.result}</h3>
    {assessment && <><Badge outcome={assessment.outcome} copy={copy} />{assessment.review && <p>{assessment.review.coordinator.name} · {assessment.review.reason}</p>}<p><Next result={assessment} copy={copy} /></p></>}
    <Link to={ROUTE + "?task=" + encodeURIComponent(entityId)}>{copy.title}</Link>
  </section>;
}
