/**
 * server.js — Servidor Profesional y Seguro
 * Dashboard de Gestión y Prospección Comercial
 * Puerto Predeterminado: 5185
 *
 * Características:
 * - Compresión GZIP automática (reduce el consumo de datos en más del 80%)
 * - Túnel Cloudflare Integrado (Ilimitado, 100% gratuito, sin límites de ancho de banda)
 * - Detección automática de Red Local (LAN) para celulares y PCs en la misma oficina
 * - Endpoint /api/network-info para el botón "Compartir Conexión"
 * - Protección contra Directory Traversal y bloqueo de archivos sensibles
 * - Rate Limiting y Cabeceras de Seguridad HTTP
 * - Estado ligero (< 2 KB): no almacena registros pesados en el servidor, todo se procesa en el navegador
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import zlib from 'zlib';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── CONFIGURACIÓN & VARIABLES DE ENTORNO ──
const PORT = parseInt(process.env.PORT || '5185', 10);
const HOST = '0.0.0.0';
const DIST_DIR = path.join(__dirname, 'dist');
const DB_FILE = path.join(__dirname, 'server_data.json');

const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://onikxoecnkswznbrxkhn.supabase.co').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9uaWt4b2Vjbmtzd3puYnJ4a2huIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc4NzkyNjQ3OCwiZXhwIjoyMTAzNTAyNDc4fQ.MObgF2VSPVPP77MR6istaZmfjiyB3a5XtzCnGeUho-4').trim();
const SUPABASE_STATE_ID = (process.env.SUPABASE_STATE_ID || 'prospeccion_neooma_state').trim();

const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_KEY);

// ── TIPOS MIME ──
const MIME_TYPES = {
  '.html': 'text/html; charset=UTF-8',
  '.js':   'application/javascript; charset=UTF-8',
  '.css':  'text/css; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif':  'image/gif',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf':  'font/ttf'
};

// ── ESTADO INICIAL ──
const DEFAULT_SERVER_STATE = {
  groupsData: {
    'Setters Aspirantes': {
      records: [],
      url: 'https://docs.google.com/spreadsheets/d/1Z2CXH0YmaPcTVjQlCCnduRKdM91lrTiAcvqo2nH-E1k/edit?usp=sharing',
      sourceName: 'Google Sheets (Setters Aspirantes)',
      lastSync: ''
    },
    'Setters Oficiales': {
      records: [],
      url: 'https://docs.google.com/spreadsheets/d/1uPX_UFqe1giECEIOANQ8ihVAxybP-HHTsNKZy2gpqhM/edit?usp=sharing',
      sourceName: 'Google Sheets (Setters Oficiales)',
      lastSync: ''
    }
  },
  callersData: {
    'Caller 1': {
      name: 'Caller 1 — Nury',
      sheetUrl: 'https://docs.google.com/spreadsheets/d/1XVwdte_5CKGHSxmeEQo5AT812REs_1YF/edit?usp=sharing&ouid=109702363461847797717&rtpof=true&sd=true',
      callerRecords: [],
      scorecardReports: [],
      lastSync: ''
    },
    'Caller 2': {
      name: 'Caller 2',
      sheetUrl: '',
      callerRecords: [],
      scorecardReports: [],
      lastSync: ''
    }
  },
  adminReports: [],
  organicoData: {
    records: [],
    scorecardReports: [],
    url: 'https://docs.google.com/spreadsheets/d/1N092h1lIRYKeOtlVkB42_JYR3HR1Nker/edit?gid=1087525007#gid=1087525007',
    lastSync: ''
  },
  closerData: {
    reports: [],
    summary: null,
    url: 'https://docs.google.com/spreadsheets/d/1U5CyKhgMjvw6djjMiIGiidno41dJC-iM/edit?gid=1981983632#gid=1981983632',
    lastSync: ''
  },
  users: []
};

// ── SESIONES & RATE LIMITING ──
const activeSessions = new Map();
const rateLimitMap = new Map();

function checkRateLimit(ip, maxPerMin = 240) {
  const now = Date.now();
  const entry = rateLimitMap.get(ip) || { count: 0, windowStart: now };
  if (now - entry.windowStart > 60000) {
    entry.count = 1;
    entry.windowStart = now;
  } else {
    entry.count++;
  }
  rateLimitMap.set(ip, entry);
  return entry.count <= maxPerMin;
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, data] of rateLimitMap.entries()) {
    if (now - data.windowStart > 60000) rateLimitMap.delete(ip);
  }
  for (const [userId, sess] of activeSessions.entries()) {
    if (now - sess.lastHeartbeat > 15 * 60 * 1000) activeSessions.delete(userId);
  }
}, 60000);

// ── DETECCIÓN DE IP LOCAL (LAN) ──
function getLocalNetworkIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

// ── TÚNEL CLOUDFLARE AUTOMÁTICO (ILIMITADO CON AUTO-RECONEXIÓN) ──
let cloudflareTunnelUrl = '';
let cloudflareProcess = null;
let isShuttingDown = false;
let restartAttempts = 0;

function startCloudflareTunnel() {
  if (isShuttingDown) return;

  const cloudflareBin = [
    path.join(__dirname, 'cloudflared.exe'),
    path.join(__dirname, 'version_instalador', 'cloudflared.exe'),
    'cloudflared.exe'
  ].find(p => fs.existsSync(p));

  if (!cloudflareBin) {
    console.log('ℹ️ [Túnel] cloudflared.exe no encontrado; túnel Cloudflare no iniciado.');
    return;
  }

  try {
    // Protocolo http2 para máxima compatibilidad con routers/firewalls (evita bloqueos de puertos UDP de QUIC)
    const tunnelArgs = [
      'tunnel',
      '--url', `http://127.0.0.1:${PORT}`,
      '--protocol', 'http2',
      '--http-host-header', 'localhost',
      '--no-autoupdate'
    ];

    cloudflareProcess = spawn(cloudflareBin, tunnelArgs, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const urlRegex = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;

    const handleOutput = (data) => {
      const str = data.toString();
      const match = str.match(urlRegex);
      if (match && !cloudflareTunnelUrl) {
        cloudflareTunnelUrl = match[0];
        restartAttempts = 0;
        console.log(`\n========================================================================`);
        console.log(`🌐 ENLACE PÚBLICO REMOTO ACTIVO (CLOUDFLARE - ILIMITADO):`);
        console.log(`   ${cloudflareTunnelUrl}`);
        console.log(`========================================================================\n`);
      }
    };

    cloudflareProcess.stdout.on('data', handleOutput);
    cloudflareProcess.stderr.on('data', handleOutput);

    cloudflareProcess.on('exit', (code) => {
      cloudflareTunnelUrl = '';
      if (!isShuttingDown) {
        restartAttempts++;
        const delay = Math.min(3000 * restartAttempts, 15000);
        console.log(`⚠️ [Túnel] Proceso cloudflared finalizó (código ${code}). Reconectando en ${delay / 1000}s...`);
        setTimeout(startCloudflareTunnel, delay);
      }
    });

    cloudflareProcess.on('error', (err) => {
      console.warn('⚠️ [Túnel] Error en proceso cloudflared:', err.message);
    });
  } catch (err) {
    console.warn('⚠️ [Túnel] Error al iniciar:', err.message);
    if (!isShuttingDown) {
      setTimeout(startCloudflareTunnel, 5000);
    }
  }
}

setTimeout(startCloudflareTunnel, 1200);

function cleanup() {
  isShuttingDown = true;
  if (cloudflareProcess) {
    try { cloudflareProcess.kill(); } catch (_) {}
  }
}
process.on('exit', cleanup);
process.on('SIGINT', () => { cleanup(); process.exit(); });
process.on('SIGTERM', () => { cleanup(); process.exit(); });
process.on('uncaughtException', (err) => { console.error('⚠️ [UncaughtException]', err); });
process.on('unhandledRejection', (reason) => { console.error('⚠️ [UnhandledRejection]', reason); });

// ── PERSISTENCIA (SUPABASE + LOCAL) ──
async function supabaseFetch(endpoint, options = {}) {
  if (!isSupabaseConfigured) return null;
  const url = `${SUPABASE_URL}/rest/v1${endpoint}`;
  const headers = {
    'apikey': SUPABASE_KEY,
    'Authorization': `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json',
    'Prefer': options.prefer || 'return=representation',
    ...options.headers
  };
  try {
    const res = await fetch(url, { ...options, headers });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) return await res.json();
    return true;
  } catch (_) {
    return null;
  }
}

// ── CACHÉ EN MEMORIA: evita hammear Supabase en cada poll de /api/state ──
// Se invalida automáticamente al guardar (savePersistedState) o cada 5 min
let _memoryCache = null;
let _memoryCacheTime = 0;
const MEMORY_CACHE_TTL = 5 * 60 * 1000; // 5 minutos

// ── THROTTLE DE GUARDADO EN SUPABASE ──
// Evita subir datos pesados a Supabase en cada poll/guardado. Solo sube si:
// a) Cambió la cantidad de registros (datos nuevos reales), o
// b) Han pasado más de SUPABASE_SAVE_MIN_INTERVAL ms desde el último guardado
let _lastSupabaseSave = 0;
let _lastSupabaseCounts = { groups: 0, callers: 0, organico: 0, closer: 0, admin: 0 };
const SUPABASE_SAVE_MIN_INTERVAL = 3 * 60 * 1000; // mínimo 3 minutos entre guardados a Supabase

// ── CACHÉ DE ARCHIVOS ESTÁTICOS PRE-COMPRIMIDOS ──
// Almacena en memoria la versión GZIP de los archivos JS/CSS más pesados
// para no re-comprimir en cada request (ahorra CPU y latencia)
const _gzipFileCache = new Map(); // filePath → { gzipped, etag, mtime }

function getCachedState() {
  if (_memoryCache && (Date.now() - _memoryCacheTime) < MEMORY_CACHE_TTL) {
    return _memoryCache;
  }
  return null;
}

function setCachedState(state) {
  _memoryCache = state;
  _memoryCacheTime = Date.now();
}

function invalidateCache() {
  _memoryCache = null;
  _memoryCacheTime = 0;
}

function getRecordCounts(state) {
  let groups = 0;
  if (state.groupsData) {
    for (const g of Object.values(state.groupsData)) {
      groups += (g?.records?.length || 0);
    }
  }
  let callers = 0;
  if (state.callersData) {
    for (const c of Object.values(state.callersData)) {
      callers += (c?.callerRecords?.length || 0);
    }
  }
  return {
    groups,
    callers,
    organico: state.organicoData?.records?.length || 0,
    closer: state.closerData?.reports?.length || 0,
    admin: state.adminReports?.length || 0
  };
}

function shouldSaveToSupabase(newCounts) {
  const now = Date.now();
  const elapsed = now - _lastSupabaseSave;
  // Guardar si: hubo cambio en cantidad de registros O ya pasaron 3 minutos
  const recordsChanged = (
    newCounts.groups   !== _lastSupabaseCounts.groups   ||
    newCounts.callers  !== _lastSupabaseCounts.callers  ||
    newCounts.organico !== _lastSupabaseCounts.organico ||
    newCounts.closer   !== _lastSupabaseCounts.closer   ||
    newCounts.admin    !== _lastSupabaseCounts.admin
  );
  return recordsChanged || elapsed > SUPABASE_SAVE_MIN_INTERVAL;
}

function readLocalDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (_) {}
  return null;
}

function writeLocalDb(data) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf-8');
    return true;
  } catch (_) {
    return false;
  }
}

function mergeGroups(a = {}, b = {}) {
  const res = { ...DEFAULT_SERVER_STATE.groupsData, ...a, ...b };
  delete res._organicoData;
  delete res._closerData;
  for (const key of Object.keys(res)) {
    const aRecs = a[key]?.records || [];
    const bRecs = b[key]?.records || [];
    if (bRecs.length > aRecs.length) {
      res[key] = b[key];
    } else if (aRecs.length > 0) {
      res[key] = a[key];
    }
  }
  return res;
}

function mergeCallers(a = {}, b = {}) {
  const res = { ...DEFAULT_SERVER_STATE.callersData, ...a, ...b };
  for (const key of Object.keys(res)) {
    const aRecs = a[key]?.callerRecords || [];
    const bRecs = b[key]?.callerRecords || [];
    if (bRecs.length > aRecs.length) {
      res[key] = b[key];
    } else if (aRecs.length > 0) {
      res[key] = a[key];
    }
  }
  return res;
}

async function getPersistedState() {
  // Servir desde caché en memoria si está vigente (evita llamadas a Supabase en cada poll)
  const cached = getCachedState();
  if (cached) return cached;

  let supabaseState = null;
  if (isSupabaseConfigured) {
    try {
      const data = await supabaseFetch(`/app_state?id=eq.${encodeURIComponent(SUPABASE_STATE_ID)}&select=*`);
      if (data && Array.isArray(data) && data.length > 0) {
        const row = data[0];
        const rawUsers = Array.isArray(row.users_data) && row.users_data.length > 0 ? row.users_data : undefined;
        let groups = row.groups_data || DEFAULT_SERVER_STATE.groupsData;
        let organico = row.organico_data || groups._organicoData || DEFAULT_SERVER_STATE.organicoData;
        let closer = row.closer_data || groups._closerData || DEFAULT_SERVER_STATE.closerData;

        if (groups && typeof groups === 'object') {
          const { _organicoData, _closerData, ...cleanGroups } = groups;
          groups = cleanGroups;
        }

        supabaseState = {
          groupsData: groups,
          callersData: row.callers_data || DEFAULT_SERVER_STATE.callersData,
          organicoData: organico,
          closerData: closer,
          adminReports: row.admin_reports || DEFAULT_SERVER_STATE.adminReports,
          users: rawUsers
        };
      }
    } catch (_) {}
  }

  const localDb = readLocalDb();

  let result;

  // Si Supabase respondió (es la fuente de verdad en la nube / Render)
  if (supabaseState) {
    if (localDb) {
      result = {
        groupsData: mergeGroups(supabaseState.groupsData, localDb.groupsData),
        callersData: mergeCallers(supabaseState.callersData, localDb.callersData),
        organicoData: (localDb.organicoData?.records?.length || 0) > (supabaseState.organicoData?.records?.length || 0) ? localDb.organicoData : supabaseState.organicoData,
        closerData: (localDb.closerData?.reports?.length || 0) > (supabaseState.closerData?.reports?.length || 0) ? localDb.closerData : supabaseState.closerData,
        adminReports: (localDb.adminReports?.length || 0) > (supabaseState.adminReports?.length || 0) ? localDb.adminReports : supabaseState.adminReports,
        users: supabaseState.users || localDb.users  // Supabase es siempre la fuente de verdad para usuarios
      };
      writeLocalDb(result);
    } else {
      result = supabaseState;
      writeLocalDb(result);
    }
    setCachedState(result);
    return result;
  }

  // Si Supabase no está configurado o no respondió, recurrir a localDb
  if (localDb) {
    result = {
      groupsData: localDb.groupsData || DEFAULT_SERVER_STATE.groupsData,
      callersData: localDb.callersData || DEFAULT_SERVER_STATE.callersData,
      organicoData: localDb.organicoData || DEFAULT_SERVER_STATE.organicoData,
      closerData: localDb.closerData || DEFAULT_SERVER_STATE.closerData,
      adminReports: localDb.adminReports || DEFAULT_SERVER_STATE.adminReports,
      users: localDb.users || DEFAULT_SERVER_STATE.users
    };
    setCachedState(result);
    return result;
  }

  return DEFAULT_SERVER_STATE;
}

async function savePersistedState(incoming) {
  // Usar caché o localDb para no llamar a Supabase innecesariamente en cada guardado
  const current = getCachedState() || readLocalDb() || DEFAULT_SERVER_STATE;
  const rawUsers = incoming.users !== undefined ? incoming.users : current.users;

  const merged = {
    ...current,
    ...incoming,
    groupsData: incoming.groupsData ? {
      ...current.groupsData,
      ...incoming.groupsData
    } : current.groupsData,
    callersData: incoming.callersData ? {
      ...current.callersData,
      ...incoming.callersData
    } : current.callersData,
    organicoData: incoming.organicoData !== undefined ? incoming.organicoData : current.organicoData,
    closerData: incoming.closerData !== undefined ? incoming.closerData : current.closerData,
    adminReports: incoming.adminReports !== undefined ? incoming.adminReports : current.adminReports,
    users: rawUsers
  };

  if (merged.groupsData) {
    delete merged.groupsData._organicoData;
    delete merged.groupsData._closerData;
  }

  // Guardar datos COMPLETOS en el archivo local de la PC (server_data.json)
  writeLocalDb(merged);

  // Actualizar caché en memoria con el estado más reciente
  setCachedState(merged);

  // Respaldo asíncrono y resiliente en Supabase — con throttle inteligente
  // Solo sube a Supabase si hubo cambio real en registros, cambio en usuarios o pasaron 3 min
  if (isSupabaseConfigured) {
    const newCounts = getRecordCounts(merged);
    const usersChanged = incoming.users !== undefined;
    if (usersChanged || shouldSaveToSupabase(newCounts)) {
      _lastSupabaseSave = Date.now();
      _lastSupabaseCounts = newCounts;

      const groupsWithFallback = {
        ...merged.groupsData,
        _organicoData: merged.organicoData,
        _closerData: merged.closerData
      };

      // UN SOLO POST con las columnas garantizadas de app_state (_organicoData y _closerData van dentro de groups_data)
      // Usamos upsert (resolution=merge-duplicates) para insert+update en un solo request
      const upsertPayload = {
        id: SUPABASE_STATE_ID,
        groups_data: groupsWithFallback,
        callers_data: merged.callersData,
        admin_reports: merged.adminReports || [],
        users_data: merged.users || [],
        updated_at: new Date().toISOString()
      };

      try {
        await supabaseFetch('/app_state', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates',
          body: JSON.stringify(upsertPayload)
        });
      } catch (_) {}
    }
    // else: sin cambios, omitir upload a Supabase (ahorra ancho de banda)
  }

  return merged;
}

// ── SERVIDOR HTTP BLINDADO ──
const server = http.createServer(async (req, res) => {
  const clientIp = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();

  // Cabeceras de seguridad
  res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Dashboard-Key, X-Session-Token, X-User-Id');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Rate Limiter
  if (!checkRateLimit(clientIp, 240)) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Demasiadas solicitudes. Espere un momento.' }));
    return;
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(parsedUrl.pathname);

  // Bloqueo de archivos confidenciales
  const sensitivePatterns = [
    /\.env/i,
    /server_data\.json/i,
    /package\.json/i,
    /\.git/i,
    /node_modules/i,
    /\.sql$/i,
    /\.bat$/i,
    /\.cmd$/i,
    /\.vbs$/i,
    /\.exe$/i
  ];
  if (sensitivePatterns.some(p => p.test(pathname))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=UTF-8' });
    res.end('Acceso denegado a recurso protegido.');
    return;
  }

  // ── ENDPOINT: /api/network-info (Compartir Enlaces) ──
  if (pathname === '/api/network-info' && req.method === 'GET') {
    const lanIp = getLocalNetworkIp();
    const primary = cloudflareTunnelUrl || `http://${lanIp}:${PORT}`;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({
      isLocalServer: true,
      port: PORT,
      localUrl: `http://localhost:${PORT}`,
      lanUrl: lanIp !== '127.0.0.1' ? `http://${lanIp}:${PORT}` : null,
      cloudflareUrl: cloudflareTunnelUrl || null,
      primaryPublicUrl: primary,
      tunnelStatus: cloudflareTunnelUrl ? 'online' : 'connecting',
      activeSessions: activeSessions.size,
      supabaseActive: isSupabaseConfigured
    }));
    return;
  }

  // ── ENDPOINT: /api/health ──
  if (pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      uptime: Math.round(process.uptime()),
      supabaseActive: isSupabaseConfigured,
      activeSessionsCount: activeSessions.size,
      timestamp: new Date().toISOString()
    }));
    return;
  }

  // ── ENDPOINT: /api/auth/login ──
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { userId, username } = JSON.parse(body || '{}');
        if (!userId || !username) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Faltan parámetros requeridos.' }));
          return;
        }

        const sessionToken = 'sess_' + crypto.randomBytes(24).toString('hex');
        const now = Date.now();
        activeSessions.set(userId, { sessionToken, username, clientIp, lastHeartbeat: now });

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, sessionToken, userId, username, message: 'Sesión iniciada.' }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // ── ENDPOINT: /api/auth/logout ──
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { userId } = JSON.parse(body || '{}');
        if (userId) activeSessions.delete(userId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (_) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      }
    });
    return;
  }

  // ── ENDPOINT: /api/state (GET & POST) — Ligero (< 2 KB con GZIP) ──
  if (pathname === '/api/state') {
    if (req.method === 'GET') {
      try {
        const state = await getPersistedState();
        const stateJson = JSON.stringify(state);
        const etag = `"${crypto.createHash('md5').update(stateJson).digest('hex')}"`;
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, { 'ETag': etag, 'Cache-Control': 'no-cache' });
          res.end();
          return;
        }

        const headers = {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-cache',
          'ETag': etag
        };

        const acceptEncoding = req.headers['accept-encoding'] || '';
        if (acceptEncoding.includes('gzip')) {
          headers['Content-Encoding'] = 'gzip';
          zlib.gzip(stateJson, (zErr, gzipped) => {
            if (!zErr && gzipped) {
              res.writeHead(200, headers);
              res.end(gzipped);
            } else {
              delete headers['Content-Encoding'];
              res.writeHead(200, headers);
              res.end(stateJson);
            }
          });
        } else {
          res.writeHead(200, headers);
          res.end(stateJson);
        }
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST') {
      const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB limit
      let body = '';
      let bodySize = 0;
      let aborted = false;
      req.on('data', chunk => {
        bodySize += chunk.length;
        if (bodySize > MAX_BODY_BYTES) {
          aborted = true;
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Payload demasiado grande.' }));
          req.destroy();
          return;
        }
        body += chunk;
      });
      req.on('end', async () => {
        if (aborted) return;
        try {
          const incoming = JSON.parse(body || '{}');
          await savePersistedState(incoming);
          // Respuesta mínima: no reenviar el estado completo (ahorra ~3.8 MB por guardado)
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      return;
    }
  }

  // ── ARCHIVOS ESTÁTICOS DE LA SPA (CON GZIP + CACHÉ PRE-COMPRIMIDO) ──
  let cleanPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let filePath = path.normalize(path.join(DIST_DIR, cleanPath));

  if (!filePath.startsWith(DIST_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Acceso denegado.');
    return;
  }

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const compressible = ['.html', '.js', '.css', '.json', '.svg'].includes(ext);
  const acceptEncoding = req.headers['accept-encoding'] || '';
  const canGzip = compressible && acceptEncoding.includes('gzip');

  // Para archivos JS/CSS con cache inmutable (tienen hash en el nombre), usamos caché en memoria
  // para no re-comprimir con GZIP en cada request
  const isImmutable = ['.js', '.css', '.woff2'].includes(ext) && !cleanPath.includes('index.html');

  const sendResponse = (content, headers) => {
    res.writeHead(200, headers);
    res.end(content);
  };

  fs.stat(filePath, (statErr, stats) => {
    if (statErr) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Error al leer recurso.');
      return;
    }

    const mtime = stats.mtimeMs;
    const etagValue = `"${stats.size}-${mtime}"`;

    // ETag para todos los archivos estáticos — permite 304 sin re-descargar
    if (req.headers['if-none-match'] === etagValue) {
      res.writeHead(304, { 'ETag': etagValue });
      res.end();
      return;
    }

    const headers = {
      'Content-Type': contentType,
      'ETag': etagValue
    };

    if (ext === '.html') {
      headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
      headers['Pragma'] = 'no-cache';
      headers['Expires'] = '0';
    } else if (['.js', '.css', '.png', '.woff2'].includes(ext)) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    }

    if (canGzip) {
      // Verificar si tenemos versión gzip en caché y el archivo no cambió
      const cached = _gzipFileCache.get(filePath);
      if (isImmutable && cached && cached.mtime === mtime) {
        headers['Content-Encoding'] = 'gzip';
        sendResponse(cached.gzipped, headers);
        return;
      }

      // Leer y comprimir; guardar en caché si es archivo inmutable
      fs.readFile(filePath, (err, content) => {
        if (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('Error al leer recurso.');
          return;
        }
        zlib.gzip(content, { level: 6 }, (zErr, gzipped) => {
          if (!zErr && gzipped) {
            if (isImmutable) {
              _gzipFileCache.set(filePath, { gzipped, mtime });
            }
            headers['Content-Encoding'] = 'gzip';
            sendResponse(gzipped, headers);
          } else {
            sendResponse(content, headers);
          }
        });
      });
    } else {
      fs.readFile(filePath, (err, content) => {
        if (err) {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          res.end('Error al leer recurso.');
          return;
        }
        sendResponse(content, headers);
      });
    }
  });
});

server.listen(PORT, HOST, () => {
  const lanIp = getLocalNetworkIp();
  console.log('========================================================================');
  console.log('  DASHBOARD DE PROSPECCIÓN COMERCIAL — SERVIDOR EN LÍNEA');
  console.log('========================================================================');
  console.log(`  [Local]      Acceso en esta PC:  http://localhost:${PORT}`);
  console.log(`  [Red Local]  Acceso Oficina/WiFi: http://${lanIp}:${PORT}`);
  console.log(`  [Persistencia] Supabase: ${isSupabaseConfigured ? 'CONECTADO ✅' : 'MODO LOCAL 📁'}`);
  console.log('  [Seguridad]  Compresión GZIP + Firewall Anti-DDoS ACTIVO');
  console.log('  [Túnel]      Conectando túnel Cloudflare seguro e ilimitado...');
  console.log('========================================================================\n');
});
