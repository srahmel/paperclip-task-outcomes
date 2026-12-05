"use strict";

const outcomes = {
  open: "Open",
  pending: "Verification pending",
  unverified: "Completion unverified",
  verified: "Verified",
  failed: "Failed / rolled back",
  closed: "Closed without delivery",
};

const topics = [
  {
    id: "DEMO-241", title: "Checkout on staging", outcome: "open", owner: "Alex", project: "Checkout", older: true,
    next: "Verify the temporary test login",
    why: "Alex is running the login check. The signed-in checkout test can start as soon as the account works.",
    activity: "In progress", tone: "running",
    request: "Validate the checkout on staging, including signed-in bookings.",
    criteria: [
      ["verified", "Staging deployment", "The running build matched the approved revision."],
      ["open", "Signed-in bookings", "The checkout test needs a working test account."],
    ],
    sources: [
      ["DEMO-254 · Test login", "Active run assigned to Alex. Expected evidence is a successful staging login with the temporary account."],
      ["DEMO-246 · Deployment report", "The target revision was read back from staging."],
      ["DEMO-256 · Related ticket", "The duplicate follows DEMO-241. Its work is tracked on the original request."],
    ],
  },
  {
    id: "DEMO-259", title: "Restart the test service", outcome: "open", owner: "Sam", project: "Platform",
    next: "Review the existing access approval",
    why: "Morgan is waiting for approval to create the persistent test database and its service role.",
    activity: "Needs your decision", tone: "waiting", needsMe: true,
    request: "Restore the service on the test server and verify steady operation.",
    criteria: [
      ["verified", "Fix tested", "The candidate passed the isolated startup test."],
      ["open", "Test service restarted", "Database setup requires the existing approval."],
    ],
    sources: [
      ["DEMO-259 · Pending approval", "Authorize the test database and service role. Morgan then restarts the service and verifies it for fifteen minutes."],
      ["DEMO-260 · Startup test", "The approved test candidate passed the isolated startup check."],
    ],
  },
  {
    id: "DEMO-268", title: "Terms on staging", outcome: "pending", owner: "Riley", project: "Checkout",
    next: "Check the signed-in booking flow",
    why: "Staging serves the intended revision. The final browser test remains due.",
    activity: "Ready for review", tone: "running",
    request: "Update the terms on staging and verify the booking flow there.",
    criteria: [
      ["verified", "Revision on staging", "The deployment report records the running revision."],
      ["pending", "Booking flow verified", "A signed-in end-to-end check is still due."],
    ],
    sources: [["DEMO-269 · Staging report", "Deployment and server checks passed. Browser verification remains open."]],
  },
  {
    id: "DEMO-274", title: "Publish the assistant update", outcome: "failed", owner: "Riley", project: "Assistants",
    next: "Confirm the corrected release candidate",
    why: "The production smoke test failed and recovery was verified. Riley needs the corrected candidate before review can resume.",
    activity: "Team follow-up", tone: "waiting",
    request: "Publish the approved assistant build to production and verify the live app.",
    criteria: [
      ["failed", "App loads in production", "The deployed build did not load. The previous build is running again."],
    ],
    sources: [["DEMO-274 · Recovery report", "The smoke test failed. The previous production build was restored and checked."]],
  },
  {
    id: "DEMO-280", title: "Weekly maintenance", outcome: "unverified", owner: "Morgan",
    next: "Confirm which updates were applied",
    why: "The task was closed after inspection. The record does not establish which requested updates are running.",
    activity: "Evidence needed", tone: "waiting",
    request: "Apply compatible, verified updates to the test instance.",
    criteria: [["unverified", "Installed versions", "The task contains an inventory without a post-update readback."]],
    sources: [["DEMO-280 · Maintenance report", "Compatibility checks are documented. A post-install verification is missing."]],
  },
  {
    id: "DEMO-287", title: "Language switch verified in testing", outcome: "verified", taskOwner: "Morgan", project: "Assistants",
    next: "No action due",
    why: "The planned change and live checks are complete. Expanded help text is a separate request.",
    activity: "Complete", tone: "verified",
    request: "Deploy the reviewed locale fix and verify the language switch in the test environment.",
    criteria: [
      ["verified", "Reviewed version running in test", "The running revision matched the reviewed artifact."],
      ["verified", "Language switch works", "The browser check passed in both languages."],
    ],
    sources: [
      ["DEMO-287 · Test verification", "The running revision and both language checks passed."],
      ["DEMO-288 · Related follow-up", "Expanded help text has its own scope and review."],
    ],
  },
  {
    id: "DEMO-290", title: "Move the sandbox database", outcome: "closed", taskOwner: "Riley", project: "Platform", older: true,
    next: "No action due",
    why: "The operator cancelled the migration after the capacity review.",
    activity: "Cancelled", tone: "closed",
    request: "Migrate the sandbox database to the test server.",
    criteria: [["closed", "Migration verified", "The approved scope was cancelled before execution."]],
    sources: [["DEMO-290 · Cancellation", "The operator closed the request after finding insufficient capacity."]],
  },
];

const nextLoginState = {
  next: "Run the signed-in checkout test",
  why: "The temporary account passed the login check. Alex can now run the remaining checkout tests on staging.",
  activity: "Ready to continue",
  criteria: [
    ["verified", "Staging deployment", "The running build matched the approved revision."],
    ["verified", "Temporary login", "The test account signed in successfully."],
    ["open", "Signed-in bookings", "The complete staging checkout test can now run."],
  ],
  sources: [
    ["DEMO-254 · Test login", "Previewed update: the check completed and the test account signed in successfully."],
    ...topics[0].sources.slice(1),
  ],
};

const $ = (id) => document.getElementById(id);
const make = (tag, content, className) => {
  const element = document.createElement(tag);
  if (content) element.textContent = content;
  if (className) element.className = className;
  return element;
};

const views = {
  open: (topic) => ["open", "pending", "failed"].includes(topic.outcome),
  mine: (topic) => topic.needsMe,
  unverified: (topic) => topic.outcome === "unverified",
  verified: (topic) => topic.outcome === "verified",
  all: () => true,
};
const filterFields = ["project", "owner", "period"];
const detail = $("detail");
let renderedQueue;
let returningToList = false;

function defaultPeriod(view) {
  return ["verified", "unverified"].includes(view) ? "recent" : "";
}

function readState() {
  const params = new URLSearchParams(location.hash.slice(1));
  const requestedView = params.get("view");
  const view = Object.hasOwn(views, requestedView) ? requestedView : "open";
  return {
    view,
    query: params.get("q") || "",
    issue: params.get("issue") || "",
    project: params.get("project") || "",
    owner: params.get("owner") || "",
    period: params.get("period") ?? defaultPeriod(view),
    scenario: params.get("scenario"),
    preview: params.get("preview") === "login",
  };
}

function stateHash(state) {
  const params = new URLSearchParams();
  params.set("view", state.view);
  if (state.query) params.set("q", state.query);
  if (state.issue) params.set("issue", state.issue);
  for (const field of filterFields) {
    if (state[field] !== (field === "period" ? defaultPeriod(state.view) : "")) params.set(field, state[field]);
  }
  if (state.scenario) params.set("scenario", state.scenario);
  if (state.preview) params.set("preview", "login");
  return "#" + params.toString();
}

function navigate(changes, { replace = false } = {}) {
  const current = readState();
  const next = { ...current, ...changes };
  const hash = stateHash(next);
  if (hash !== location.hash) {
    if (replace) {
      history.replaceState(next.issue ? history.state : null, "", hash);
    } else {
      const taskList = !current.issue && next.issue ? { taskList: stateHash(current) } : null;
      history.pushState(taskList, "", hash);
    }
  }
  render();
}

function outcomeBadge(outcome) {
  return make("span", outcomes[outcome], "outcome " + outcome);
}

function topicRow(topic, state) {
  const row = make("tr");
  const title = make("th");
  title.scope = "row";
  const link = make("a", topic.title, "topic-link");
  link.href = stateHash({ ...state, issue: topic.id });
  link.dataset.issue = topic.id;
  link.setAttribute("aria-haspopup", "dialog");
  const metadata = make("span", "", "topic-meta");
  const identifier = make("small", topic.id);
  identifier.translate = false;
  metadata.append(identifier);
  if (topic.project) {
    const project = make("small");
    project.append(make("span", "Project: ", "sr-only"), topic.project);
    metadata.append(project);
  }
  link.append(metadata);
  title.append(link);
  const next = make("td", "", "next-column");
  next.append(make("div", topic.next, "next-text"), make("small", topic.activity, "tone-" + topic.tone));
  const owner = make("td", topic.owner || "—", "owner");
  const outcome = make("td");
  outcome.append(outcomeBadge(topic.outcome));
  row.append(title, next, owner, outcome);
  return row;
}

function section(title, ...children) {
  const element = make("section", "", "detail-section");
  element.append(make("h3", title), ...children);
  return element;
}

function renderDetail(topic, state) {
  if (!topic) {
    returningToList = false;
    if (detail.open) {
      detail.close();
      const trigger = Array.from($("results").querySelectorAll("[data-issue]"))
        .find((link) => link.dataset.issue === detail.dataset.issue);
      (trigger || $("search")).focus({ preventScroll: true });
    }
    return;
  }
  const focusTitle = !detail.open || detail.dataset.issue !== topic.id;
  detail.dataset.issue = topic.id;
  $("issue-title").textContent = topic.title;
  $("issue-id").textContent = topic.id;
  $("issue-project").textContent = topic.project ? "Project: " + topic.project : "";
  $("issue-project").hidden = !topic.project;

  const owners = make("dl");
  const outcome = topic.outcome === "verified" ? "Completed as commissioned" : outcomes[topic.outcome];
  const owner = topic.owner ? ["Next owner", topic.owner] : ["Task owner", topic.taskOwner];
  [owner, ["Execution", topic.activity], ["Outcome", outcome]].forEach(([name, value]) => {
    const item = make("div");
    item.append(make("dt", name), make("dd", value));
    owners.append(item);
  });
  const next = section("Next step", make("p", topic.next, "action"), make("p", topic.why), owners);
  if (topic.id === "DEMO-241") {
    const advance = make("button", state.preview ? "Reset preview" : "Simulate login verified", "control");
    advance.type = "button";
    advance.id = "preview-update";
    advance.addEventListener("click", () => {
      navigate({ preview: !state.preview }, { replace: true });
      $("announcement").textContent = state.preview ? "Preview reset." : "Next step updated. Run the signed-in checkout test.";
      $("preview-update").focus({ preventScroll: true });
    });
    next.append(advance);
  }
  const checklist = make("ul", "", "criteria");
  for (const [result, criterion, evidence] of topic.criteria) {
    const item = make("li");
    item.append(outcomeBadge(result), make("strong", criterion), make("p", evidence));
    checklist.append(item);
  }
  const sources = topic.sources.map(([label, note]) => {
    const disclosure = make("details", "", "source");
    disclosure.append(make("summary", label), make("p", note));
    return disclosure;
  });
  $("issue-content").replaceChildren(
    next,
    section("Request", make("p", topic.request)),
    section("Acceptance criteria", checklist),
    section("Sources", ...sources),
  );
  if (!detail.open) {
    $("announcement").textContent = "";
    detail.showModal();
  }
  if (focusTitle) {
    detail.scrollTop = 0;
    $("issue-title").focus({ preventScroll: true });
  }
}

function render() {
  const state = readState();
  const query = state.query.trim().toLowerCase();
  const unavailable = ["loading", "error"].includes(state.scenario);
  const matches = topics
    .map((topic) => topic.id === "DEMO-241" && state.preview ? { ...topic, ...nextLoginState } : topic)
    .filter((topic) => views[state.view](topic)
      && [topic.title, topic.id, topic.owner || topic.taskOwner || "", topic.project || ""].some((value) => value.toLowerCase().includes(query))
      && (!state.owner || topic.owner === state.owner)
      && (!state.project || topic.project === state.project)
      && (state.period !== "recent" || !topic.older));
  const selected = unavailable ? null : matches.find((topic) => topic.id === state.issue);
  for (const item of $("views").querySelectorAll("[data-view]")) {
    if (item.dataset.view === state.view) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
    item.href = viewHash(state, item.dataset.view);
  }
  for (const field of filterFields) $(field).value = state[field];
  $("active-project").textContent = state.project ? "Project: " + state.project : "";
  $("active-project").hidden = !state.project;
  const activeFilters = filterFields.filter((field) => state[field] && (field !== "period" || state[field] !== defaultPeriod(state.view)));
  $("filter-label").textContent = activeFilters.length ? "Filters (" + activeFilters.length + ")" : "Filters";
  if ($("search").value !== state.query) $("search").value = state.query;
  $("topic-table").hidden = unavailable;
  $("loading").hidden = state.scenario !== "loading";
  $("data-error").hidden = state.scenario !== "error";
  $("empty").hidden = unavailable || matches.length > 0;
  const queueKey = stateHash({ ...state, issue: "" });
  if (queueKey !== renderedQueue) {
    $("results").replaceChildren(...matches.map((topic) => topicRow(topic, state)));
    renderedQueue = queueKey;
  }
  for (const link of $("results").querySelectorAll("[data-issue]")) {
    link.closest("tr").classList.toggle("selected", link.dataset.issue === selected?.id);
  }
  renderDetail(selected, state);
}

function viewHash(state, view) {
  return stateHash({ ...state, view, issue: "", query: "", period: defaultPeriod(view) });
}

const scheme = matchMedia("(prefers-color-scheme: dark)");
function setTheme(dark) {
  document.documentElement.dataset.mode = dark ? "dark" : "light";
  $("toggle-theme").textContent = dark ? "Light mode" : "Dark mode";
}

setTheme(scheme.matches);
$("toggle-theme").addEventListener("click", () => setTheme(document.documentElement.dataset.mode !== "dark"));
$("views").hidden = false;
$("search-form").hidden = false;
$("filters").hidden = false;
$("toggle-theme").hidden = false;
$("search-form").addEventListener("submit", (event) => {
  event.preventDefault();
  navigate({ query: $("search").value }, { replace: true });
});
$("search").addEventListener("input", () => navigate({ query: $("search").value }, { replace: true }));
for (const field of filterFields) {
  $(field).addEventListener("change", () => navigate({ [field]: $(field).value }));
}
document.querySelector(".skip-link").addEventListener("click", (event) => {
  event.preventDefault();
  $("main-content").focus();
});

function canFollow(event) {
  return event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

$("views").addEventListener("click", (event) => {
  const link = event.target.closest("[data-view]");
  if (!link || !canFollow(event)) return;
  event.preventDefault();
  navigate({ view: link.dataset.view, query: "", issue: "", period: defaultPeriod(link.dataset.view) });
});
$("results").addEventListener("click", (event) => {
  const link = event.target.closest("[data-issue]");
  if (!link || !canFollow(event)) return;
  event.preventDefault();
  navigate({ issue: link.dataset.issue });
});

function dismissDetail() {
  if (returningToList) return;
  const taskList = stateHash({ ...readState(), issue: "" });
  if (history.state?.taskList === taskList) {
    returningToList = true;
    history.back();
    return;
  }
  navigate({ issue: "" }, { replace: true });
}

$("close-detail").addEventListener("click", dismissDetail);
detail.addEventListener("cancel", (event) => {
  event.preventDefault();
  dismissDetail();
});
detail.addEventListener("click", (event) => {
  if (event.target !== detail) return;
  const { top, right, bottom, left } = detail.getBoundingClientRect();
  if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
    dismissDetail();
  }
});
document.addEventListener("click", (event) => {
  if (!$("filters").contains(event.target)) $("filters").open = false;
});
$("filters").addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !$("filters").open) return;
  $("filters").open = false;
  $("filter-label").focus();
});
window.addEventListener("hashchange", render);
render();
