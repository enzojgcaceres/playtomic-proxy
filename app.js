const express = require("express");
const axios = require("axios");
const crypto = require("crypto");
const { DateTime } = require("luxon");

const app = express();
const PORT = process.env.PORT || 3000;

/* ==========================
 * Parser JSON seguro (evita crashear con body vacío)
 * ========================== */
// ⛔️ NO uses app.use(express.json()) directo.
const jsonParser = express.json({ strict: true, limit: "1mb" });
app.use((req, res, next) => {
  const method = req.method;
  if (method === "GET" || method === "HEAD") return next();

  const ct = String(req.headers["content-type"] || "").toLowerCase();
  const hasJsonCT = ct.includes("application/json");

  const hasBody =
    req.headers["transfer-encoding"] !== undefined ||
    parseInt(req.headers["content-length"] || "0", 10) > 0;

  if (!hasJsonCT || !hasBody) return next();
  return jsonParser(req, res, next);
});

/* ==========================
 * Normalización de URL (espacios vs %20)
 * ========================== */
app.use((req, _res, next) => {
  const original = req.url;
  req.url = req.url.replace(/%20/g, " ").replace(/\s+$/g, "");
  if (original !== req.url)
    console.warn(`Trimmed URL: "${original}" -> "${req.url}"`);
  next();
});

/* ==========================
 * Config & constantes
 * ========================== */

// Cabeceras que imitan a un navegador/app para evitar bloqueos
const BROWSER_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'Origin': 'https://manager.playtomic.io',
    'Referer': 'https://manager.playtomic.io/'
};

const STATIC_COURT_MAP = {
  1: "085e3c35-0efd-4887-9a0e-011e9985a762",
  2: "4c5706b8-e8a8-4463-9b10-e6b6a2e63139",
  3: "50ed3bc3-5261-4ff4-b3f8-24e1c9d92300",
  4: "ab5d3263-f761-415c-8013-773c9b16dd53",
  5: "50ed3bc3-5261-4ff4-b3f8-24e1c9d92300",
  6: "70a53228-79ca-439f-ac2c-3d46e8c85085",
  7: "51a3690e-9ea8-4d7a-97bc-17527749f046", // (si aplica, ajustá a tu tenant)
};

// Credenciales Playtomic (usa variables de entorno en producción)
const EMAIL = process.env.PLAYTOMIC_EMAIL || "tropicalpadelpv@gmail.com";
const PASSWORD = process.env.PLAYTOMIC_PASSWORD || "tropicalPADEL2025";

const CLUB_TZ = "America/Mexico_City";
const CLUB_FIXED_OFFSET = "-06:00";

const TENANT_ID =
  process.env.PLAYTOMIC_TENANT || "ab9c7555-3ba5-4b57-bbf8-6c7e7f344178";
const TENANT_TZ = "America/Mexico_City";

/* =============
* Autenticación (Actualizada con Roles v3)
* ============= */
const loginAndGetToken = async () => {
    if (!EMAIL || !PASSWORD) {
        throw new Error("Faltan PLAYTOMIC_EMAIL/PLAYTOMIC_PASSWORD en las variables de entorno");
    }

    try {
        console.log("--- 🔑 Intentando login en v3 con Roles ---");
        
        const url = 'https://api.playtomic.io/v3/auth/login'; 
        
        const payload = {
            email: EMAIL,
            password: PASSWORD,
            requested_user_roles: [
                "ROLE_TENANT_MANAGER", 
                "ROLE_ACTIVITY_MANAGER", 
                "ROLE_ORGANIZATION_MANAGER", 
                "ROLE_ORGANIZATION_OWNER"
            ]
        };

        const response = await axios.post(url, payload, {
            headers: { 
                ...BROWSER_HEADERS, 
                'Content-Type': 'application/json' 
            }
        });
        
        if (response.data && response.data.access_token) {
            console.log("✅ LOGIN EXITOSO (Token obtenido con roles de Manager)");
            return response.data.access_token;
        } else {
            throw new Error("No se recibió access_token en la respuesta");
        }

    } catch (error) {
        const status = error.response?.status || 'Error de Conexión';
        const data = error.response?.data || error.message;
        
        console.error("❌ ERROR EN LOGIN:", status);
        console.error("Detalle:", JSON.stringify(data));
        
        throw new Error(`Fallo en la autenticación: ${status}. Verifica credenciales y roles.`);
    }
};

/* ==========================
 * Helpers de fecha/hora
 * ========================== */
const convertDateFormat = (dateString) => {
  if (dateString?.includes("-") && dateString.length === 10) {
    const parts = dateString.split("-");
    if (parts[0].length === 4) return dateString; // YYYY-MM-DD
    if (parts[2].length === 4) return `${parts[2]}-${parts[1]}-${parts[0]}`; // DD-MM-YYYY -> YYYY-MM-DD
  }
  return dateString;
};

function dateFromDayMonth(dm, tz = TENANT_TZ) {
  const s = String(dm).replace(/[/.]/g, "-").trim();
  const m = s.match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) throw new Error("date_dm inválido (usa DD-MM o DD/MM)");
  const DD = parseInt(m[1], 10);
  const MM = parseInt(m[2], 10);
  if (MM < 1 || MM > 12 || DD < 1 || DD > 31)
    throw new Error("date_dm fuera de rango");
  const now = DateTime.now().setZone(tz);
  const year = now.month === 12 && MM === 1 ? now.year + 1 : now.year;
  const dt = DateTime.fromObject({ year, month: MM, day: DD }, { zone: tz });
  if (!dt.isValid) throw new Error("date_dm inválido");
  return dt.toISODate();
}

const timeToMinutes = (time) => {
  const [h, m] = String(time).split(":").map(Number);
  return h * 60 + m;
};

const ensureUTC = (iso) => (/[zZ]$/.test(iso) ? iso : `${iso}Z`);

const isoToLocalHHMM = (isoString) => {
  const iso = ensureUTC(isoString);
  const d = new Date(iso); // UTC
  const fmt = new Intl.DateTimeFormat("es-MX", {
    timeZone: CLUB_TZ,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(d).map((p) => [p.type, p.value])
  );
  return `${parts.hour}:${parts.minute}`;
};

const localToUTC = (yyyy_mm_dd, hh_mm) => {
  const d = new Date(`${yyyy_mm_dd}T${hh_mm}:00${CLUB_FIXED_OFFSET}`);
  return d.toISOString().replace(".000Z", "Z");
};

/* =================================================
 * Conversión a respuesta “amigable”
 * ================================================= */
const DEFAULT_GRANULARITY_MIN = 30;

const generateFriendlyResponse = (data, params) => {
  const stepMin = Number(params.granularity || DEFAULT_GRANULARITY_MIN);

  const toMin = (hhmm) => {
    const [h, m] = String(hhmm).split(":").map(Number);
    return h * 60 + m;
  };
  const toHHMM = (mins) =>
    String(Math.floor(mins / 60)).padStart(2, "0") +
    ":" +
    String(mins % 60).padStart(2, "0");

  const groupContiguous = (starts, duration) => {
    const d = Number(duration || 60);
    const s = [...new Set(starts)].sort();
    if (!s.length) return [];
    let blocks = [];
    let blockStart = toMin(s[0]);
    let lastStart = toMin(s[0]);
    let blockEnd = blockStart + d;
    for (let i = 1; i < s.length; i++) {
      const curStart = toMin(s[i]);
      if (curStart === lastStart + stepMin) {
        blockEnd = curStart + d;
        lastStart = curStart;
        continue;
      }
      blocks.push(`${toHHMM(blockStart)}–${toHHMM(blockEnd)}`);
      blockStart = curStart;
      lastStart = curStart;
      blockEnd = curStart + d;
    }
    blocks.push(`${toHHMM(blockStart)}–${toHHMM(blockEnd)}`);
    return blocks;
  };

  const byNum = new Map();
  (data || []).forEach((c) => {
    const m = String(c.cancha).match(/\d+/);
    const num = m ? Number(m[0]) : null;
    if (num) byNum.set(num, c);
  });

  let header = "";
  const dmParam = params?.date_dm ?? params?.date_md;
  if (dmParam) header = `🎾 ${String(dmParam).replace(/-/g, "/")}`;
  else if (params?.date) {
    try {
      header = `🎾 ${DateTime.fromISO(params.date).toFormat("dd/LL")}`;
    } catch {}
  }

  const lines = [];
  if (header) lines.push(header);

  for (let n = 1; n <= 7; n++) {
    const court = byNum.get(n) || { cancha: `Cancha ${n}`, horarios: [] };
    const slots = (court.horarios || []).filter((s) =>
      Number.isFinite(+s.duration)
    );
    if (!slots.length) {
      lines.push(`🏟 Cancha ${n}: ❌`);
      continue;
    }
    const freq = slots.reduce(
      (acc, s) => ((acc[s.duration] = (acc[s.duration] || 0) + 1), acc),
      {}
    );
    const duration = Number(
      Object.entries(freq).sort((a, b) => b[1] - a[1])[0][0]
    );
    const starts = slots
      .filter((s) => Number(s.duration) === duration)
      .map((s) => s.time);
    const blocks = groupContiguous(starts, duration);
    lines.push(`🏟 Cancha ${n}: ${blocks.length ? blocks.join(" ; ") : "❌"}`);
  }

  const hardLimit = 1000;
  let out = lines.join("\n");
  if (out.length > hardLimit) {
    const keep = [];
    for (const line of lines) {
      if (
        (keep.join("\n") + (keep.length ? "\n" : "") + line).length <=
        hardLimit - 1
      )
        keep.push(line);
      else break;
    }
    out = keep.join("\n") + "…";
  }
  return out;
};

/* ===========================================
 * Disponibilidad via Manager
 * =========================================== */
const CLUB_OPEN = "07:00";
const CLUB_CLOSE = "23:00";

function intervalsOverlap(a1, a2, b1, b2) {
  return a1 < b2 && b1 < a2;
}

function generateTicks(fromHHMM, toHHMM, stepMin) {
  const ticks = [];
  let m = timeToMinutes(fromHHMM);
  const end = timeToMinutes(toHHMM);
  while (m + stepMin <= end) {
    const hh = String(Math.floor(m / 60)).padStart(2, "0");
    const mm = String(m % 60).padStart(2, "0");
    ticks.push(`${hh}:${mm}`);
    m += stepMin;
  }
  return ticks;
}

function isFreeSlot(startHHMM, durationMin, busyLocalIntervals) {
  const s = timeToMinutes(startHHMM);
  const e = s + durationMin;
  for (const itv of busyLocalIntervals) {
    const bs = timeToMinutes(itv.start);
    const be = timeToMinutes(itv.end);
    if (intervalsOverlap(s, e, bs, be)) return false;
  }
  return true;
}

async function loadManagerDay({ token, dayISO }) {
  const url = `https://api.playtomic.io/v1/occupancy/daily?tenant_id=${TENANT_ID}&local_day=${dayISO}`;
  const { data } = await axios.get(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "x-requested-with": "com.playtomic.manager",
    },
  });
  return data || [];
}

function toLocalBusyIntervals(locks) {
  return (locks || []).map((l) => ({
    start: isoToLocalHHMM(l.start),
    end: isoToLocalHHMM(l.end),
    duration: l.duration,
    type: l.object_type,
  }));
}

function buildAvailabilityForCourt({ courtMeta, busyLocalIntervals, params }) {
  const { duration, startTime, endTime, granularity } = params;
  const dayStart = startTime || CLUB_OPEN;
  const dayEnd = endTime || CLUB_CLOSE;
  const step = Number(granularity || DEFAULT_GRANULARITY_MIN);

  const durations = [Number(duration || 60)];
  const ticks = generateTicks(dayStart, dayEnd, step);
  const horarios = [];

  const resourceName =
    courtMeta?.name ||
    courtMeta?.resource_name ||
    (courtMeta?.display_number
      ? `Cancha ${courtMeta.display_number}`
      : `Recurso ${courtMeta?.resource_id}`);

  for (const tick of ticks) {
    for (const dur of durations) {
      if (isFreeSlot(tick, dur, busyLocalIntervals)) {
        horarios.push({
          time: tick,
          duration: dur,
          price: "—",
          slot_id: null,
          start_time_iso: null,
        });
      }
    }
  }

  return {
    cancha: resourceName,
    resource_id: courtMeta.resource_id,
    fecha: params.date,
    horarios,
  };
}

/* ======================
 * Utilidades de Manager
 * ====================== */
const toISOZ = (dt) => dt.toUTC().toISO({ suppressMilliseconds: true });
const parseHHMM = (hhmm) => {
  const [h, m] = String(hhmm).split(":").map(Number);
  return { hour: h, minute: m || 0 };
};

function extractDisplayNumber(name) {
  const s = String(name || "");
  let m = s.match(/cancha\s*(\d+)/i);
  if (m) return parseInt(m[1], 10);
  m = s.match(/(^|\s)(\d{1,2})(?=\s*[-(])/i);
  if (m) return parseInt(m[2], 10);
  return null;
}

async function fetchCourtDirectory({ token, localDay }) {
  const url = `https://api.playtomic.io/v1/occupancy/daily?tenant_id=${TENANT_ID}&local_day=${localDay}`;
  const { data } = await axios.get(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "x-requested-with": "com.playtomic.manager",
    },
  });
  return (data || []).map((r, i) => {
    const name = r.resource_name || `Cancha ${i + 1}`;
    const display_number = extractDisplayNumber(name) ?? i + 1;
    return { column: i + 1, display_number, name, resource_id: r.resource_id };
  });
}

const COURT_CACHE_TTL_MS = 5 * 60 * 1000;
let courtCache = { ts: 0, items: [], day: null };

async function getCourtsCached({ token, localDay }) {
  // (Si querés cache real, usá courtCache arriba)
  const url = `https://api.playtomic.io/v1/tenants/${TENANT_ID}`;
  const { data } = await axios.get(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "x-requested-with": "com.playtomic.manager",
    },
  });
  console.log(data.resources);
  return data.resources || [];
}

const norm = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();

async function resolveResourceId({
  token,
  resource_id,
  court_number,
  court_name,
  startISO,
}) {
  if (resource_id) return resource_id;
  const localDay = DateTime.fromISO(startISO, { setZone: true })
    .setZone(TENANT_TZ)
    .toISODate();
  const courts = await getCourtsCached({ token, localDay });

  if (court_name) {
    const key = norm(court_name);
    const hit = courts.find(
      (c) => norm(c.name) === key || norm(`cancha ${c.name}`) === key
    );
    if (hit) return hit.resource_id;
  }

  throw new Error("No se pudo resolver la cancha");
}

function idempotencyKey({ tenant_id, resource_id, startISO, endISO }) {
  const seed = `${tenant_id}:${resource_id}:${startISO}:${endISO}`;
  return crypto.createHash("sha256").update(seed).digest("hex").slice(0, 32);
}

async function postMatchWithRetry({ token, payload, maxRetries = 3 }) {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "x-requested-with": "com.playtomic.manager",
    "Idempotency-Key": idempotencyKey({
      tenant_id: payload.tenant_id,
      resource_id: payload.resource_id,
      startISO: payload.start_date,
      endISO: payload.end_date,
    }),
  };

//   const payloads = {
//     "visibility": "HIDDEN",
//     "is_playtomic_managed": false,
//     "max_players_per_team": 2,
//     "description": null,
//     "end_date": "2026-03-03T18:45Z",
//     "private_notes": null,
//     "registration_info": {
//         "payment_type": "SINGLE_PAYER",
//         "registrations": [
//             {
//                 "merchant_player_id": "guest:1770839154368:eed39460",
//                 "name": "Jugador 1"
//             },
//             {},
//             {},
//             {}
//         ]
//     },
//     "resource_id": "51a3690e-9ea8-4d7a-97bc-17527749f046",
//     "sport_id": "PADEL",
//     "start_date": "2026-03-03T17:15Z",
//     "tenant_id": "ab9c7555-3ba5-4b57-bbf8-6c7e7f344178"
// };

  let last;
  for (let a = 1; a <= maxRetries; a++) {
    const resp = await axios.post(
      "https://api.playtomic.io/v1/matches",
      payload,
      {
        headers,
        timeout: 15000,
        validateStatus: () => true,
      }
    );
    if (resp.status >= 200 && resp.status < 300) return resp;

    const locked =
      resp.status === 409 &&
      (String(resp.data?.status || "").includes("LOCKED") ||
        String(resp.data?.localized_message || "")
          .toLowerCase()
          .includes("locked"));

    if (locked && a < maxRetries) {
      await new Promise((r) =>
        setTimeout(r, 800 * a + Math.floor(Math.random() * 400))
      );
      continue;
    }
    last = resp;
    break;
  }
  return last;
}

function resolveResourceIdStatic(court_number) {
  const n = parseInt(court_number, 10);
  const rid = STATIC_COURT_MAP[n] || null;
  if (!rid)
    throw new Error(`Cancha ${court_number}: faltan datos en STATIC_COURT_MAP`);
  return rid;
}

/* -------------------------------
 * GET /manager-availability
 * ------------------------------- */
app.get("/manager-availability", async (req, res) => {
  try {
    const token = await loginAndGetToken();
    console.log(token);
    let {
      date,
      date_dm,
      date_md,
      startTime,
      endTime,
      duration,
      court_number,
      granularity,
      format,
    } = req.query;

    const dm = date_dm ?? date_md;
    try {
      date = dm
        ? dateFromDayMonth(dm, TENANT_TZ)
        : date
        ? convertDateFormat(date)
        : DateTime.now().setZone(TENANT_TZ).toISODate();
    } catch (e) {
      return res.status(400).json({ error: String(e.message) });
    }

    const courts = await getCourtsCached({ token, localDay: date });
    const dayData = await loadManagerDay({ token, dayISO: date });

    const courtFilter = court_number
      ? courts.filter((c) => c.display_number === Number(court_number))
      : courts;

    const byResource = new Map(
      dayData.map((r) => [String(r.resource_id), r.locks || []])
    );

    const params = { date, startTime, endTime, duration, granularity };

    const nameByResource = new Map(
      courts.map((c) => [String(c.resource_id), c.name])
    );

    const processed = courtFilter.map((c) => {
      const locks = byResource.get(String(c.resource_id)) || [];
      const busyLocal = toLocalBusyIntervals(locks);

      const canchaName =
        nameByResource.get(String(c.resource_id)) || `Recurso ${c.resource_id}`;

      return buildAvailabilityForCourt({
        courtMeta: {
          ...c,
          name: canchaName,
        },
        busyLocalIntervals: busyLocal,
        params,
      });
    });

    const message = generateFriendlyResponse(processed, {
      date,
      date_dm: dm,
      startTime,
      endTime,
      duration,
      granularity,
    });
    if ((format || "chat") === "chat")
      return res.json({ external_id: `mgr-${Date.now()}`, message });
    return res.json({ date, data: processed });
  } catch (err) {
    return res.status(500).json({
      error: "Error calculando disponibilidad (Manager)",
      details: err?.message,
    });
  }
});

/* -----------------------------------------
 * GET /manager-availability/summary
 * ----------------------------------------- */
app.get("/manager-availability/summary", async (req, res) => {
  try {
    const token = await loginAndGetToken();
    let {
      date,
      date_dm,
      date_md,
      startTime,
      endTime,
      duration,
      granularity,
      format,
    } = req.query;

    const dm = date_dm ?? date_md;
    try {
      date = dm
        ? dateFromDayMonth(dm, TENANT_TZ)
        : date
        ? convertDateFormat(date)
        : DateTime.now().setZone(TENANT_TZ).toISODate();
    } catch (e) {
      return res.status(400).json({ error: String(e.message) });
    }

    const courts = await getCourtsCached({ token, localDay: date });
    console.log(courts);
    const dayData = await loadManagerDay({ token, dayISO: date });
    const byResource = new Map(
      dayData.map((r) => [String(r.resource_id), r.locks || []])
    );
    const params = { date, startTime, endTime, duration, granularity };

    const bucket = {};
    for (const c of courts) {
      const busyLocal = toLocalBusyIntervals(
        byResource.get(String(c.resource_id)) || []
      );
      const av = buildAvailabilityForCourt({
        courtMeta: c,
        busyLocalIntervals: busyLocal,
        params,
      });
      for (const h of av.horarios) {
        const hour = h.time.slice(0, 2) + ":00";
        bucket[hour] = bucket[hour] || { hour, totalSlots: 0 };
        bucket[hour].totalSlots += 1;
      }
    }

    const summary = Object.values(bucket).sort((a, b) =>
      a.hour.localeCompare(b.hour)
    );

    if ((format || "chat") === "chat") {
      let r = `🎾 *Resumen de Disponibilidad (Manager)*\n📅 *Fecha:* ${date}\n\n`;
      if (!summary.length) r += `❌ No hay disponibilidad para esta fecha.`;
      else
        for (const h of summary)
          r += `⏰ *${h.hour}* - ${h.totalSlots} turnos disponibles\n`;
      return res.json({ message: r, data: summary });
    }
    return res.json(summary);
  } catch (err) {
    return res
      .status(500)
      .json({ error: "Error en summary (Manager)", details: err?.message });
  }
});

/* -----------------------------------------
 * POST /crear-reserva-manager
 * ----------------------------------------- */
function parseDayMonth(dm) {
  const s = String(dm).replace(/[/.]/g, "-").trim();
  const m = s.match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) throw new Error("date_dm inválido (usa DD-MM o DD/MM)");
  const DD = parseInt(m[1], 10);
  const MM = parseInt(m[2], 10);
  if (MM < 1 || MM > 12 || DD < 1 || DD > 31)
    throw new Error("date_dm fuera de rango");
  return { DD, MM };
}

const DEFAULT_YEAR = 2026;
const PIVOT_MONTH = 12,
  PIVOT_DAY = 15;

function resolveYearForMonthDay(month, _day, tz) {
  const now = DateTime.now().setZone(tz);
  const pivot = DateTime.fromObject(
    { year: DEFAULT_YEAR, month: PIVOT_MONTH, day: PIVOT_DAY },
    { zone: tz }
  );
  if (now >= pivot && month === 1) return DEFAULT_YEAR + 1;
  return DEFAULT_YEAR;
}

function buildLocalFromParts({
  date_dm,
  time_local,
  duration,
  tz,
  yearOverride,
}) {
  const { DD, MM } = parseDayMonth(date_dm);
  const year = yearOverride || resolveYearForMonthDay(MM, DD, tz);
  const startLocal = DateTime.fromObject(
    { year, month: MM, day: DD, ...parseHHMM(time_local) },
    { zone: tz }
  );
  if (!startLocal.isValid) throw new Error("Fecha/hora local inválidas");
  const endLocal = startLocal.plus({ minutes: Number(duration) });
  return { startLocal, endLocal };
}

function normalizeDatesFromBody(body) {
  const tz = body.tz || TENANT_TZ;

  if (body.start_date && body.end_date) {
    const s = DateTime.fromISO(body.start_date, { setZone: true });
    const e = DateTime.fromISO(body.end_date, { setZone: true });
    if (!s.isValid || !e.isValid)
      throw new Error("start_date/end_date inválidos (ISO 8601)");
    return { startISO: toISOZ(s), endISO: toISOZ(e) };
  }

  if (body.start_local && (body.end_local || body.duration)) {
    const s = DateTime.fromISO(body.start_local, { zone: tz });
    const e = body.end_local
      ? DateTime.fromISO(body.end_local, { zone: tz })
      : s.plus({ minutes: Number(body.duration) });
    if (!s.isValid || !e.isValid)
      throw new Error("start_local/end_local inválidos");
    return { startISO: toISOZ(s), endISO: toISOZ(e) };
  }

  const dm = body.date_dm ?? body.date_md;
  if (dm && body.time_local && body.duration) {
    const { startLocal, endLocal } = buildLocalFromParts({
      date_dm: dm,
      time_local: body.time_local,
      duration: body.duration,
      tz,
      yearOverride: body.year,
    });
    return { startISO: toISOZ(startLocal), endISO: toISOZ(endLocal) };
  }

  if (body.date && body.time && body.duration) {
    const s = DateTime.fromISO(`${body.date}T${body.time}`, { zone: tz });
    const e = s.plus({ minutes: Number(body.duration) });
    if (!s.isValid || !e.isValid) throw new Error("date/time inválidos");
    return { startISO: toISOZ(s), endISO: toISOZ(e) };
  }

  throw new Error("Faltan fechas");
}

app.post("/crear-reserva-manager", async (req, res) => {
  try {
    const {
      resource_id: resourceIdRaw,
      court_number,
      court_name,
      // Formas de fecha/hora
      date_dm,
      date_md,
      time_local,
      duration,
      tz,
      year,
      date,
      time,
      start_date,
      end_date,
      start_local,
      end_local,
      // Otros datos
      player_name = "Jugador 1",
      email,
      phone,
      payment_type = "SINGLE_PAYER",
      visibility = "HIDDEN",
      max_players_per_team = 2,
      sport_id = "PADEL",
      tenant_id = TENANT_ID,
      merchant_player_id: mpFromBody,
    } = req.body;

    const token = await loginAndGetToken();

    const { startISO, endISO } = normalizeDatesFromBody({
      date_dm: date_dm ?? date_md,
      time_local,
      duration,
      tz,
      year,
      date,
      time,
      start_date,
      end_date,
      start_local,
      end_local,
    });

    let resource_id = resourceIdRaw;
    if (!resource_id) {
      if (court_number == null)
        return res.status(400).json({ error: "Falta court_number" });
      try {
        resource_id = resolveResourceIdStatic(court_number);
      } catch (e) {
        resource_id = await resolveResourceId({
          token,
          court_number,
          court_name,
          resource_id,
          startISO,
        });
      }
    }

    const merchant_player_id =
      mpFromBody ||
      process.env.MANAGER_GUEST_ID ||
      `guest:${Date.now()}:${Math.random().toString(16).slice(2, 10)}`;

       const payload = {
      visibility: "HIDDEN",
      is_playtomic_managed: false,
      max_players_per_team: 2,
      description: null, // Lo ponemos en null como la versión que funcionó
      private_notes: null,
      registration_info: {
        payment_type: "SINGLE_PAYER",
        registrations: [
          {
            merchant_player_id: merchant_player_id,
            // name: player_name
            name: `${player_name} - (${email}) - (${phone})`
          },
          {}, // Playtomic suele esperar objetos vacíos para los huecos restantes
          {},
          {}
        ],
      },
      resource_id: resource_id,
      sport_id: sport_id,
      start_date: startISO,
      end_date: endISO,
      tenant_id: tenant_id,
    };

    console.log("Payload FINAL dinámico:", JSON.stringify(payload, null, 2));

    const resp = await postMatchWithRetry({ token, payload });
    

//     const payload = {
//       visibility: "HIDDEN",
//       is_playtomic_managed: false,
//       max_players_per_team: 2,
//       description: email ? `Email jugador: ${email}` : null,
//       private_notes: null,
//       registration_info: {
//         payment_type : "SINGLE_PAYER",
//     registrations: [
//     { 
//         merchant_player_id: merchant_player_id,
//        // name: `${player_name} - ${email} - ${phone}`
//          name: player_name
//     },
//     {},
//     {},
//     {}
// ],
//         },
//       resource_id,
//       sport_id,
//       start_date: startISO,
//       end_date: endISO,
//       tenant_id,
//     };

//     console.log("Payload para crear reserva:", payload);

//     const resp = await postMatchWithRetry({ token, payload });

    console.log(resp.data);

    if (resp.status >= 200 && resp.status < 300) {
      const tzLocal = tz || TENANT_TZ;

      const startLocal = DateTime.fromISO(startISO, { setZone: true })
        .setZone(tzLocal)
        .setLocale("es");

      const endLocal = DateTime.fromISO(endISO, { setZone: true })
        .setZone(tzLocal)
        .setLocale("es");

      const dateStr = startLocal.toFormat("ccc d LLL yyyy");
      const timeStr = `${startLocal.toFormat("HH:mm")}–${endLocal.toFormat(
        "HH:mm"
      )}`;

      const mins = Math.round(endLocal.diff(startLocal, "minutes").minutes);

      const resourceName = resp.data?.resource_name || `Cancha ${court_number}`;
      const location = resp.data?.location || "Tropical Padel";
      const matchId =
        resp.data?.id || resp.data?.match_id || resp.data?.uuid || "(sin id)";

      const summary =
        `✅ Reserva creada\n` +
        `${resourceName} — ${location}\n` +
        `${dateStr}, ${timeStr} (${mins} min)\n` +
        `Jugador: ${player_name}${email ? `-${email}` : ""}\n` +
        `Match ID: ${matchId}`;

      const used = { court_number, resource_id };

      return res.status(200).json({ ok: true, data: resp.data, used, summary });
    }

    return res
      .status(resp.status || 500)
      .json({ ok: false, error: "Playtomic", details: resp.data });
  } catch (err) {
    return res
      .status(500)
      .json({ error: "Error al crear reserva", details: err?.message });
  }
});
/* ==================================================
 * (Opcional) GET /canchas
 * ================================================== */
app.get("/canchas", async (req, res) => {
  try {
    const token = await loginAndGetToken();
    const day = req.query.day || DateTime.now().setZone(TENANT_TZ).toISODate();
    const courts = await getCourtsCached({ token, localDay: day });
    res.json({
      day,
      total: courts.length,
      courts: courts.map((c) => ({
        number: c.display_number,
        column: c.column,
        name: c.name,
        resource_id: c.resource_id,
      })),
    });
  } catch (e) {
    res
      .status(500)
      .json({ error: "No se pudieron obtener canchas", details: e?.message });
  }
});

/* =====
 * GET /help
 * ===== */
app.get("/help", (_req, res) => {
  const help = {
    timezone: {
      club: CLUB_TZ,
      rule: "Todas las horas se muestran/filtran en horario local del club. Las llamadas a Playtomic se envían en UTC.",
    },
    endpoints: {
      "/manager-availability": {
        description: "Disponibilidad de canchas (horas en LOCAL PV)",
        parameters: {
          date: "YYYY-MM-DD o DD-MM-YYYY (default: hoy)",
          date_dm: "DD-MM o DD/MM (día-mes, sin año)",
          startTime: "HH:MM (local, opcional)",
          endTime: "HH:MM (local, opcional)",
          duration: "60/90/120 (opcional)",
          granularity: "Paso entre posibles inicios (default 30)",
          format: '"json" o "chat" (default chat)',
        },
      },
      "/manager-availability/summary": {
        description: "Resumen de disponibilidad por hora LOCAL",
        parameters: {
          date: "YYYY-MM-DD o DD-MM-YYYY",
          date_dm: "DD-MM o DD/MM (día-mes, sin año)",
          format: "json|chat",
        },
      },
      "/crear-reserva-manager": {
        description: "Crea reserva en Manager",
        body: {
          date_dm: "DD-MM o DD/MM",
          time_local: "HH:MM (local)",
          duration: "minutos",
          court_number: "número de cancha (si no envías resource_id)",
        },
      },
      "/canchas": {
        description:
          "Lista canchas con sus resource_id para el día dado (default hoy)",
      },
      "/manager-bookings (POST)": {
        description:
          "Busca bookings por email en participantes (array u objeto paginado)",
        body_or_query: {
          email: "obligatorio",
          date: "YYYY-MM-DD o DD-MM-YYYY (día completo local)",
          start_local: "ISO local inicio (opcional)",
          end_local: "ISO local fin (opcional)",
          size: "1..200 (default 200)",
          max_pages: "1..50 (default 10, solo si la API pagina)",
          court_number: "opcional, si querés filtrar por cancha",
          resource_id: "opcional, si ya lo sabés",
          debug: "1 para logs detallados",
        },
      },
    },
  };
  res.json(help);
});

/* -----------------------------------------
 * POST /manager-bookings
 * Devuelve array plano de bookings donde el "name" de participante incluye el email
 * Soporta respuesta de Playtomic como ARRAY o como PAGE { content, totalPages, last }
 * ----------------------------------------- */

function resolveWindowFromDateParam(dateParam, zone = "America/Mexico_City") {
  const raw = String(dateParam ?? "").trim();
  const nowLocal = DateTime.now().setZone(zone);

  const isISO = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const isDDMM = /^\d{2}-\d{2}$/.test(raw);
  const isNum = /^[-+]?\d+$/.test(raw);

  const toUtcISO = (dt) => dt.toUTC().toISO({ suppressMilliseconds: true });
  const toLocalISO = (dt) => dt.toISO({ suppressMilliseconds: true }); // incluye offset de MX

  const pack = (mode, months, startLocal, endLocal) => ({
    mode,
    months,
    startUTC: toUtcISO(startLocal),
    endUTC: toUtcISO(endLocal),
    startLocalISO: toLocalISO(startLocal),
    endLocalISO: toLocalISO(endLocal),
  });

  if (isISO) {
    const dt = DateTime.fromISO(raw, { zone });
    if (!dt.isValid) throw new Error("date inválido (YYYY-MM-DD)");
    return pack("day-iso", 0, dt.startOf("day"), dt.endOf("day"));
  }

  if (isDDMM) {
    const [dd, mm] = raw.split("-").map((x) => parseInt(x, 10));
    const dt = DateTime.fromObject(
      { year: nowLocal.year, month: mm, day: dd },
      { zone }
    );
    if (!dt.isValid) throw new Error("date inválido (DD-MM)");
    return pack("day-ddmm", 0, dt.startOf("day"), dt.endOf("day"));
  }

  if (isNum) {
    const n = parseInt(raw, 10);
    let startLocal, endLocal;

    if (n === 0) {
      startLocal = nowLocal.startOf("day");
      endLocal = nowLocal.endOf("day");
    } else if (n > 0) {
      startLocal = nowLocal.startOf("day");
      endLocal = nowLocal.plus({ months: n }).endOf("day");
    } else {
      startLocal = nowLocal.plus({ months: n }).startOf("day");
      endLocal = nowLocal.endOf("day");
    }

    if (endLocal < startLocal) [startLocal, endLocal] = [endLocal, startLocal];
    return pack("months", Math.abs(n), startLocal, endLocal);
  }

  // Fallback: hoy
  return pack(
    "default-today",
    0,
    nowLocal.startOf("day"),
    nowLocal.endOf("day")
  );
}

app.post("/manager-bookings/", async (req, res) => {
  const rid = Math.random().toString(36).slice(2, 8);
  const TAG = `[BOOKINGS:${rid}]`;
  const debugMode =
    String(req.query?.debug || req.body?.debug || "").toLowerCase() === "1" ||
    String(req.query?.debug || req.body?.debug || "").toLowerCase() === "true";
  const L = (...args) => debugMode && console.log(TAG, ...args);
  const mask = (s) => (s ? String(s).slice(0, 6) + "…" : "");

  try {
    // Helper: si el ISO no trae offset, asumimos UTC y luego convertimos a MX
    const toMxLocal = (iso, zone = "America/Mexico_City") => {
      if (!iso) return null;
      const s = String(iso);
      const hasOffset = /[Zz]|[+\-]\d{2}:\d{2}$/.test(s);
      const src = hasOffset ? s : s + "Z"; // assume UTC when missing
      return DateTime.fromISO(src, { setZone: true }).setZone(zone);
    };

    // Enriquecedor con conversión correcta a hora MX
    const enrichWithSummary = (arr, zone = "America/Mexico_City") =>
      (arr || []).map((bk) => {
        const shortName = (s) => {
          const raw = String(s || "").trim();
          if (!raw) return "—";
          const ix = raw.indexOf(" - ");
          return ix > -1 ? raw.slice(0, ix) : raw;
        };

        const startISO =
          bk.booking_start_date || bk.start_date || bk.start_time || null;
        const endISO = bk.booking_end_date || bk.end_date || null;

        const sLocal = toMxLocal(startISO, zone);
        const eLocal = toMxLocal(endISO, zone);

        const datePart =
          sLocal && sLocal.isValid ? sLocal.toFormat("yyyy-LL-dd") : "";
        const timePart =
          sLocal && sLocal.isValid && eLocal && eLocal.isValid
            ? `${sLocal.toFormat("HH:mm")} - ${eLocal.toFormat("HH:mm")}`
            : "";

        const name = shortName(bk.resource_name || bk.court_name);
        const summary = [name, datePart, timePart].filter(Boolean).join(" / ");

        return {
          ...bk,
          summary,
          start_local: sLocal?.toISO({ suppressMilliseconds: true }) || null,
          end_local: eLocal?.toISO({ suppressMilliseconds: true }) || null,
          display_zone: zone,
        };
      });

    const token = await loginAndGetToken();
    L("token aca", mask(token));

    const params = {
      ...(req.query || {}),
      ...((typeof req.body === "object" && req.body) || {}),
    };

    let {
      email,
      date, // "YYYY-MM-DD" | "DD-MM" | "N"/"+N"/"-N" (meses)
      resource_id,
      court_number,
      page,
      size = "200",
      sort = "booking_start_date,desc",
      max_pages = "10",
      limit,
    } = params;

    if (!email)
      return res.status(400).json({ error: "Falta parámetro 'email'." });

    const rawAllowed =
      params.status || params.only_status || params.allowed_status || "";
    const allowedStatus = new Set(
      String(rawAllowed)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );
    const rawExclude = params.exclude_status || "";
    const excludeStatus = new Set(
      String(rawExclude)
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );

    const targetEmail = String(email).trim().toLowerCase();

    // ✅ Forzamos zona México
    const zone = "America/Mexico_City";

    size = String(Math.max(1, Math.min(200, parseInt(size, 10) || 50)));
    sort = String(sort || "booking_start_date,desc");
    const MAX_PAGES = Math.max(1, Math.min(50, parseInt(max_pages, 10) || 10));
    const hardLimit = Number.isFinite(+limit)
      ? Math.max(1, parseInt(limit, 10))
      : null;
    let currentPage = Number.isFinite(+page) ? parseInt(page, 10) : 0;

    L("params", {
      email: targetEmail,
      date,
      resource_id,
      court_number,
      page: currentPage,
      size,
      sort,
      max_pages: MAX_PAGES,
      limit: hardLimit,
      zone,
      allowedStatus: [...allowedStatus],
      excludeStatus: [...excludeStatus],
    });

    // ---- Ventana temporal EN HORARIO MÉXICO ----
    let startUTC, endUTC, startLocalISO, endLocalISO;
    try {
      const w = resolveWindowFromDateParam(params.date, zone);
      startUTC = w.startUTC;
      endUTC = w.endUTC;
      startLocalISO = w.startLocalISO;
      endLocalISO = w.endLocalISO;

      L("windowUTC", {
        mode: w.mode,
        months: w.months,
        startUTC,
        endUTC,
        startLocal: startLocalISO,
        endLocal: endLocalISO,
        zone,
      });
    } catch (e) {
      return res.status(400).json({ error: e.message || "date inválido" });
    }

    // ---- Resolver resource_id por court_number si llega ----
    let resolvedResourceId = resource_id;
    if (!resolvedResourceId && court_number != null) {
      try {
        resolvedResourceId = resolveResourceIdStatic(court_number);
        L("resource_id via STATIC", resolvedResourceId);
      } catch {
        const localDay = DateTime.fromISO(startLocalISO)
          .setZone(zone)
          .toISODate();
        const courts = await getCourtsCached({ token, localDay });
        const n = parseInt(court_number, 10);
        const hit =
          courts.find((c) => c.display_number === n) ||
          courts.find((c) => c.column === n);
        if (hit) {
          resolvedResourceId = hit.resource_id;
          L("resource_id via TENANT", resolvedResourceId);
        } else {
          L("resource_id not found for court_number", court_number);
        }
      }
    }

    const participantHasEmail = (booking, targetEmail) => {
      const parts = booking?.participant_info?.participants || [];
      for (const p of parts) {
        const name = String(p?.name || "").toLowerCase();
        if (!name) continue;
        if (name.includes(targetEmail)) return true;
        const emails =
          name.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [];
        if (emails.map((x) => x.toLowerCase()).includes(targetEmail))
          return true;
      }
      return false;
    };

    const matches = [];
    const seen = new Set();
    let pagesTraversed = 0;

    for (let i = 0; i < MAX_PAGES; i++) {
      const q = new URLSearchParams({
        tenant_id: TENANT_ID,
        page: String(currentPage),
        size: String(size),
        sort: String(sort),

        // ✅ Usamos hora local México en los filtros
        start_booking_date: startLocalISO,
        end_booking_date: endLocalISO,

        // Si querés volver a UTC:
        // start_booking_date: startUTC,
        // end_booking_date: endUTC,
      });
      if (resolvedResourceId)
        q.append("resource_id", String(resolvedResourceId));

      const url = `https://api.playtomic.io/v1/bookings?${q.toString()}`;
      L("FETCH", { page: currentPage, url });

      const resp = await axios.get(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "x-requested-with": "com.playtomic.manager",
        },
        validateStatus: () => true,
      });

      if (resp.status < 200 || resp.status >= 300) {
        L("HTTP_ERROR", { status: resp.status, data: resp.data });
        return res
          .status(resp.status)
          .json({ error: "Playtomic", details: resp.data });
      }

      let content = [];
      let shape = "unknown";
      if (Array.isArray(resp.data)) {
        shape = "array";
        content = resp.data;
      } else if (resp.data && Array.isArray(resp.data.content)) {
        shape = "page";
        content = resp.data.content;
      } else {
        shape = "empty";
        content = [];
      }

      L("PAGE", {
        page: currentPage,
        items: content.length,
        shape,
        totalElements: resp.data?.totalElements,
        totalPages: resp.data?.totalPages,
        last: resp.data?.last,
      });

      for (const bk of content) {
        const bid = bk.booking_id || bk.id || bk.uuid || "";
        if (bid && seen.has(bid)) continue;

        if (!participantHasEmail(bk, targetEmail)) continue;

        const curStatus = String(bk.status || bk.game_status || "")
          .toUpperCase()
          .trim();
        if (allowedStatus.size && !allowedStatus.has(curStatus)) {
          L("SKIP_STATUS_NOT_ALLOWED", { bid, curStatus });
          continue;
        }
        if (excludeStatus.size && excludeStatus.has(curStatus)) {
          L("SKIP_STATUS_EXCLUDED", { bid, curStatus });
          continue;
        }

        seen.add(bid);
        matches.push(bk);

        if (debugMode) {
          const names = (bk?.participant_info?.participants || [])
            .map((p) => p?.name)
            .filter(Boolean)
            .join(" | ");
          console.log(
            TAG,
            "MATCH",
            bid || "(sin-id)",
            "-",
            bk.resource_name || "Recurso",
            "-",
            names,
            "- status:",
            curStatus
          );
        }

        if (hardLimit && matches.length >= hardLimit) {
          L("DONE", { pagesTraversed, matches: matches.length });
          const total = matches.length;
          const enriched = enrichWithSummary(matches, zone).map((m) => ({
            ...m,
            total,
          }));
          return res.json({ total, matches: enriched });
        }
      }

      pagesTraversed++;

      // ---- Paginación unificada
      const pageSizeNum = parseInt(size, 10);
      let hasMore;
      if (shape === "page") {
        hasMore =
          resp.data?.last === false ||
          (Number.isFinite(resp.data?.totalPages)
            ? currentPage + 1 < resp.data.totalPages
            : content.length === pageSizeNum);
      } else {
        hasMore = content.length === pageSizeNum;
      }

      L("PAGINATION", {
        shape,
        hasMore,
        nextPage: currentPage + 1,
        got: content.length,
        pageSizeNum,
      });
      if (!hasMore) break;
      currentPage += 1;
    }

    L("DONE", { pagesTraversed, matches: matches.length });

    const total = matches.length;
    const enriched = enrichWithSummary(matches, zone).map((m) => ({
      ...m,
      total,
    }));
    return res.json({ matches: enriched.length ? enriched : [{ total }] });
  } catch (err) {
    console.error(TAG, "ERROR", err?.message);
    return res.status(500).json({
      error: "Error buscando bookings por email",
      details: err?.message,
    });
  }
});

/* -----------------------------------------
 * POST /manager-bookings/cancel
 * Devuelve array plano de bookings donde el "name" de participante incluye el email
 * Soporta respuesta de Playtomic como ARRAY o como PAGE { content, totalPages, last }
 * ----------------------------------------- */

app.post("/manager-bookings/cancel", async (req, res) => {
  // ===== DEBUG =====
  const rid = Math.random().toString(36).slice(2, 8);
  const TAG = `[CANCEL:${rid}]`;
  const debugFlag = String(req.query?.debug || req.body?.debug || "");
  const debugMode = ["1", "true", "on", "yes"].includes(
    debugFlag.toLowerCase()
  );
  const L = (...args) => debugMode && console.log(TAG, ...args);
  const mask = (s) => (s ? String(s).slice(0, 6) + "…" : "");

  // Log de entrada SIEMPRE
  console.log(TAG, "IN", {
    query: req.query,
    body: req.body,
  });

  const params = {
    ...(req.query || {}),
    ...((typeof req.body === "object" && req.body) || {}),
  };

  try {
    const token = await loginAndGetToken();
    console.log(TAG, "TOKEN", token); // mask para no exponerlo

    const match_id = params.match_id || params.object_id || params.id || null;
    const booking_id = params.booking_id || null;

    const reason = String(params.reason_code || "CANCELED_BY_ADMIN");
    const dryRun = ["1", "true", "on", "yes"].includes(
      String(params.dry_run || "").toLowerCase()
    );

    console.log(TAG, "PARAMS", {
      match_id,
      booking_id,
      reason,
      dryRun,
    });

    if (!match_id && !booking_id) {
      console.log(TAG, "ERR", "Falta match_id/object_id o booking_id");
      return res
        .status(400)
        .json({ error: "Falta match_id/object_id o booking_id" });
    }

    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "x-requested-with": "com.playtomic.manager",
      "Content-Type": "application/json",
    };
    const payload = { cancellation_reason_code: reason };

    if (dryRun) {
      const will = match_id
        ? {
            type: "match",
            url: `https://api.playtomic.io/v1/matches/${match_id}/cancellation`,
            payload,
          }
        : {
            type: "booking",
            url: `https://api.playtomic.io/v1/bookings/${booking_id}/cancellation`,
            payload,
          };
      console.log(TAG, "DRY_RUN", will);
      return res.json({ ok: true, dry_run: true, will_call: will });
    }

    // Helper para tratar "ya cancelado" como OK
    const alreadyCanceled = (data) => {
      const s = JSON.stringify(data || {});
      return /canceled/i.test(s) || /already.*cancel/i.test(s);
    };

    // 1) MATCH
    if (match_id) {
      const url = `https://api.playtomic.io/v1/matches/${match_id}/cancellation`;
      console.log(TAG, "CALL_MATCH", { method: "POST", url, payload });

      const resp = await axios.post(url, payload, {
        headers,
        validateStatus: () => true,
      });

      console.log(TAG, "RESP_MATCH", {
        status: resp.status,
        data: resp.data,
        xreqid: resp.headers?.["x-request-id"],
      });

      if (resp.status >= 200 && resp.status < 300) {
        return res.json({
          ok: true,
          type: "match",
          message: "Reserva cancelada",
          data: resp.data,
        });
      }
      if (resp.status === 409 || alreadyCanceled(resp.data)) {
        return res.json({
          ok: true,
          type: "match",
          message: "Reserva ya estaba cancelada",
          data: resp.data,
        });
      }

      // fallo MATCH
      if (!booking_id) {
        console.log(
          TAG,
          "MATCH_FAIL_NO_BOOKING_FALLBACK",
          resp.status,
          resp.data
        );
        return res.status(resp.status || 500).json({
          ok: false,
          error: "No se pudo cancelar (match)",
          details: resp.data,
        });
      }
      console.log(TAG, "MATCH_FAIL_TRY_BOOKING", { booking_id });
      // sigue a BOOKING abajo
    }

    // 2) BOOKING (fallback o directo)
    if (booking_id) {
      const urlB = `https://api.playtomic.io/v1/bookings/${booking_id}/cancellation`;
      console.log(TAG, "CALL_BOOKING", { method: "POST", url: urlB, payload });

      const respB = await axios.post(urlB, payload, {
        headers,
        validateStatus: () => true,
      });

      console.log(TAG, "RESP_BOOKING", {
        status: respB.status,
        data: respB.data,
        xreqid: respB.headers?.["x-request-id"],
      });

      if (respB.status >= 200 && respB.status < 300) {
        return res.json({
          ok: true,
          type: "booking",
          message: "Reserva cancelada",
          data: respB.data,
        });
      }
      if (respB.status === 409 || alreadyCanceled(respB.data)) {
        return res.json({
          ok: true,
          type: "booking",
          message: "Reserva ya estaba cancelada",
          data: respB.data,
        });
      }
      console.log(TAG, "BOOKING_FAIL", respB.status, respB.data);
      return res.status(respB.status || 500).json({
        ok: false,
        error: "No se pudo cancelar (booking)",
        details: respB.data,
      });
    }

    // No debería llegar acá
    console.log(TAG, "ERR_UNREACHABLE");
    return res.status(400).json({ error: "Parámetros inválidos" });
  } catch (err) {
    // Log de error axios super detallado
    const status = err?.response?.status;
    const data = err?.response?.data;
    const headers = err?.response?.headers;
    console.error(TAG, "ERROR", {
      message: err?.message,
      code: err?.code,
      status,
      data,
      headers,
      stack: err?.stack,
    });
    return res.status(status || 500).json({
      error: "Error al cancelar reserva",
      details: data || err?.message,
    });
  }
});

/* -----------------------------------------
 * PUT /manager-bookings/reschedule
 * Reagenda (cambia fecha/hora y opcionalmente cancha) un MATCH
 *
 * Acepta params por query o body:
 *   - match_id | object_id | id   (requerido)
 *   - (cualquier combinación soportada por normalizeDatesFromBody)
 *       * start_date & end_date (ISO UTC)  ó
 *       * start_local & end_local (ISO local)  ó
 *       * date_dm/date_md + time_local + duration  ó
 *       * date + time + duration
 *   - resource_id?  | court_number? | court_name?   (opcional para cambiar de cancha)
 *   - strategy? = UPDATE_PRICES | KEEP_PREVIOUS_PRICES  (opcional)
 *   - tz? (si enviás *_local)
 *   - dry_run=1|true (opcional)
 * ----------------------------------------- */
// Reagendar (placement) con alias y logs
app.put("/manager-bookings/reschedule", async (req, res) => {
  // ===== DEBUG =====
  const rid = Math.random().toString(36).slice(2, 8);
  const TAG = `[RESCH:${rid}]`;
  const dbg = String(req.query?.debug || req.body?.debug || "").toLowerCase();
  const DEBUG = ["1", "true", "on", "yes"].includes(dbg);
  const L = (...a) => DEBUG && console.log(TAG, ...a);
  const mask = (s) => (s ? String(s).slice(0, 6) + "…" : "");

  // Log entrada cruda
  console.log(TAG, "IN", { query: req.query, body: req.body });

  try {
    const token = await loginAndGetToken();
    console.log(TAG, "TOKEN", token);

    // Mezclo body+query
    const p = {
      ...(req.query || {}),
      ...((typeof req.body === "object" && req.body) || {}),
    };

    // Identificadores (alias): match_id / object_id / id
    const match_id = p.match_id || p.object_id || p.id;
    if (!match_id) {
      L("ERR no match_id/object_id");
      return res
        .status(400)
        .json({ error: "Falta match_id/object_id para reagendar" });
    }

    // Zona (por defecto la del tenant)
    const zone = p.tz || TENANT_TZ;

    // --- Normalización de fecha/hora/duración (acepta alias) ---
    const rawDate = p.date || p.fecha || p.day; // "2025-09-22" o "22-09"
    const rawTime = p.time || p.hora || p.time_local; // "17:00"
    const rawDur = p.duration ?? p.tiempo ?? p.mins; // minutos (ej. 60)

    // También soporta directamente:
    //   start_date/end_date (UTC)  O  start_local/end_local (ISO en zona del club)
    const start_date = p.start_date;
    const end_date = p.end_date;
    const start_local = p.start_local;
    const end_local = p.end_local;

    // Helpers locales
    const isDM = (s) => /^\d{1,2}[-/]\d{1,2}$/.test(String(s || "").trim()); // DD-MM
    const isYMD = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "").trim()); // YYYY-MM-DD
    const toUTCZ = (dt) => dt.toUTC().toISO({ suppressMilliseconds: true }); // "...Z"
    const parseHHMM = (hhmm) => {
      const [h, m] = String(hhmm || "00:00")
        .split(":")
        .map(Number);
      return { hour: h || 0, minute: m || 0 };
    };

    // ==== Resolver start/end (prioridad: start_date/end_date > start_local/end_local > date+hora+duración) ====
    let startISO, endISO;

    if (start_date && end_date) {
      // Ya viene en UTC (o ISO con zona) -> normalizo
      const s = DateTime.fromISO(start_date, { setZone: true });
      const e = DateTime.fromISO(end_date, { setZone: true });
      if (!s.isValid || !e.isValid)
        return res.status(400).json({ error: "start_date/end_date inválidos" });
      startISO = toUTCZ(s);
      endISO = toUTCZ(e);
      L("DATES via start_date/end_date", { startISO, endISO });
    } else if (start_local && end_local) {
      const s = DateTime.fromISO(start_local, { zone });
      const e = DateTime.fromISO(end_local, { zone });
      if (!s.isValid || !e.isValid)
        return res
          .status(400)
          .json({ error: "start_local/end_local inválidos" });
      startISO = toUTCZ(s);
      endISO = toUTCZ(e);
      L("DATES via start_local/end_local", { startISO, endISO });
    } else {
      // Alias tipo create: date + hora + (duración)
      // date puede ser "YYYY-MM-DD" o "DD-MM"
      if (!rawDate || !rawTime) {
        return res.status(400).json({
          error:
            "Faltan fechas. Enviá start_date/end_date o bien date+hora(+tiempo) / start_local/end_local.",
        });
      }
      const durMin = Math.max(1, parseInt(rawDur || "60", 10));
      let dayISO;

      if (isYMD(rawDate)) {
        dayISO = rawDate; // YYYY-MM-DD
      } else if (isDM(rawDate)) {
        // DD-MM -> YYYY-MM-DD (año según hoy en TZ del club)
        const [DD, MM] = String(rawDate)
          .replace("/", "-")
          .split("-")
          .map((x) => parseInt(x, 10));
        const today = DateTime.now().setZone(zone);
        // Heurística simple: si estamos en dic y piden enero, asumí próximo año
        const year =
          today.month === 12 && MM === 1 ? today.year + 1 : today.year;
        const d = DateTime.fromObject({ year, month: MM, day: DD }, { zone });
        if (!d.isValid)
          return res
            .status(400)
            .json({ error: "date inválida (DD-MM/AAAA-MM-DD)" });
        dayISO = d.toISODate();
      } else {
        return res
          .status(400)
          .json({ error: "date inválida (usa YYYY-MM-DD o DD-MM)" });
      }

      const t = parseHHMM(rawTime);
      const startLocal = DateTime.fromObject(
        {
          ...DateTime.fromISO(dayISO, { zone }).toObject(),
          hour: t.hour,
          minute: t.minute,
        },
        { zone }
      );
      if (!startLocal.isValid)
        return res.status(400).json({ error: "hora inválida" });
      const endLocal = startLocal.plus({ minutes: durMin });

      startISO = toUTCZ(startLocal);
      endISO = toUTCZ(endLocal);
      L("DATES via date+hora+dur", {
        rawDate,
        rawTime,
        durMin,
        startISO,
        endISO,
      });
    }

    // ==== Resolver cancha (opcional) ====
    let resolvedResourceId = p.resource_id;
    const courtNumber = p.court_number ?? p.cancha; // alias "cancha"
    if (!resolvedResourceId && courtNumber != null) {
      try {
        resolvedResourceId = resolveResourceIdStatic(courtNumber);
        L("resource_id via STATIC", resolvedResourceId);
      } catch {
        // lookup dinámico
        const localDay = DateTime.fromISO(startISO, { setZone: true })
          .setZone(zone)
          .toISODate();
        const courts = await getCourtsCached({ token, localDay });
        const n = parseInt(courtNumber, 10);
        const hit =
          courts.find((c) => c.display_number === n) ||
          courts.find((c) => c.column === n);
        if (hit) {
          resolvedResourceId = hit.resource_id;
          L("resource_id via TENANT", resolvedResourceId);
        } else {
          L("WARN no se encontró resource para court_number", courtNumber);
        }
      }
    }

    const strategy = String(p.strategy || "UPDATE_PRICES"); // o KEEP_PREVIOUS_PRICES
    const dryRun = ["1", "true", "on", "yes"].includes(
      String(p.dry_run || "").toLowerCase()
    );

    const payload = {
      start_date: startISO,
      end_date: endISO,
      ...(resolvedResourceId ? { resource_id: resolvedResourceId } : {}),
      update_pricing_options: { strategy },
    };

    if (dryRun) {
      L("DRY_RUN", payload);
      return res.json({
        ok: true,
        dry_run: true,
        request: {
          url: `https://api.playtomic.io/v1/matches/${match_id}/placement`,
          payload,
        },
      });
    }

    L("PUT", `/v1/matches/${match_id}/placement`, payload);

    const url = `https://api.playtomic.io/v1/matches/${match_id}/placement`;
    const resp = await axios.put(url, payload, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "x-requested-with": "com.playtomic.manager",
        "Content-Type": "application/json",
      },
      validateStatus: () => true,
    });

    L("RESP", { status: resp.status, data: resp.data });

    if (resp.status >= 200 && resp.status < 300) {
      // Resumen local lindo
      const sL = DateTime.fromISO(startISO, { setZone: true })
        .setZone(zone)
        .setLocale("es");
      const eL = DateTime.fromISO(endISO, { setZone: true })
        .setZone(zone)
        .setLocale("es");
      const dateStr = sL.toFormat("ccc d LLL yyyy");
      const timeStr = `${sL.toFormat("HH:mm")}–${eL.toFormat("HH:mm")}`;

      return res.json({
        ok: true,
        message: "Match reprogramado",
        summary:
          `✅ Reserva reprogramada\n` +
          `${dateStr}, ${timeStr}\n` +
          (resolvedResourceId ? `Recurso: ${resolvedResourceId}\n` : "") +
          `Estrategia precio: ${strategy}`,
        data: resp.data,
        used: {
          match_id,
          resource_id: resolvedResourceId,
          strategy,
          startISO,
          endISO,
        },
      });
    }

    return res.status(resp.status || 500).json({
      ok: false,
      error: "No se pudo reprogramar el match",
      details: resp.data,
    });
  } catch (err) {
    console.error(TAG, "ERROR", err?.response?.data || err?.message);
    return res.status(err?.response?.status || 500).json({
      error: "Error reprogramando match",
      details: err?.response?.data || err?.message,
    });
  }
});

/* ==========================
 * Manejo elegante de JSON inválido
 * ========================== */
app.use((err, req, res, next) => {
  const isJsonParseError =
    err?.type === "entity.parse.failed" ||
    (err instanceof SyntaxError && "body" in err);

  if (isJsonParseError) {
    console.error("[JSON Parser] payload inválido:", err.message);
    return res.status(400).json({
      error: "JSON inválido",
      details: err.message,
    });
  }
  next(err);
});

/* ==========================
 * Iniciar el servidor
 * ========================== */
app.listen(PORT, () => {
  console.log(`🚀 Servidor de Playtomic Manager ejecutándose en http://localhost:${PORT}`);
  console.log(`📅 Zona horaria del club: ${CLUB_TZ}`);
  console.log(`🔧 Endpoints disponibles:`);
  console.log(`   GET  /manager-availability`);
  console.log(`   GET  /manager-availability/summary`);
  console.log(`   POST /crear-reserva-manager`);
  console.log(`   GET  /canchas`);
  console.log(`   GET  /help`);
  console.log(`   POST /manager-bookings/`);
  console.log(`   POST /manager-bookings/cancel`);
  console.log(`   PUT  /manager-bookings/reschedule`);
});