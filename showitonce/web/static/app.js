const POLL_MS = 1400;
const MAX_EVENTS = 500;

const MODE_NOTES = {
  mock: "Practice mode: no robot, camera or model is connected. Every number, test result and file on this page is made up by the software.",
  hybrid: "Partly practice mode: a real model writes the task plan and the status lines. The motion, training and test results are made up by the software.",
};
const STATUS_WORDS = {
  pending: "Waiting", queued: "Waiting", running: "Working", retrying: "Trying again", succeeded: "Done", failed: "Failed",
};
const SAFETY_LAYERS = {
  motion_envelope: "Limits on how far and fast it moves",
  cosmos_monitor: "A camera model watching each run",
  twin_dry_run: "A rehearsal in simulation",
  physical_estop: "A stop button within reach of a person",
};
const ROBOTS = { so101: "SO-101", franka: "Franka" };

const state = {
  health: null, jobs: [], job: null, selectedId: null, events: [], lastSeq: 0,
  library: null, stageDefs: [], refreshing: false, drawn: {},
};

const $ = (selector) => document.querySelector(selector);

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function sentence(value) {
  const text = String(value ?? "").replace(/[_-]/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const percent = (value) => (value == null ? "Not tested" : `${Math.round(Number(value) * 100)}%`);
const robotName = (id) => ROBOTS[id] || id;
const factRows = (pairs) => pairs.map(([name, value]) => `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join("");

function clock(iso, withDate = false) {
  const date = new Date(iso);
  if (!iso || Number.isNaN(date.getTime())) return "";
  return withDate
    ? date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function duration(stage) {
  const ms = new Date(stage.finished_at) - new Date(stage.started_at);
  if (!stage.started_at || !stage.finished_at || !Number.isFinite(ms)) return "";
  return ms < 1000 ? `${Math.max(0, Math.round(ms))} ms` : `${(ms / 1000).toFixed(1)} s`;
}

// The page polls, so only touch a block when its content changed: rebuilding would move focus and close menus.
function draw(id, html) {
  if (state.drawn[id] === html) return;
  state.drawn[id] = html;
  const node = $(`#${id}`);
  const focused = node.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  node.innerHTML = html;
  if (focused) node.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
}

function showProblem(message) {
  $("#problem").hidden = !message;
  if ($("#problem").textContent !== message) $("#problem").textContent = message;
}

async function fetchJSON(url, options = {}) {
  const response = await fetch(url, { headers: { "Content-Type": "application/json" }, ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(data?.error || `${response.status} ${response.statusText}`), { status: response.status });
  }
  return data;
}

const stageDef = (name) => state.stageDefs.find((stage) => stage.name === name) || { title: sentence(name), description: "" };
const outputOf = (name) => state.job?.stages?.find((stage) => stage.name === name)?.output || {};

function renderHeader() {
  const { job, jobs } = state;
  $("#run").hidden = $("#log").hidden = !job;
  $("#picker-field").hidden = jobs.length < 2;
  if (!job) {
    $("#job-title").textContent = "Film a task once, teach any robot";
    $("#job-meta").textContent = "A run turns one filmed demonstration into a skill a robot can use. The cup demo uses a made-up recording, so you can watch every step without a camera or a robot.";
    return;
  }
  $("#job-title").textContent = sentence(job.skill);
  $("#job-meta").textContent = `For the ${robotName(job.robot)} robot. Started ${clock(job.created_at, true)}.`;
  const total = job.stage_count || job.stages.length;
  const lead = { succeeded: "Finished", failed: "Stopped by an error" }[job.status] || "Running";
  draw("job-state", esc(`${lead}: ${job.progress || 0} of ${total} steps done`));
  draw("job-picker", jobs.map((item) =>
    `<option value="${esc(item.id)}">${esc(`${sentence(item.skill)}, ${clock(item.created_at, true)}`)}</option>`).join(""));
  $("#job-picker").value = state.selectedId;
}

function renderSteps() {
  draw("steps", (state.job?.stages || []).map((stage) => {
    const def = stageDef(stage.name);
    const waiting = stage.status === "pending";
    const word = STATUS_WORDS[stage.status] || sentence(stage.status);
    return `<li class="is-${esc(stage.status)}">
      <div class="step-head">
        <h3>${waiting ? esc(def.title) : `<button data-stage="${esc(stage.name)}" data-key="${esc(stage.name)}">${esc(def.title)}</button>`}</h3>
        <span>${esc([word, duration(stage)].filter(Boolean).join(", "))}</span>
      </div>
      <p>${esc(stage.error || stage.output?.summary || def.description)}</p>
    </li>`;
  }).join(""));
}

function renderEvaluation() {
  const rows = outputOf("evaluate").rows || [];
  if (!rows.length) {
    draw("evaluation", "<p>The test step fills this in.</p>");
    return;
  }
  const axes = ["pose", "instance", "lighting", "scene"];
  draw("evaluation", `
    <p>Simulated attempts that worked, in setups the robot was not trained on.</p>
    <dl class="bars">${rows.map((row) => `
      <div><dt>${esc(row.policy)}</dt><dd>${row.overall == null ? "" : `<i style="--share:${Number(row.overall)}"></i>`}<b>${percent(row.overall)}</b></dd></div>`).join("")}
    </dl>
    <details data-key="table"><summary>What was changed in each test</summary>
      <div class="table"><table>
        <thead><tr><th scope="col">Training</th><th scope="col">Position</th><th scope="col">Object</th><th scope="col">Lighting</th><th scope="col">Room</th></tr></thead>
        <tbody>${rows.map((row) => `<tr><th scope="row">${esc(row.policy)}</th>${axes.map((axis) => `<td>${percent(row[axis])}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>
    </details>`);
}

function renderFacts() {
  const extract = outputOf("extract");
  const verify = outputOf("verify");
  const clips = outputOf("multiply").counts?.training_clips;
  draw("facts", factRows([
    ["Objects followed", extract.object_count ?? "Not yet"],
    ["Video frames", extract.num_frames ?? "Not yet"],
    ["Motion checks passed", verify.checks_total === undefined ? "Not yet" : `${verify.checks_passed} of ${verify.checks_total}`],
    ["Training clips", clips === undefined ? "Not yet" : Number(clips).toLocaleString()],
  ]));
}

function renderSafety() {
  const deploy = outputOf("deploy");
  const packed = deploy.safety_layers;
  draw("safety", `
    <p>${packed ? "These four are written into the package. Nothing has been sent to a robot." : "The package needs all four."}</p>
    <ul>${(packed || Object.keys(SAFETY_LAYERS)).map((layer) => `<li>${esc(SAFETY_LAYERS[layer] || sentence(layer))}</li>`).join("")}</ul>`);
}

function renderEvents() {
  draw("events", [...state.events].reverse().map((event) => `
    <li><time>${esc(clock(event.created_at))}</time><span>${esc(event.message)}</span></li>`).join(""));
}

function renderLibrary() {
  const skills = Object.entries(state.library?.skills || {});
  draw("skills", skills.map(([name, entry]) => `
    <li>
      <h2><button data-skill="${esc(name)}" data-key="${esc(name)}">${esc(sentence(name))}</button></h2>
      <p>${esc(entry.instruction || entry.task_name)}</p>
      <p class="quiet-text">Version ${esc(entry.latest)}, trained for ${esc((entry.robot_embodiments || []).map(robotName).join(" and ") || "no robot yet")}</p>
    </li>`).join("") || "<li><p>No skills yet. Finish a run and its skill appears here.</p></li>");
}

function renderSystem() {
  const health = state.health || {};
  draw("system-facts", factRows([
    ["Mode", { mock: "Practice", hybrid: "Partly practice", live: "Live" }[health.mode] || health.mode],
    ["Runs jobs on", health.execution === "local" ? "This computer" : health.execution],
    ["Files kept in", health.storage === "local" ? "A local folder" : health.storage],
    ["Database", health.database], ["Recordings", health.captures], ["Runs", health.jobs],
  ]));
  draw("step-list", state.stageDefs.map((stage) => `<li><h3>${esc(stage.title)}</h3><p>${esc(stage.description)}</p></li>`).join(""));
  const note = MODE_NOTES[health.mode] || "";
  $("#mode-note").hidden = !note;
  $("#mode-note").textContent = note;
}

function renderAll() {
  renderHeader();
  renderSteps();
  renderEvaluation();
  renderFacts();
  renderSafety();
  renderEvents();
  renderLibrary();
  renderSystem();
}

function choose(id) {
  if (id === state.selectedId) return;
  Object.assign(state, { selectedId: id, job: null, events: [], lastSeq: 0 });
  history.replaceState(null, "", id ? `#job=${encodeURIComponent(id)}` : location.pathname);
}

async function loadJob() {
  const id = state.selectedId;
  if (!id) return;
  const url = `/api/jobs/${encodeURIComponent(id)}`;
  const [job, news] = await Promise.all([fetchJSON(url), fetchJSON(`${url}/events?after=${state.lastSeq}`)]);
  if (id !== state.selectedId) return; // another run was picked while this one loaded
  const fresh = (news.events || []).filter((event) => event.seq > state.lastSeq);
  state.job = job;
  state.stageDefs = job.stage_defs || state.stageDefs;
  state.events = [...state.events, ...fresh].slice(-MAX_EVENTS);
  state.lastSeq = fresh.at(-1)?.seq ?? state.lastSeq;
}

async function refresh() {
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const [health, library, list] = await Promise.all([
      fetchJSON("/api/health"), fetchJSON("/api/library"), fetchJSON("/api/jobs?limit=25"),
    ]);
    Object.assign(state, { health, library, jobs: list.jobs || [], stageDefs: health.stage_defs || state.stageDefs });
    if (!state.selectedId) choose(state.jobs[0]?.id ?? null);
    try {
      await loadJob();
    } catch (error) {
      if (error.status !== 404) throw error;
      choose(state.jobs[0]?.id ?? null); // an old link to a run this server does not have
      await loadJob();
    }
    showProblem("");
    renderAll();
  } catch (error) {
    console.error(error);
    showProblem("The server is not answering. This page keeps trying.");
  } finally {
    state.refreshing = false;
  }
}

async function startDemo() {
  const button = $("#demo-button");
  button.disabled = true;
  try {
    const { job } = await fetchJSON("/api/demo", { method: "POST", body: JSON.stringify({ robot: "so101" }) });
    choose(job.id);
    await loadJob();
    state.jobs = [job, ...state.jobs.filter((item) => item.id !== job.id)];
    renderAll();
  } catch (error) {
    showProblem(`The demo could not start: ${error.message}`);
  } finally {
    button.disabled = false;
  }
}

function setView(view) {
  for (const name of ["runs", "library", "system"]) $(`#view-${name}`).hidden = name !== view;
  document.querySelectorAll("nav button").forEach((button) => {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  window.scrollTo(0, 0);
}

function artifactsIn(value) {
  if (typeof value === "string") return /^(jobs|captures|library)\//.test(value) ? [value] : [];
  return value && typeof value === "object" ? [...new Set(Object.values(value).flatMap(artifactsIn))] : [];
}

const list = (title, items) => (items.length ? `<h3>${title}</h3><ul>${items.map((item) => `<li>${item}</li>`).join("")}</ul>` : "");

function openDetail(title, body) {
  $("#detail-title").textContent = title;
  $("#detail-body").innerHTML = body;
  $("#detail").showModal();
}

function openStage(name) {
  const stage = state.job?.stages?.find((item) => item.name === name);
  if (!stage) return;
  const def = stageDef(name);
  const { summary, checks = [], ...output } = stage.output || {};
  // The last part of a path can be a folder, which has nothing to open.
  const files = artifactsIn(stage.output).filter((key) => /\.\w+$/.test(key) && !/\/\d+\.\d+\.\d+$/.test(key));
  openDetail(def.title, `
    <p>${esc(stage.error || summary || def.description)}</p>
    ${list("Checks", checks.map((check) => `<b class="${check.passed ? "" : "failed"}">${check.passed ? "Passed" : "Failed"}</b> ${esc(sentence(check.name))}: ${esc(check.detail)}`))}
    ${list("Files", files.map((key) => `<a href="/api/artifact?key=${encodeURIComponent(key)}" target="_blank" rel="noopener">${esc(key.split("/").pop())}</a>`))}
    <details><summary>Raw output</summary><pre tabindex="0">${esc(JSON.stringify({ ...output, checks }, null, 2))}</pre></details>`);
}

async function openSkill(name) {
  try {
    const skill = await fetchJSON(`/api/library/${encodeURIComponent(name)}`);
    openDetail(`${sentence(name)}, version ${skill.version}`, `
      <p>${esc(skill.instruction)}</p>
      ${list("Files", (skill.files || []).map((file) => `${esc(file.path)}, ${Math.max(1, Math.round(file.bytes / 1024))} KB`))}
      <details><summary>Raw manifest</summary><pre tabindex="0">${esc(JSON.stringify(skill, null, 2))}</pre></details>`);
  } catch (error) {
    showProblem(`The skill could not be opened: ${error.message}`);
  }
}

document.addEventListener("click", (event) => {
  const { view, stage, skill } = event.target.closest("button")?.dataset || {};
  if (view) setView(view);
  if (stage) openStage(stage);
  if (skill) openSkill(skill);
  if (event.target === $("#detail")) $("#detail").close(); // a click on the backdrop
});
$("#demo-button").addEventListener("click", startDemo);
$("#job-picker").addEventListener("change", (event) => {
  choose(event.target.value);
  refresh();
});

state.selectedId = new URLSearchParams(location.hash.slice(1)).get("job");
refresh();
setInterval(() => {
  if (!document.hidden) refresh();
}, POLL_MS);
