import { createHmac, timingSafeEqual } from "node:crypto";

const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

function respond(statusCode, body) {
  return new Response(JSON.stringify(body), {
    status: statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

function configurationError() {
  const missing = [
    ["SUPABASE_URL", process.env.SUPABASE_URL],
    ["SUPABASE_SERVICE_ROLE_KEY", process.env.SUPABASE_SERVICE_ROLE_KEY],
    ["MATTEKAMPEN_ADMIN_PIN", process.env.MATTEKAMPEN_ADMIN_PIN],
    ["MATTEKAMPEN_ADMIN_SECRET", process.env.MATTEKAMPEN_ADMIN_SECRET]
  ].filter(([, value]) => !value).map(([name]) => name);
  if (process.env.MATTEKAMPEN_ADMIN_SECRET && process.env.MATTEKAMPEN_ADMIN_SECRET.length < 32) {
    missing.push("MATTEKAMPEN_ADMIN_SECRET (minst 32 tecken)");
  }
  return missing.length ? `Netlify-variabler saknas: ${missing.join(", ")}.` : null;
}

function sign(payload) {
  return createHmac("sha256", process.env.MATTEKAMPEN_ADMIN_SECRET)
    .update(payload)
    .digest("base64url");
}

function secureEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function createAdminToken() {
  const payload = Buffer.from(JSON.stringify({ expiresAt: Date.now() + TOKEN_TTL_MS })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function isAdmin(request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, signature] = parts;
  if (!payload || !signature) return false;
  const expected = sign(payload);
  if (!secureEqual(signature, expected)) return false;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).expiresAt > Date.now();
  } catch {
    return false;
  }
}

function normalizeState(state) {
  const activeId = state.selectedQuestionIds[state.currentIndex];
  const question = state.questions.find((item) => item.id === activeId);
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

function normalizeAdminState(state) {
  return {
    ...normalizeState(state),
    players: Object.values(state.players),
    questions: state.questions.map((question) => ({
      ...question,
      selected: state.selectedQuestionIds.includes(question.id)
    })),
    selectedQuestionIds: state.selectedQuestionIds
  };
}

async function supabaseRequest(path, options = {}) {
  const projectUrl = process.env.SUPABASE_URL.replace(/\/+$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const authorizationHeaders = serviceKey.startsWith("sb_secret_")
    ? {}
    : { Authorization: `Bearer ${serviceKey}` };
  const response = await fetch(`${projectUrl}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: serviceKey,
      ...authorizationHeaders,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    console.error("Supabase request failed:", response.status, body?.message || response.statusText);
    throw new Error("Databasen kunde inte behandla matchen. Kontrollera Supabase-inställningarna.");
  }
  return body;
}

async function readState() {
  const rows = await supabaseRequest("mattekampen_state?id=eq.1&select=data");
  if (!Array.isArray(rows) || !rows[0]?.data) {
    throw new Error("Matchdatabasen saknar startdata. Kör supabase/schema.sql i Supabase SQL Editor.");
  }
  return rows[0].data;
}

async function applyAction(action, body) {
  const result = await supabaseRequest("rpc/mattekampen_apply_action", {
    method: "POST",
    body: JSON.stringify({ p_action: action, p_body: body })
  });
  if (!result || typeof result.status !== "number") {
    throw new Error("Databasen returnerade ett ogiltigt svar.");
  }
  return result;
}

async function requestBody(request) {
  try {
    return await request.json();
  } catch {
    throw new Error("Ogiltig JSON i förfrågan.");
  }
}

export default async function handler(request) {
  const missingConfiguration = configurationError();
  if (missingConfiguration) return respond(503, { error: missingConfiguration });

  const url = new URL(request.url);
  let pathname = url.pathname;
  pathname = pathname.replace(/^\/\.netlify\/functions\/api(?=\/|$)/, "/api");

  try {
    if (request.method === "GET" && pathname === "/api/state") {
      return respond(200, normalizeState(await readState()));
    }

    if (request.method === "GET" && pathname === "/api/player") {
      const state = await readState();
      const player = state.players[url.searchParams.get("id") || ""];
      return player
        ? respond(200, {
          player,
          retryAt: state.cooldownUntilByPlayer[player.id] || 0
        })
        : respond(404, { error: "Spelaren hittades inte." });
    }

    if (request.method !== "POST") {
      return respond(405, { error: "Metoden stöds inte." });
    }

    const body = await requestBody(request);
    if (pathname === "/api/admin/login") {
      if (!secureEqual(body.pin || "", process.env.MATTEKAMPEN_ADMIN_PIN)) {
        return respond(401, { error: "Fel lärarkod." });
      }
      return respond(200, { token: createAdminToken() });
    }

    if (pathname === "/api/join") {
      const result = await applyAction("join", body);
      return respond(result.status, result.status < 400
        ? { player: result.data.player, state: normalizeState(await readState()) }
        : { error: result.error });
    }

    if (pathname === "/api/answer") {
      const result = await applyAction("answer", body);
      if (result.status >= 400) return respond(result.status, { error: result.error, retryAt: result.retryAt });
      const answer = result.data;
      return respond(result.status, answer.correct
        ? {
          correct: true,
          message: answer.message,
          state: normalizeState(answer.state),
          roundComplete: answer.roundComplete
        }
        : { correct: false, message: answer.message, retryAt: answer.retryAt });
    }

    const adminRoutes = {
      "/api/admin/state": null,
      "/api/admin/config": "configure",
      "/api/admin/questions": "add_question",
      "/api/admin/questions/delete": "delete_question",
      "/api/admin/start": "start",
      "/api/admin/next": "next",
      "/api/admin/finish": "finish",
      "/api/admin/reset": "reset"
    };
    if (!Object.hasOwn(adminRoutes, pathname)) return respond(404, { error: "API-anropet finns inte." });
    if (!isAdmin(request)) return respond(401, { error: "Du behöver logga in som lärare." });

    if (pathname === "/api/admin/state") {
      return respond(200, normalizeAdminState(await readState()));
    }

    const result = await applyAction(adminRoutes[pathname], body);
    if (result.status >= 400) return respond(result.status, { error: result.error });
    if (pathname === "/api/admin/reset") return respond(200, result.data);
    return respond(200, normalizeAdminState(result.data));
  } catch (error) {
    console.error("Netlify API error:", error);
    return respond(error.message === "Ogiltig JSON i förfrågan." ? 400 : 500, {
      error: error.message || "Ett oväntat serverfel inträffade."
    });
  }
}
