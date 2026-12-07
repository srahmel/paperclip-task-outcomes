import { useHostContext, useHostLocation, useHostNavigation, usePluginAction, usePluginData } from "@paperclipai/plugin-sdk/ui";
import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { getBoard, getDetails, type Board } from "./api.ts";
import { ROUTE } from "./manifest.ts";
import { assess, suggestionSources, type Details, type Issue, type Outcome, type Related } from "./outcomes.ts";
import { de, en } from "./strings.ts";
import styles from "./ui.css";

type Copy = typeof en;
type Load<T> = { data?: T; error?: true };
const outcomes: Outcome[] = ["open", "verification", "unverified", "verified", "failed", "cancelled"];
const pageSize = 45;
const fourWeeks = 28 * 24 * 60 * 60 * 1000;

function useCopy() {
  const [language, setLanguage] = useState(document.documentElement.lang);
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setLanguage(root.lang));
    observer.observe(root, { attributes: true, attributeFilter: ["lang"] });
    return () => observer.disconnect();
  }, []);
  const german = language.toLowerCase().startsWith("de");
  return { copy: german ? de : en, language: german ? "de" : "en" };
}

function issuePath(issue: Pick<Issue, "identifier" | "id">) {
  return "/issues/" + encodeURIComponent(issue.identifier || issue.id);
}

function Link({ to, children }: { to: string; children: ReactNode }) {
  const navigation = useHostNavigation();
  return <a {...navigation.linkProps(to)}>{children}</a>;
}

export function OutcomesSidebar() {
  const { copy } = useCopy();
  const navigation = useHostNavigation();
  return <a {...navigation.linkProps(ROUTE)} className="flex items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent">
    <span aria-hidden="true">✓</span>{copy.title}
  </a>;
}

export function OutcomesToolbarLink() {
  const { companyId } = useHostContext();
  const { copy } = useCopy();
  const location = useHostLocation();
  const navigation = useHostNavigation();
  if (!companyId) return null;

  const active = location.pathname.replace(/\/$/, "") === navigation.resolveHref(ROUTE);
  return <a
    {...navigation.linkProps(ROUTE)}
    aria-current={active ? "page" : undefined}
    aria-label={copy.title}
    title={copy.title}
    className={`inline-flex min-h-11 shrink-0 touch-manipulation items-center justify-center whitespace-nowrap rounded-md border border-border px-2 text-sm font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring md:px-3${active ? " bg-accent" : ""}`}
  >
    <span className="md:hidden">{copy.shortTitle}</span>
    <span className="hidden md:inline">{copy.title}</span>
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

type Assessment = ReturnType<typeof assess>;

function Badge({ outcome, copy }: { outcome: Outcome; copy: Copy }) {
  return <span className="to-badge" data-outcome={outcome}>{copy[outcome]}</span>;
}

function Next({ next, copy }: { next: Assessment["next"]; copy: Copy }) {
  return <>{copy[next.key]}
    {next.related && <> · <Link to={issuePath(next.related)}>{next.related.identifier || next.related.title}</Link></>}
    {next.approval && <> · <Link to={"/approvals/" + encodeURIComponent(next.approval.id)}>{copy.decision}</Link></>}
  </>;
}

function AiSuggestion({ details, language, copy }: { details: Details; language: string; copy: Copy }) {
  const { data: enabled } = usePluginData<boolean>("suggestion-available");
  const suggest = usePluginAction("suggest");
  const [state, setState] = useState<{ loading?: boolean; error?: boolean; action?: string; ids?: string[] }>({});
  const sources = useMemo(() => suggestionSources(details), [details]);
  if (!enabled) return null;
  async function requestSuggestion() {
    setState({ loading: true });
    try {
      const { action, sourceIds } = await suggest({
        language, sources: sources.map(({ id, text }) => ({ id, text })),
      }) as { action: string; sourceIds: string[] };
      setState({ action, ids: sourceIds });
    } catch {
      setState({ error: true });
    }
  }
  return <section className="to-ai">
    <button type="button" disabled={state.loading} onClick={() => void requestSuggestion()}>{copy.suggest}</button>
    <div aria-live="polite">
      {state.loading && <p>{copy.analyzing}</p>}
      {state.error && <p role="alert">{copy.aiError}</p>}
      {state.action && <>
        <h3>{copy.suggested}</h3>
        <p>{state.action}</p>
        <ul aria-label={copy.notes}>
          {sources.filter(({ id }) => state.ids?.includes(id)).map((source) =>
            <li key={source.id}><Link to={source.path}>{source.label}</Link></li>,
          )}
        </ul>
      </>}
    </div>
  </section>;
}

function TaskDialog({ companyId, id, issue, project, ownerName, close, onChecked }: {
  companyId: string; id: string; issue: Issue | undefined; project: string; close: () => void;
  ownerName: (id: string) => string; onChecked: (details: Details) => void;
}) {
  const { copy, language } = useCopy();
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [revision, setRevision] = useState(0);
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
          <h3>{copy.next}</h3>
          <p><Next next={result.next} copy={copy} /></p>
          {result.next.owner && <p className="to-muted">{copy.owner} · {ownerName(assignment(result.next.owner))}</p>}
        </section>
        {!["verified", "cancelled"].includes(result.outcome) && <AiSuggestion key={revision} details={data} language={language} copy={copy} />}
        <section>
          <h3>{copy.request}</h3>
          <p className="to-request">{data.issue.description || copy.noDescription}</p>
        </section>
        <section>
          <h3>{copy.criteria}</h3>
          {result.definition ? <>
            <ul>{result.definition.criteria.map((criterion) => <li key={criterion.title}>
              <strong>{criterion.title}</strong> · {copy[criterion.result === "failed" ? "failedCriterion" : criterion.result]}
              {criterion.evidence && <p className="to-request">{criterion.evidence}</p>}
            </li>)}</ul>
            <p className="to-muted"><Link to={issuePath(data.issue) + "#document-definition-of-done"}>{copy.examined}</Link> · {new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(new Date(result.definition.document.updatedAt))}</p>
          </> : <p>{copy.missingDefinition}</p>}
        </section>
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

export function OutcomesPage() {
  const { companyId } = useHostContext();
  return companyId ? <CompanyOutcomes key={companyId} companyId={companyId} /> : <NoCompany />;
}

function NoCompany() {
  const { copy } = useCopy();
  return <p>{copy.selectCompany}</p>;
}

function CompanyOutcomes({ companyId }: { companyId: string }) {
  const { copy } = useCopy();
  const navigation = useHostNavigation();
  const location = useHostLocation();
  const query = new URLSearchParams(location.search);
  const term = query.get("q") || "";
  const projectId = query.get("project") || "";
  const resultFilter = query.get("outcome") || "";
  const ownerId = query.get("owner") || "";
  const period = query.get("period") || "recent";
  const activeId = query.get("task") || "";
  const [revision, setRevision] = useState(0);
  const [limit, setLimit] = useState(pageSize);
  const [loaded, setLoaded] = useState<{ revision: number; value: Load<Board> }>();
  const [checked, setChecked] = useState<Record<string, Details>>({});
  const trigger = useRef<HTMLAnchorElement | null>(null);
  const openedInList = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    getBoard(companyId, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setLoaded({ revision, value: { data } }); },
      () => { if (!controller.signal.aborted) setLoaded({ revision, value: { error: true } }); },
    );
    return () => controller.abort();
  }, [companyId, revision]);
  useEffect(() => {
    if (activeId || !trigger.current) return;
    const target = trigger.current.isConnected ? trigger.current : heading.current;
    target?.focus({ preventScroll: true });
    trigger.current = null;
    openedInList.current = false;
  }, [activeId]);
  const onChecked = useMemo(() => (data: Details) => {
    setChecked((previous) => ({ ...previous, [data.issue.id]: data }));
  }, []);
  const board = loaded?.revision === revision ? loaded.value : {};
  const projects = new Map(board.data?.projects.map((project) => [project.id, project.name]));
  const owners = new Map([...(board.data?.agents ?? []), ...(board.data?.people ?? [])].map(({ id, name }) => [id, name]));
  const ownerName = (id: string) => id ? owners.get(id) ?? copy.unknownOwner : copy.unassigned;
  const items = (board.data?.issues ?? []).map((issue) => {
    const detail = checked[issue.id] ?? board.data?.verifiedSources[issue.id];
    return { issue, ...assess(detail?.issue ?? issue, detail) };
  }).filter(({ issue, outcome, next }) => {
    if (projectId && issue.projectId !== projectId) return false;
    if (resultFilter && outcome !== resultFilter) return false;
    if (ownerId && (assignment(next.owner) || "unassigned") !== ownerId) return false;
    const historical = ["done", "cancelled"].includes(issue.status);
    if (period === "recent" && historical && Date.parse(issue.lastActivityAt ?? issue.updatedAt) < Date.now() - fourWeeks) return false;
    const haystack = [issue.identifier, issue.title, projects.get(issue.projectId ?? "")].join(" ").toLocaleLowerCase();
    return haystack.includes(term.trim().toLocaleLowerCase());
  }).sort((a, b) => Date.parse(b.issue.lastActivityAt ?? b.issue.updatedAt) - Date.parse(a.issue.lastActivityAt ?? a.issue.updatedAt));
  const selectedIssue = board.data?.issues.find(({ id, identifier }) => activeId === id || activeId === identifier);

  function to(key: string, value: string) {
    const params = new URLSearchParams(location.search);
    if (value) params.set(key, value);
    else params.delete(key);
    return ROUTE + (params.size ? "?" + params.toString() : "");
  }

  function filter(key: string, value: string) {
    setLimit(pageSize);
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

  return <main className="to-page">
    <style>{styles}</style>
    <header className="to-heading">
      <div><h1 ref={heading} tabIndex={-1}>{copy.title}</h1><p className="to-muted">{copy.subtitle}</p></div>
      <button type="button" onClick={() => { setChecked({}); setRevision((value) => value + 1); }}>{copy.refresh}</button>
    </header>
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
    {board.error && <p role="alert">{copy.overviewError}</p>}
    {!board.data && !board.error && <p role="status">{copy.loading}</p>}
    {board.data && <>
      <p className="to-muted to-caption">{copy.presentation}</p>
      {!items.length ? <p role="status">{copy.empty}</p> : <ul className="to-list">
        {items.slice(0, limit).map(({ issue, outcome, next }) => {
          const project = projects.get(issue.projectId ?? "");
          return <li key={issue.id} className="to-row">
            <div className="to-row-task">
              <p className="to-muted"><span translate="no">{issue.identifier}</span>{project && " · " + project}</p>
              <a href={navigation.resolveHref(to("task", issue.id))} onClick={(event) => open(event, issue.id)}>{issue.title}</a>
            </div>
            <div><Badge outcome={outcome} copy={copy} /></div>
            <div><Next next={next} copy={copy} />
              {next.owner && <p className="to-muted">{ownerName(assignment(next.owner))}</p>}
            </div>
          </li>;
        })}
      </ul>}
      {items.length > limit && <button className="to-more" type="button" onClick={() => setLimit((value) => value + pageSize)}>{copy.showMore}</button>}
    </>}
    {activeId && <TaskDialog key={activeId} companyId={companyId} id={activeId} issue={selectedIssue}
      project={projects.get(selectedIssue?.projectId ?? "") ?? ""} ownerName={ownerName} close={close} onChecked={onChecked} />}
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
    {assessment && <><Badge outcome={assessment.outcome} copy={copy} /><p><Next next={assessment.next} copy={copy} /></p></>}
    <Link to={ROUTE + "?task=" + encodeURIComponent(entityId)}>{copy.title}</Link>
  </section>;
}
