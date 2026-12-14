const root = document.getElementById("app");
const page = document.body.dataset.page;
const ADMIN_TOKEN_KEY = "mattekampen-admin-token";
const PLAYER_ID_KEY = "mattekampen-player-id";
let latestState;
let currentPlayer;
let renderedQuestionId;
let joinFormSignature;
let studentRetryAt = 0;
let countdownTimer;

function esc(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function getPlayerId() {
  let id = localStorage.getItem(PLAYER_ID_KEY);
  if (!id) {
    id = globalThis.crypto && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(PLAYER_ID_KEY, id);
  }
  return id;
}

async function api(url, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (options.admin) {
    headers.Authorization = `Bearer ${localStorage.getItem(ADMIN_TOKEN_KEY) || ""}`;
  }
  const response = await fetch(url, { ...options, headers });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || "Något gick fel.");
    error.status = response.status;
    error.retryAt = data.retryAt;
    throw error;
  }
  return data;
}

function status(text, type = "neutral") {
  return `<p class="status-box status-${type}" role="status">${esc(text)}</p>`;
}

function phaseLabel(phase) {
  return ({ setup: "Väntar på start", running: "Matchen pågår", finished: "Matchen är slut" })[phase] || phase;
}

function teamColor(index) {
  return ["", "purple", "orange", "blue"][index % 4];
}

async function loadStudentState() {
  try {
    const previousState = latestState;
    latestState = await api("/api/state");
    if (currentPlayer && !latestState.teams.some((team) => team.id === currentPlayer.teamId)) currentPlayer = null;
    if (previousState && previousState.phase === "setup" && latestState.phase === "setup" &&
        !currentPlayer && joinFormSignature === studentJoinSignature(latestState)) {
      updateStudentTeamCounts();
      return;
    }
    renderStudent();
  } catch (error) {
    root.innerHTML = `<p class="status-error">${esc(error.message)} Kontrollera att lärarens server är igång.</p>`;
  }
}

function studentJoinSignature(state) {
  return `${state.code}:${state.teamSize}:${state.teams.map((team) => team.id).join(",")}`;
}

function renderStudent() {
  if (latestState.phase === "finished") {
    root.innerHTML = `<section class="student-live"><div class="waiting-card"><div class="waiting-icon">✳</div><h2>Matchen är slut!</h2><p>Tack för att du spelade. Kolla resultattavlan för att se vilket lag som vann.</p><p style="margin-top:16px"><a class="button button-dark" href="/board.html">Visa resultattavlan →</a></p></div></section>`;
    return;
  }
  if (latestState.phase === "running" && currentPlayer) {
    renderStudentLive();
    return;
  }
  if (latestState.phase === "running") {
    root.innerHTML = `<section class="student-live"><div class="waiting-card"><div class="waiting-icon">⏱</div><h2>Matchen har börjat</h2><p>Det går inte längre att gå med. Be läraren att lägga till dig före nästa match.</p></div></section>`;
    return;
  }
  if (currentPlayer) {
    const team = latestState.teams.find((item) => item.id === currentPlayer.teamId);
    root.innerHTML = `<div class="page-heading"><div><span class="section-kicker">ELEVENS MATCHVY</span><h1>Du är med i matchen.</h1><p>Håll koll här — uppgifterna dyker upp när läraren startar.</p></div><span class="state-pill">● ${esc(phaseLabel(latestState.phase))}</span></div>
      <section class="student-live"><div class="waiting-card"><div class="waiting-icon">✳</div><h2>${esc(team ? team.name : "Ditt lag")}</h2><p>Hej ${esc(currentPlayer.name)}! Du är redo. När matchen startar får du första uppgiften direkt här.</p><p class="mono" style="margin-top:16px;font-size:12px">MATCHKOD ${esc(latestState.code)}</p></div></section>`;
    return;
  }
  renderJoinForm();
}

function renderJoinForm() {
  const teams = latestState.teams || [];
  const previousCode = document.getElementById("match-code")?.value || "";
  const previousName = document.getElementById("player-name")?.value || "";
  const previousTeam = document.querySelector('input[name="team"]:checked')?.value;
  joinFormSignature = studentJoinSignature(latestState);
  root.innerHTML = `<div class="page-heading"><div><span class="section-kicker">ELEVENS MATCHVY</span><h1>Hoppa in i matchen.</h1><p>Fyll i matchkoden, välj ett lag och gör dig redo.</p></div></div>
    <div class="join-layout"><section class="panel"><div class="panel-title"><div><h2>Gå med i matchen</h2><p>Fråga läraren efter matchkoden.</p></div></div>
      <form id="join-form"><div class="field"><label for="match-code">Matchkod</label><input id="match-code" class="code-input" maxlength="6" inputmode="numeric" autocomplete="one-time-code" placeholder="000000" required></div>
      <div class="field" style="margin-top:16px"><label for="player-name">Ditt namn</label><input id="player-name" maxlength="24" autocomplete="given-name" placeholder="Ex. Alex" required></div>
      <div class="field" style="margin-top:16px"><label>Välj lag</label><div class="team-list" id="team-options">${teams.length ? teams.map((team, index) => {
        const full = team.members >= latestState.teamSize;
        return `<label class="team-option"><span class="team-option-main"><span class="team-dot ${teamColor(index)}"></span><span><strong>${esc(team.name)}</strong><small>${team.members}/${latestState.teamSize} spelare${full ? " · fullt" : ""}</small></span></span><input type="radio" name="team" value="${esc(team.id)}" ${full ? "disabled" : ""} required></label>`;
      }).join("") : `<p class="status-neutral">Läraren förbereder lagen. Prova igen om en liten stund.</p>`}</div></div>
      <div id="join-feedback"></div><button class="button button-dark" type="submit" style="width:100%;margin-top:8px" ${teams.length ? "" : "disabled"}>Gå med i laget <span>→</span></button></form></section>
      <aside class="join-code"><span class="section-kicker">MATCHKOD</span><strong>${esc(latestState.code)}</strong><p>Skriv in samma kod som visas på lärarens skärm.</p><div style="margin-top:20px;text-align:left"><span class="section-kicker">LAGEN</span><div class="roster-list" id="student-roster" style="margin-top:10px">${teams.map((team) => `<div class="roster-row"><div class="row-main"><span class="team-dot"></span><div><strong>${esc(team.name)}</strong><small>${team.members} / ${latestState.teamSize} spelare</small></div></div></div>`).join("") || "<p class='status-neutral'>Inga lag ännu</p>"}</div></div></aside></div>`;
  document.getElementById("join-form").addEventListener("submit", submitJoin);
  if (previousCode) document.getElementById("match-code").value = previousCode;
  if (previousName) document.getElementById("player-name").value = previousName;
  if (previousTeam) {
    const radio = [...document.querySelectorAll('input[name="team"]')].find((item) => item.value === previousTeam);
    if (radio && !radio.disabled) radio.checked = true;
  }
  updateStudentTeamCounts();
}

function updateStudentTeamCounts() {
  latestState.teams.forEach((team) => {
    const radio = [...document.querySelectorAll(".team-option input")].find((item) => item.value === team.id);
    if (!radio) return;
    const full = team.members >= latestState.teamSize;
    radio.disabled = full;
    radio.closest(".team-option").querySelector("small").textContent =
      `${team.members}/${latestState.teamSize} spelare${full ? " · fullt" : ""}`;
  });
  const roster = document.getElementById("student-roster");
  if (roster) {
    roster.innerHTML = latestState.teams.map((team) =>
      `<div class="roster-row"><div class="row-main"><span class="team-dot"></span><div><strong>${esc(team.name)}</strong><small>${team.members} / ${latestState.teamSize} spelare</small></div></div></div>`
    ).join("");
  }
}

async function submitJoin(event) {
  event.preventDefault();
  const feedback = document.getElementById("join-feedback");
  const code = document.getElementById("match-code").value.trim();
  const name = document.getElementById("player-name").value.trim();
  const teamId = document.querySelector('input[name="team"]:checked')?.value;
  if (code !== latestState.code) {
    feedback.innerHTML = status("Matchkoden stämmer inte. Kontrollera koden på tavlan.", "error");
    return;
  }
  try {
    const result = await api("/api/join", {
      method: "POST",
      body: JSON.stringify({ code, playerId: getPlayerId(), name, teamId })
    });
    currentPlayer = result.player;
    latestState = result.state;
    renderStudent();
  } catch (error) {
    feedback.innerHTML = status(error.message, "error");
  }
}

function renderStudentLive() {
  const team = latestState.teams.find((item) => item.id === currentPlayer.teamId);
  if (!latestState.question) {
    root.innerHTML = `<section class="student-live"><div class="waiting-card"><div class="waiting-icon">✓</div><h2>Alla uppgifter klara!</h2><p>Vänta på lärarens resultattavla.</p><a class="button button-dark" href="/board.html" style="margin-top:18px">Visa poängen →</a></div></section>`;
    return;
  }
  const teamSolved = latestState.solvedTeamIds.includes(currentPlayer.teamId);
  const questionChanged = renderedQuestionId !== latestState.question.id;
  if (questionChanged) {
    renderedQuestionId = latestState.question.id;
    root.innerHTML = `<div class="page-heading"><div><span class="section-kicker">ELEVENS MATCHVY · ${esc(team ? team.name : "")}</span><h1>Nu kör vi.</h1><p>Rätt svar ger laget en poäng — tänk tillsammans!</p></div><span class="state-pill live">● MATCHEN PÅGÅR</span></div>
      <section class="student-live"><div class="question-card"><div class="question-meta"><span id="question-count"></span><span>✳ ${esc(team ? team.score : 0)} poäng</span></div><h2 id="question-prompt"></h2><form class="answer-form" id="answer-form"><input class="text-input" id="answer-input" autocomplete="off" placeholder="Skriv ert svar…" required><button class="button button-dark" type="submit">Svara <span>→</span></button></form><div class="answer-feedback" id="answer-feedback" role="status"></div><p class="status-neutral" style="margin:8px 0 0;font-size:11px">Du får en ny chans 5 sekunder efter ett felaktigt svar.</p></div></section>`;
    document.getElementById("answer-form").addEventListener("submit", submitAnswer);
  }
  document.getElementById("question-count").textContent = `UPPGIFT ${latestState.currentIndex + 1} / ${latestState.questionCount}`;
  document.getElementById("question-prompt").textContent = latestState.question.prompt;
  const input = document.getElementById("answer-input");
  const submitButton = document.querySelector("#answer-form button");
  const feedback = document.getElementById("answer-feedback");
  if (teamSolved) {
    input.disabled = true;
    submitButton.disabled = true;
    feedback.className = "answer-feedback status-success";
    feedback.textContent = "Rätt! Poängen är registrerad. Vänta på nästa uppgift.";
  } else if (!input.disabled || !feedback.dataset.lockout) {
    input.disabled = false;
    submitButton.disabled = false;
    if (!feedback.dataset.lockout) feedback.textContent = "";
  }
  document.querySelector(".question-meta span:last-child").textContent = `✳ ${team ? team.score : 0} poäng`;
  if (!teamSolved && studentRetryAt > Date.now() && !feedback.dataset.lockout) {
    startAnswerCooldown(studentRetryAt, "Vänta lite innan du försöker igen.");
  }
}

function startAnswerCooldown(retryAt, initialMessage) {
  const input = document.getElementById("answer-input");
  const button = document.querySelector("#answer-form button");
  const feedback = document.getElementById("answer-feedback");
  if (!input || !button || !feedback) return;
  studentRetryAt = retryAt;
  feedback.className = "answer-feedback status-error";
  feedback.textContent = initialMessage;
  feedback.dataset.lockout = "true";
  input.disabled = true;
  button.disabled = true;
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    const remaining = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
    if (remaining === 0) {
      clearInterval(countdownTimer);
      studentRetryAt = 0;
      input.disabled = false;
      button.disabled = false;
      feedback.dataset.lockout = "";
      feedback.className = "answer-feedback status-neutral";
      feedback.textContent = "Du kan försöka igen.";
    } else {
      feedback.textContent = `Inte riktigt. Försök igen om ${remaining} sek.`;
    }
  }, 200);
}

async function submitAnswer(event) {
  event.preventDefault();
  const input = document.getElementById("answer-input");
  const feedback = document.getElementById("answer-feedback");
  if (input.disabled) return;
  try {
    const result = await api("/api/answer", {
      method: "POST",
      body: JSON.stringify({ playerId: getPlayerId(), answer: input.value })
    });
    if (result.correct) {
      latestState = result.state;
      feedback.dataset.lockout = "";
      renderStudentLive();
    } else {
      startAnswerCooldown(result.retryAt || Date.now() + 5000, result.message);
    }
  } catch (error) {
    if (error.status === 429 && error.retryAt) {
      startAnswerCooldown(error.retryAt, error.message);
    } else {
      feedback.className = "answer-feedback status-error";
      feedback.textContent = error.message;
    }
  }
}

async function renderAdminLogin(message = "") {
  root.innerHTML = `<div class="login-wrap"><section class="panel"><span class="section-kicker">LÄRARINLOGGNING</span><h1>Välkommen, lärare.</h1><p>Ange lärarkoden som ställdes in för den här servern.</p><form id="login-form"><div class="field"><label for="admin-pin">Lärarkod</label><input id="admin-pin" class="text-input" autocomplete="current-password" required></div><div id="login-feedback">${message ? status(message, "error") : ""}</div><button class="button button-dark" style="width:100%;margin-top:8px">Öppna lärarvyn →</button></form></section></div>`;
  document.getElementById("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const result = await api("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ pin: document.getElementById("admin-pin").value })
      });
      localStorage.setItem(ADMIN_TOKEN_KEY, result.token);
      await loadAdmin();
    } catch (error) {
      document.getElementById("login-feedback").innerHTML = status(error.message, "error");
    }
  });
}

async function loadAdmin() {
  if (!localStorage.getItem(ADMIN_TOKEN_KEY)) {
    renderAdminLogin();
    return;
  }
  try {
    latestState = await api("/api/admin/state", { method: "POST", body: "{}", admin: true });
    renderAdmin();
  } catch (error) {
    if (error.status === 401) {
      localStorage.removeItem(ADMIN_TOKEN_KEY);
      renderAdminLogin();
    } else {
      root.innerHTML = `<p class="status-error">${esc(error.message)}</p>`;
    }
  }
}

function renderAdmin() {
  const isSetup = latestState.phase === "setup";
  const questions = latestState.questions || [];
  const selectedIds = latestState.selectedQuestionIds || [];
  root.innerHTML = `<div class="page-heading"><div><span class="section-kicker">LÄRARENS KONTROLLRUM</span><h1>Bygg er match.</h1><p>Välj lag, plocka uppgifter och följ spelet från ett ställe.</p></div><span class="state-pill ${latestState.phase === "running" ? "live" : ""}">● ${esc(phaseLabel(latestState.phase))}</span></div>
    <div class="admin-grid"><div class="admin-stack">
      <section class="panel"><div class="panel-title"><div><h2>Matchinställningar</h2><p>Bestäm lagstorlek och vilka uppgifter klassen får.</p></div></div>
        <div class="form-grid"><div class="field"><label for="team-count">Antal lag</label><input id="team-count" type="number" min="2" max="8" value="${latestState.teamLimit}" ${isSetup ? "" : "disabled"}><span class="field-hint">Mellan 2 och 8 lag</span></div><div class="field"><label for="team-size">Elever per lag</label><input id="team-size" type="number" min="1" max="12" value="${latestState.teamSize}" ${isSetup ? "" : "disabled"}><span class="field-hint">Mellan 1 och 12 elever</span></div></div>
        <div class="admin-actions">${isSetup ? `<button id="save-config" class="button button-quiet">Spara inställningar</button>` : ""}<a class="button button-quiet" href="/board.html" target="_blank">Öppna resultattavla ↗</a></div><div id="config-feedback"></div></section>
      <section class="panel"><div class="panel-title"><div><h2>Uppgiftsbanken</h2><p>Välj uppgifterna som ska ingå i just den här matchen.</p></div><span class="state-pill">${selectedIds.length} valda</span></div>
        <div class="question-list">${questions.map((question) => `<div class="question-row"><label class="question-check"><input type="checkbox" class="question-select" value="${esc(question.id)}" ${selectedIds.includes(question.id) ? "checked" : ""} ${isSetup ? "" : "disabled"}><span><span class="question-prompt">${esc(question.prompt)}</span><span class="question-answer">Svar: ${esc(question.answer)}</span></span></label>${isSetup ? `<button class="icon-button delete-question" data-id="${esc(question.id)}" aria-label="Ta bort uppgift">×</button>` : ""}</div>`).join("") || `<p class="status-neutral">Uppgiftsbanken är tom.</p>`}</div>
        ${isSetup ? `<form class="add-question-form" id="add-question-form"><input class="text-input" name="prompt" maxlength="300" placeholder="Ny matteuppgift…" required><input class="text-input" name="answer" maxlength="100" placeholder="Rätt svar" required><button class="button button-dark">Lägg till</button></form>` : ""}<div id="question-feedback"></div></section>
    </div><div class="admin-stack">
      <section class="panel"><div class="panel-title"><div><h2>Matchkod & start</h2><p>Dela koden så att eleverna kan ansluta.</p></div><span class="state-pill ${latestState.phase === "running" ? "live" : ""}">${esc(phaseLabel(latestState.phase))}</span></div>
        <div class="join-code"><span class="section-kicker">MATCHKOD FÖR ELEVERNA</span><strong>${esc(latestState.code)}</strong><p>Gå till /student.html på elevens enhet</p></div>
        <div class="admin-actions">${isSetup ? `<button class="button button-green" id="start-game" ${selectedIds.length ? "" : "disabled"}>Starta matchen <span>→</span></button>` : ""}${latestState.phase === "running" ? `<button class="button button-quiet" id="next-question">Nästa uppgift →</button><button class="button button-quiet" id="finish-game">Avsluta match</button>` : ""}${latestState.phase === "finished" ? `<button class="button button-green" id="reset-game">Ny match</button>` : ""}</div><div id="game-feedback"></div></section>
      <section class="panel"><div class="panel-title"><div><h2>Lag & poäng</h2><p>Uppdateras automatiskt medan klassen spelar.</p></div><a class="back-link" href="/board.html" target="_blank">Tavla ↗</a></div>
        <div class="live-summary"><div class="mini-stat"><span>Elever anslutna</span><strong>${latestState.players.length}</strong></div><div class="mini-stat"><span>Uppgifter</span><strong>${latestState.questionCount}</strong></div><div class="mini-stat"><span>Progress</span><strong>${latestState.phase === "setup" ? "—" : `${Math.min(latestState.currentIndex + (latestState.phase === "finished" ? 0 : 1), latestState.questionCount)}/${latestState.questionCount}`}</strong></div></div>
        <div class="roster-list" id="admin-roster" style="margin-top:12px">${renderAdminRoster()}</div></section>
    </div></div>`;
  bindAdminActions();
}

function renderAdminRoster() {
  const teams = latestState.teams || [];
  return teams.map((team, index) => {
    const progress = latestState.phase === "setup" ? 0 :
      (latestState.currentIndex + (team.solved ? 1 : 0)) / Math.max(1, latestState.questionCount) * 100;
    return `<div class="roster-row admin-team-row"><div class="row-main"><span class="team-dot ${teamColor(index)}"></span><div><strong>${esc(team.name)} · ${team.score} p</strong><small>${team.members}/${latestState.teamSize} elever${team.solved ? " · klar med uppgiften" : ""}</small></div></div><span class="state-pill">${latestState.phase === "running" ? `${Math.round(progress)}%` : team.members ? "Redo" : "Väntar"}</span><div class="progress-track" style="width:auto;position:absolute;left:11px;right:11px;bottom:4px"><span style="width:${Math.min(100, progress)}%"></span></div></div>`;
  }).join("") || `<p class="status-neutral">Lagen skapas när du sparar matchinställningarna.</p>`;
}

function bindAdminActions() {
  const saveConfig = document.getElementById("save-config");
  if (saveConfig) saveConfig.addEventListener("click", async () => {
    const selectedQuestionIds = [...document.querySelectorAll(".question-select:checked")].map((item) => item.value);
    try {
      await api("/api/admin/config", {
        method: "POST", admin: true,
        body: JSON.stringify({
          teamLimit: document.getElementById("team-count").value,
          teamSize: document.getElementById("team-size").value,
          selectedQuestionIds
        })
      });
      await loadAdmin();
    } catch (error) {
      document.getElementById("config-feedback").innerHTML = status(error.message, "error");
    }
  });
  const addForm = document.getElementById("add-question-form");
  if (addForm) addForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const values = new FormData(addForm);
    try {
      await api("/api/admin/questions", {
        method: "POST", admin: true,
        body: JSON.stringify({ prompt: values.get("prompt"), answer: values.get("answer") })
      });
      await loadAdmin();
    } catch (error) {
      document.getElementById("question-feedback").innerHTML = status(error.message, "error");
    }
  });
  document.querySelectorAll(".delete-question").forEach((button) => button.addEventListener("click", async () => {
    try {
      await api("/api/admin/questions/delete", {
        method: "POST", admin: true, body: JSON.stringify({ id: button.dataset.id })
      });
      await loadAdmin();
    } catch (error) {
      document.getElementById("question-feedback").innerHTML = status(error.message, "error");
    }
  }));
  const start = document.getElementById("start-game");
  if (start) start.addEventListener("click", startGame);
  const next = document.getElementById("next-question");
  if (next) next.addEventListener("click", () => adminAction("/api/admin/next"));
  const finish = document.getElementById("finish-game");
  if (finish) finish.addEventListener("click", () => adminAction("/api/admin/finish"));
  const reset = document.getElementById("reset-game");
  if (reset) reset.addEventListener("click", async () => {
    if (!window.confirm("Starta en ny match? Nuvarande poäng och spelare nollställs.")) return;
    try {
      await api("/api/admin/reset", { method: "POST", admin: true, body: "{}" });
      localStorage.removeItem(ADMIN_TOKEN_KEY);
      await renderAdminLogin();
    } catch (error) {
      document.getElementById("game-feedback").innerHTML = status(error.message, "error");
    }
  });
}

async function startGame() {
  const feedback = document.getElementById("game-feedback");
  const selectedQuestionIds = [...document.querySelectorAll(".question-select:checked")].map((item) => item.value);
  try {
    await api("/api/admin/config", {
      method: "POST",
      admin: true,
      body: JSON.stringify({
        teamLimit: document.getElementById("team-count").value,
        teamSize: document.getElementById("team-size").value,
        selectedQuestionIds
      })
    });
    await api("/api/admin/start", { method: "POST", admin: true, body: "{}" });
    await loadAdmin();
  } catch (error) {
    feedback.innerHTML = status(error.message, "error");
  }
}

async function adminAction(url) {
  const feedback = document.getElementById("game-feedback");
  try {
    await api(url, { method: "POST", admin: true, body: "{}" });
    await loadAdmin();
  } catch (error) {
    feedback.innerHTML = status(error.message, "error");
  }
}

async function pollAdminLive() {
  if (!localStorage.getItem(ADMIN_TOKEN_KEY)) return;
  try {
    latestState = await api("/api/admin/state", { method: "POST", body: "{}", admin: true });
    const roster = document.getElementById("admin-roster");
    if (roster) roster.innerHTML = renderAdminRoster();
    const summary = document.querySelector(".live-summary");
    if (summary) {
      summary.innerHTML = `<div class="mini-stat"><span>Elever anslutna</span><strong>${latestState.players.length}</strong></div><div class="mini-stat"><span>Uppgifter</span><strong>${latestState.questionCount}</strong></div><div class="mini-stat"><span>Progress</span><strong>${latestState.phase === "setup" ? "—" : `${Math.min(latestState.currentIndex + (latestState.phase === "finished" ? 0 : 1), latestState.questionCount)}/${latestState.questionCount}`}</strong></div>`;
    }
    const badge = document.querySelector(".page-heading .state-pill");
    if (badge) {
      badge.textContent = `● ${phaseLabel(latestState.phase)}`;
      badge.classList.toggle("live", latestState.phase === "running");
    }
  } catch (error) {
    if (error.status === 401) {
      clearInterval(window.adminPoll);
      localStorage.removeItem(ADMIN_TOKEN_KEY);
      renderAdminLogin();
    }
  }
}

function renderBoard(state) {
  const sorted = [...state.teams].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, "sv"));
  const leaders = sorted.length && (state.phase === "finished" || state.phase === "setup")
    ? sorted.filter((team) => team.score === sorted[0].score)
    : [];
  let winner = "";
  if (state.phase === "finished" && sorted.length && sorted[0].score > 0) {
    winner = `<div class="winner-banner">${leaders.length > 1 ? "Oavgjort mellan " + leaders.map((team) => esc(team.name)).join(" & ") : "🏆 " + esc(leaders[0].name) + " vinner!"}</div>`;
  }
  const currentQuestion = state.phase === "running" && state.question
    ? `<div class="board-question"><span>UPPGIFT ${state.currentIndex + 1} / ${state.questionCount}</span><strong>${esc(state.question.prompt)}</strong><span>${state.solvedTeamIds.length} / ${state.teams.filter((team) => team.members > 0).length} lag klara</span></div>`
    : "";
  root.innerHTML = `<div class="board-heading"><div><span class="section-kicker">MATTEKAMPEN · RESULTATTAVLA</span><h1>${state.phase === "finished" ? "Snyggt jobbat." : "Lagkampen."}</h1><p>${esc(phaseLabel(state.phase))} · ${state.questionCount} uppgifter</p></div><div class="board-code"><span>MATCHKOD</span><strong>${esc(state.code)}</strong></div></div>
    ${winner}${currentQuestion}${sorted.length ? `<div class="score-grid">${sorted.map((team, index) => {
      const progress = state.phase === "setup" ? 0 :
        (state.currentIndex + (team.solved ? 1 : 0)) / Math.max(1, state.questionCount) * 100;
      return `<article class="score-card ${index === 0 && team.score > 0 ? "rank-1" : ""}"><div class="score-top"><span class="score-team"><span class="team-dot ${teamColor(state.teams.findIndex((item) => item.id === team.id))}"></span>${esc(team.name)}</span><span class="score-rank">#${index + 1}</span></div><div class="score-number">${team.score}<small>poäng</small></div><div class="progress-track"><span style="width:${Math.min(100, progress)}%"></span></div><div style="display:flex;justify-content:space-between;margin-top:8px;color:var(--muted);font-size:10px"><span>${team.members} spelare</span><span>${state.phase === "running" ? (team.solved ? "Uppgift klar" : "Räknar…") : state.phase === "finished" ? "Match klar" : "Redo att spela"}</span></div></article>`;
    }).join("")}</div>` : `<div class="board-empty"><strong>Matchen förbereds</strong>Lagens poäng och progression visas här när läraren har sparat matchinställningarna.</div>`}`;
}

async function loadBoard() {
  try {
    renderBoard(await api("/api/state"));
  } catch (error) {
    root.innerHTML = `<p class="status-error">${esc(error.message)}</p>`;
  }
}

if (page === "student") {
  const storedPlayerId = localStorage.getItem(PLAYER_ID_KEY);
  Promise.all([
    api("/api/state"),
    storedPlayerId ? api(`/api/player?id=${encodeURIComponent(storedPlayerId)}`).catch(() => null) : Promise.resolve(null)
  ]).then(([state, playerResult]) => {
    latestState = state;
    currentPlayer = playerResult ? playerResult.player : null;
    studentRetryAt = playerResult ? playerResult.retryAt : 0;
    renderStudent();
  }).catch((error) => {
    root.innerHTML = `<p class="status-error">${esc(error.message)} Kontrollera att lärarens server är igång.</p>`;
  });
  setInterval(loadStudentState, 2000);
} else if (page === "admin") {
  loadAdmin();
  window.adminPoll = setInterval(pollAdminLive, 2500);
} else if (page === "board") {
  loadBoard();
  setInterval(loadBoard, 2000);
}
