const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const ROOT = __dirname;
const PUBLIC_ROOT = path.join(ROOT, "public");
const DATA_FILE = path.join(ROOT, "mattekampen-data.json");
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PIN = process.env.MATTEKAMPEN_ADMIN_PIN || String(crypto.randomInt(100000, 1000000));
const adminTokens = new Set();
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

function initialState() {
  const questions = [
    { id: crypto.randomUUID(), prompt: "Vad är 7 × 8?", answer: "56" },
    { id: crypto.randomUUID(), prompt: "Vad är 144 ÷ 12?", answer: "12" },
    { id: crypto.randomUUID(), prompt: "Vad är 25 % av 80?", answer: "20" },
    { id: crypto.randomUUID(), prompt: "Vad är 3/4 skrivet i decimalform?", answer: "0,75" },
    { id: crypto.randomUUID(), prompt: "En triangel har vinklarna 60° och 75°. Hur stor är den tredje vinkeln?", answer: "45" }
  ];
  return {
    code: String(crypto.randomInt(100000, 1000000)),
    phase: "setup",
    teamLimit: 4,
    teamSize: 4,
    teams: Array.from({ length: 4 }, (_, index) => ({
      id: `team-${index + 1}`,
      name: `Lag ${index + 1}`,
      score: 0
    })),
    players: {},
    questions,
    selectedQuestionIds: questions.map((question) => question.id),
    currentIndex: 0,
    solvedTeamIds: [],
    cooldownUntilByPlayer: {},
    updatedAt: Date.now()
  };
}

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    if (!saved || !Array.isArray(saved.questions) || !Array.isArray(saved.teams)) {
      throw new Error("Ogiltigt sparat matchformat");
    }
    return saved;
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("Kunde inte läsa sparad match, skapar en ny:", error.message);
    }
    const state = initialState();
    saveState(state);
    return state;
  }
}

let state = loadState();

function saveState(nextState) {
  nextState.updatedAt = Date.now();
  fs.writeFileSync(DATA_FILE, JSON.stringify(nextState, null, 2), "utf8");
}

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

function publicState() {
  const activeQuestion = state.selectedQuestionIds[state.currentIndex];
  const question = state.questions.find((item) => item.id === activeQuestion);
  return {
    code: state.code,
    phase: state.phase,
    teamLimit: state.teamLimit,
    teamSize: state.teamSize,
    teams: state.teams.map((team) => ({
      id: team.id,
      name: team.name,
      score: team.score,
      members: Object.values(state.players).filter((player) => player.teamId === team.id).length,
      solved: state.solvedTeamIds.includes(team.id)
    })),
    questionCount: state.selectedQuestionIds.length,
    currentIndex: state.currentIndex,
    question: state.phase === "running" && question
      ? { id: question.id, prompt: question.prompt }
      : null,
    solvedTeamIds: state.solvedTeamIds
  };
}

function adminState() {
  return {
    ...publicState(),
    players: Object.values(state.players),
    questions: state.questions.map((question) => ({
      ...question,
      selected: state.selectedQuestionIds.includes(question.id)
    })),
    selectedQuestionIds: state.selectedQuestionIds
  };
}

function requireAdmin(request, response) {
  const token = request.headers.authorization;
  if (!token || !adminTokens.has(token.replace(/^Bearer\s+/i, ""))) {
    sendJson(response, 401, { error: "Du behöver logga in som lärare." });
    return false;
  }
  return true;
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error("Förfrågan är för stor."));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Ogiltig JSON."));
      }
    });
    request.on("error", reject);
  });
}

function normalizedAnswer(value) {
  return String(value).trim().toLocaleLowerCase("sv-SE")
    .replace(/\s+/g, "")
    .replace(/,/g, ".");
}

function advanceQuestion() {
  state.currentIndex += 1;
  state.solvedTeamIds = [];
  if (state.currentIndex >= state.selectedQuestionIds.length) {
    state.phase = "finished";
  }
  saveState(state);
}

async function handleApi(request, response, pathname) {
  if (request.method === "GET" && pathname === "/api/state") {
    sendJson(response, 200, publicState());
    return;
  }
  if (request.method === "GET" && pathname === "/api/player") {
    const playerId = new URL(request.url, `http://${request.headers.host || "localhost"}`).searchParams.get("id");
    const player = playerId ? state.players[playerId] : null;
    sendJson(response, player ? 200 : 404, player
      ? { player, retryAt: state.cooldownUntilByPlayer[player.id] || 0 }
      : { error: "Spelaren hittades inte." });
    return;
  }

  if (request.method !== "POST") {
    sendJson(response, 405, { error: "Metoden stöds inte." });
    return;
  }

  let body;
  try {
    body = await readBody(request);
  } catch (error) {
    sendJson(response, 400, { error: error.message });
    return;
  }

  if (pathname === "/api/admin/login") {
    if (String(body.pin || "") !== ADMIN_PIN) {
      sendJson(response, 401, { error: "Fel lärarkod." });
      return;
    }
    const token = crypto.randomBytes(32).toString("hex");
    adminTokens.add(token);
    sendJson(response, 200, { token });
    return;
  }

  if (pathname === "/api/join") {
    if (state.phase !== "setup") {
      sendJson(response, 409, { error: "Matchen har redan startat." });
      return;
    }
    const playerId = String(body.playerId || "");
    const name = String(body.name || "").trim().slice(0, 24);
    const teamId = String(body.teamId || "");
    if (!playerId || !name || !teamId) {
      sendJson(response, 400, { error: "Fyll i namn och välj ett lag." });
      return;
    }
    if (String(body.code || "") !== state.code) {
      sendJson(response, 403, { error: "Matchkoden stämmer inte. Kontrollera koden på tavlan." });
      return;
    }
    const team = state.teams.find((item) => item.id === teamId);
    if (!team) {
      sendJson(response, 400, { error: "Välj ett lag som finns i matchen." });
      return;
    }
    const existingPlayer = state.players[playerId];
    if (!existingPlayer) {
      const members = Object.values(state.players).filter((player) => player.teamId === teamId).length;
      if (members >= state.teamSize) {
        sendJson(response, 409, { error: `${team.name} är fullt.` });
        return;
      }
    } else if (existingPlayer.teamId !== teamId) {
      sendJson(response, 409, { error: "Den här enheten är redan ansluten till ett annat lag." });
      return;
    }
    state.players[playerId] = { id: playerId, name, teamId };
    saveState(state);
    sendJson(response, 200, { player: state.players[playerId], state: publicState() });
    return;
  }

  if (pathname === "/api/answer") {
    const player = state.players[String(body.playerId || "")];
    if (state.phase !== "running" || !player) {
      sendJson(response, 409, { error: "Du är inte med i en pågående match." });
      return;
    }
    if (state.solvedTeamIds.includes(player.teamId)) {
      sendJson(response, 409, { error: "Ditt lag har redan klarat den här uppgiften." });
      return;
    }
    const now = Date.now();
    const retryAt = state.cooldownUntilByPlayer[player.id] || 0;
    if (retryAt > now) {
      sendJson(response, 429, { error: "Vänta lite innan du försöker igen.", retryAt });
      return;
    }
    const questionId = state.selectedQuestionIds[state.currentIndex];
    const question = state.questions.find((item) => item.id === questionId);
    if (!question) {
      sendJson(response, 500, { error: "Matchens aktuella uppgift saknas." });
      return;
    }
    if (normalizedAnswer(body.answer) !== normalizedAnswer(question.answer)) {
      const until = now + 5000;
      state.cooldownUntilByPlayer[player.id] = until;
      saveState(state);
      sendJson(response, 200, {
        correct: false,
        message: "Inte riktigt. Vänta 5 sekunder innan du försöker igen.",
        retryAt: until
      });
      return;
    }
    const team = state.teams.find((item) => item.id === player.teamId);
    team.score += 1;
    state.solvedTeamIds.push(team.id);
    const activeTeams = state.teams.filter((item) =>
      Object.values(state.players).some((member) => member.teamId === item.id)
    );
    const roundComplete = activeTeams.length > 0 &&
      activeTeams.every((item) => state.solvedTeamIds.includes(item.id));
    const answeredQuestionId = question.id;
    saveState(state);
    sendJson(response, 200, {
      correct: true,
      message: `Rätt svar! ${team.name} får en poäng.`,
      state: publicState(),
      roundComplete
    });
    if (roundComplete) {
      setTimeout(() => {
        if (state.phase === "running" &&
            state.selectedQuestionIds[state.currentIndex] === answeredQuestionId &&
            activeTeams.every((item) => state.solvedTeamIds.includes(item.id))) {
          advanceQuestion();
        }
      }, 1200);
    }
    return;
  }

  if (!requireAdmin(request, response)) return;

  if (pathname === "/api/admin/state") {
    sendJson(response, 200, adminState());
    return;
  }
  if (pathname === "/api/admin/config") {
    if (state.phase !== "setup") {
      sendJson(response, 409, { error: "Matchinställningarna kan inte ändras när matchen har startat." });
      return;
    }
    const teamLimit = Number(body.teamLimit);
    const teamSize = Number(body.teamSize);
    const selectedQuestionIds = Array.isArray(body.selectedQuestionIds)
      ? body.selectedQuestionIds.map(String)
      : [];
    if (!Number.isInteger(teamLimit) || teamLimit < 2 || teamLimit > 8 ||
        !Number.isInteger(teamSize) || teamSize < 1 || teamSize > 12) {
      sendJson(response, 400, { error: "Välj 2–8 lag och 1–12 elever per lag." });
      return;
    }
    if (selectedQuestionIds.length === 0 ||
        selectedQuestionIds.some((id) => !state.questions.some((question) => question.id === id))) {
      sendJson(response, 400, { error: "Välj minst en uppgift från uppgiftsbanken." });
      return;
    }
    const rosterCounts = new Map();
    for (const player of Object.values(state.players)) {
      const teamNumber = Number(player.teamId.replace("team-", ""));
      if (!Number.isInteger(teamNumber) || teamNumber < 1 || teamNumber > teamLimit) {
        sendJson(response, 409, { error: "Ett lag som redan har elever skulle tas bort. Be dem byta lag eller starta en ny match." });
        return;
      }
      rosterCounts.set(teamNumber, (rosterCounts.get(teamNumber) || 0) + 1);
    }
    if ([...rosterCounts.values()].some((count) => count > teamSize)) {
      sendJson(response, 409, { error: "Ett lag har fler elever än den valda lagstorleken." });
      return;
    }
    state.teamLimit = teamLimit;
    state.teamSize = teamSize;
    state.teams = Array.from({ length: teamLimit }, (_, index) => ({
      id: `team-${index + 1}`,
      name: `Lag ${index + 1}`,
      score: 0
    }));
    state.selectedQuestionIds = selectedQuestionIds;
    state.players = Object.fromEntries(
      Object.entries(state.players).filter(([, player]) => state.teams.some((team) => team.id === player.teamId))
    );
    saveState(state);
    sendJson(response, 200, adminState());
    return;
  }
  if (pathname === "/api/admin/questions") {
    if (state.phase !== "setup") {
      sendJson(response, 409, { error: "Uppgiftsbanken kan bara ändras före matchen." });
      return;
    }
    const prompt = String(body.prompt || "").trim().slice(0, 300);
    const answer = String(body.answer || "").trim().slice(0, 100);
    if (!prompt || !answer) {
      sendJson(response, 400, { error: "Skriv både en uppgift och ett svar." });
      return;
    }
    const question = { id: crypto.randomUUID(), prompt, answer };
    state.questions.push(question);
    saveState(state);
    sendJson(response, 201, adminState());
    return;
  }
  if (pathname === "/api/admin/questions/delete") {
    if (state.phase !== "setup") {
      sendJson(response, 409, { error: "Uppgifter kan bara tas bort före matchen." });
      return;
    }
    const id = String(body.id || "");
    state.questions = state.questions.filter((question) => question.id !== id);
    state.selectedQuestionIds = state.selectedQuestionIds.filter((questionId) => questionId !== id);
    saveState(state);
    sendJson(response, 200, adminState());
    return;
  }
  if (pathname === "/api/admin/start") {
    if (state.phase !== "setup" || !state.selectedQuestionIds.length || !state.teams.length) {
      sendJson(response, 409, { error: "Kontrollera lag och välj minst en uppgift innan du startar." });
      return;
    }
    if (!Object.keys(state.players).length) {
      sendJson(response, 409, { error: "Vänta tills minst en elev har anslutit." });
      return;
    }
    state.teams.forEach((team) => { team.score = 0; });
    state.currentIndex = 0;
    state.solvedTeamIds = [];
    state.cooldownUntilByPlayer = {};
    state.phase = "running";
    saveState(state);
    sendJson(response, 200, adminState());
    return;
  }
  if (pathname === "/api/admin/next") {
    if (state.phase !== "running") {
      sendJson(response, 409, { error: "Det finns ingen aktiv uppgift att gå vidare från." });
      return;
    }
    advanceQuestion();
    sendJson(response, 200, adminState());
    return;
  }
  if (pathname === "/api/admin/finish") {
    if (state.phase !== "running") {
      sendJson(response, 409, { error: "Det finns ingen pågående match att avsluta." });
      return;
    }
    state.phase = "finished";
    saveState(state);
    sendJson(response, 200, adminState());
    return;
  }
  if (pathname === "/api/admin/reset") {
    const next = initialState();
    if (Array.isArray(state.questions) && state.questions.length) {
      next.questions = state.questions;
      next.selectedQuestionIds = state.selectedQuestionIds.filter((id) =>
        next.questions.some((question) => question.id === id)
      );
      if (!next.selectedQuestionIds.length) {
        next.selectedQuestionIds = next.questions.map((question) => question.id);
      }
      next.teamLimit = state.teamLimit;
      next.teamSize = state.teamSize;
      next.teams = Array.from({ length: next.teamLimit }, (_, index) => ({
        id: `team-${index + 1}`,
        name: `Lag ${index + 1}`,
        score: 0
      }));
    }
    saveState(next);
    state = next;
    adminTokens.clear();
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 404, { error: "API-anropet finns inte." });
}

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, `http://${request.headers.host || "localhost"}`).pathname;
  if (pathname.startsWith("/api/")) {
    handleApi(request, response, pathname).catch((error) => {
      console.error("API-fel:", error);
      if (!response.headersSent) sendJson(response, 500, { error: "Ett oväntat serverfel inträffade." });
    });
    return;
  }

  const requestedPath = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const filePath = path.resolve(PUBLIC_ROOT, `.${requestedPath}`);
  if (!filePath.startsWith(`${PUBLIC_ROOT}${path.sep}`)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (error, contents) => {
    if (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 500);
      response.end(error.code === "ENOENT" ? "Sidan hittades inte." : "Kunde inte läsa sidan.");
      return;
    }
    response.writeHead(200, {
      "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    response.end(contents);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Mattekampen körs på http://localhost:${PORT}`);
  console.log(`Lärarkod: ${ADMIN_PIN}`);
  for (const [name, interfaces] of Object.entries(os.networkInterfaces())) {
    for (const network of interfaces || []) {
      if (network.family === "IPv4" && !network.internal) {
        console.log(`Öppna på elevens enhet: http://${network.address}:${PORT}`);
      }
    }
  }
});
