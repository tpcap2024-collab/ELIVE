import express from 'express';
import cors from 'cors';
import { createHash, pbkdf2 as pbkdf2Callback, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { createClient } from 'redis';
import { gzip, gunzip } from 'node:zlib';

const app = express();
const PORT = Number(process.env.PORT || 10000);
const API_VERSION = '104';

const RAW_APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL || '';
const APPS_SCRIPT_URL = String(RAW_APPS_SCRIPT_URL)
  .trim()
  .replace(/^['"]|['"];?$/g, '')
  .replace(/[;\s]+$/g, '')
  .replace(/\/+$/, '');

const TPCAP_LATITUDE = 13.623729606202758;
const TPCAP_LONGITUDE = 101.01501162061923;
const TPCAP_GREEN_ENTRY_LATITUDE = 13.623811776425006;
const TPCAP_GREEN_ENTRY_LONGITUDE = 101.01549416834828;
const TPCAP_FORBIDDEN_ROUTE_RADIUS_METERS = 20;
const TPCAP_FORBIDDEN_ROUTE_POINTS = [
  {
    id: 'FORBIDDEN_ROUTE_1',
    latitude: 13.61100594245636,
    longitude: 101.02291747681245,
    radiusMeters: TPCAP_FORBIDDEN_ROUTE_RADIUS_METERS,
  },
  {
    id: 'FORBIDDEN_ROUTE_2',
    latitude: 13.608574856374567,
    longitude: 101.02126021577799,
    radiusMeters: TPCAP_FORBIDDEN_ROUTE_RADIUS_METERS,
  },
];
const TPCAP_FORBIDDEN_ROUTE_LATITUDE = TPCAP_FORBIDDEN_ROUTE_POINTS[0].latitude;
const TPCAP_FORBIDDEN_ROUTE_LONGITUDE = TPCAP_FORBIDDEN_ROUTE_POINTS[0].longitude;
const OSRM_BASE_URL = 'https://router.project-osrm.org';

const FRESH_CACHE_DURATION_MS = 60000;
const STALE_CACHE_DURATION_MS = 1800000;
const MASTER_PLAN_CACHE_DURATION_MS = 60000;
const APPS_SCRIPT_TIMEOUT_MS = 60000;
const APPS_SCRIPT_GET_TRUCKS_TIMEOUT_MS = 120000;
const APPS_SCRIPT_GET_TRUCKS_MAX_ATTEMPTS = 2;
const APPS_SCRIPT_PLAN_CREATE_TIMEOUT_MS = 120000;
const APPS_SCRIPT_MUTATION_LOCK_KEY = 'elive:apps-script:mutation-lock';
const APPS_SCRIPT_MUTATION_LOCK_SECONDS = 180;
const APPS_SCRIPT_MUTATION_WAIT_MS = 185000;
const APPS_SCRIPT_MUTATION_POLL_MS = 500;
const APPS_SCRIPT_POST_SETTLE_MS = 3000;
const APPS_SCRIPT_GET_LOCK_KEY = 'elive:apps-script:get-lock';
const APPS_SCRIPT_GET_LOCK_SECONDS = 300;
const APPS_SCRIPT_GET_WAIT_MS = 310000;
const APPS_SCRIPT_GET_POLL_MS = 250;
const APPS_SCRIPT_GPS_WAITING_KEY = 'elive:apps-script:gps-waiting';
const APPS_SCRIPT_GPS_WAITING_TTL_SECONDS = 310;
const APPS_SCRIPT_GET_CIRCUIT_PREFIX = 'elive:apps-script:get-circuit:';
const APPS_SCRIPT_GET_CIRCUIT_FAILURE_THRESHOLD = 5;
const APPS_SCRIPT_GET_CIRCUIT_COOLDOWN_SECONDS = 30;
const ROUTE_TIMEOUT_MS = 15000;
const APPS_SCRIPT_MAX_ATTEMPTS = 3;
const APPS_SCRIPT_SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;
const APPS_SCRIPT_SHARED_SECRET = String(process.env.APPS_SCRIPT_SHARED_SECRET || '').trim();
const MAX_UPLOAD_ROWS = 500;
const MASTER_PLAN_DELETE_BATCH_MAX_ROWS = 500;
const MASTER_PLAN_DELETE_BATCH_TIMEOUT_MS = 120000;
const MASTER_PLAN_CREATE_BATCH_MAX_ROWS = 500;
const MASTER_PLAN_CREATE_BATCH_TIMEOUT_MS = 120000;
const DAILY_PLAN_CREATE_BATCH_MAX_ROWS = 500;
const DAILY_PLAN_CREATE_BATCH_TIMEOUT_MS = 120000;
const DAILY_PLAN_DELETE_BATCH_MAX_ROWS = 500;
const DAILY_PLAN_DELETE_BATCH_TIMEOUT_MS = 120000;
const DAILY_PLAN_RETENTION_DAYS = 62;
const DAILY_PLAN_RETENTION_RUN_MINUTES = 20 * 60;
const DAILY_PLAN_RETENTION_MAX_ROWS = 5000;
const DAILY_PLAN_RETENTION_TIMEOUT_MS = 180000;
const DAILY_PLAN_RETENTION_ENABLED = cleanText(
  process.env.DAILY_PLAN_RETENTION_ENABLED || 'true'
).toLowerCase() === 'true';
const DAILY_PLAN_RETENTION_LOCK_KEY = 'elive:daily-plan-retention:lock';
const DAILY_PLAN_RETENTION_LOCK_SECONDS = 10 * 60;
const DAILY_PLAN_RETENTION_COMPLETION_KEY_PREFIX = 'elive:daily-plan-retention:completed:';
const DAILY_PLAN_RETENTION_COMPLETION_TTL_SECONDS = 7 * 24 * 60 * 60;
const DAILY_PLAN_RETENTION_CHECK_INTERVAL_MS = 60 * 1000;
const GPS_PARKING_SPEED_THRESHOLD_KMH = 0;
const GPS_DWELL_THRESHOLD_MS = 3 * 60 * 1000;
const GPS_STALE_THRESHOLD_MS = 5 * 60 * 1000;
const GPS_MOVEMENT_GRACE_MS = 30 * 1000;
const GPS_NEXT_TRIP_EARLY_WINDOW_MINUTES = 120;
const GPS_OPERATION_START_MINUTES = 5 * 60 + 50;
const GPS_OPERATION_END_MINUTES = 18 * 60;
const GPS_CLOSEOUT_END_MINUTES = 18 * 60 + 20;
const GPS_OPERATION_CUTOFF_MINUTES = GPS_CLOSEOUT_END_MINUTES;
const GPS_LSP_ARRIVAL_GROUP_WINDOW_MINUTES = 30;
const GPS_DWELL_STATE_TTL_SECONDS = 36 * 60 * 60;
const GPS_DWELL_KEY_PREFIX = 'elive:gps-dwell:';
const GPS_LAST_PROCESSED_KEY_PREFIX = 'elive:gps-last-processed:';
const GPS_LAST_PROCESSED_TTL_SECONDS = 36 * 60 * 60;
const GPS_AUTO_STAMP_FRESH_THRESHOLD_MS = Math.max(30000, Number(process.env.GPS_AUTO_STAMP_FRESH_THRESHOLD_MS || 120000));
const GPS_VEHICLE_CYCLE_KEY_PREFIX = 'elive:gps-vehicle-cycle:';
const GPS_VEHICLE_CYCLE_TTL_SECONDS = 36 * 60 * 60;
const GPS_PENDING_STAMP_KEY_PREFIX = 'elive:gps-pending-stamp:';
const GPS_EVENT_USAGE_KEY_PREFIX = 'elive:gps-event-usage:';
const GPS_EVENT_USAGE_TTL_SECONDS = 36 * 60 * 60;
const GPS_BLOCKED_ENTRY_KEY_PREFIX = 'elive:gps-blocked-entry:';
const GPS_BLOCKED_ENTRY_TTL_SECONDS = 8 * 60 * 60;
const GPS_PENDING_STAMP_LOCK_PREFIX = 'elive:gps-pending-stamp-lock:';
const GPS_PENDING_STAMP_SCHEDULE_KEY = 'elive:gps-pending-stamp:schedule';
const GPS_PENDING_STAMP_TTL_SECONDS = 7 * 24 * 60 * 60;
const GPS_PENDING_STAMP_LOCK_SECONDS = 90;
const GPS_PENDING_STAMP_BASE_RETRY_MS = 30 * 1000;
const GPS_PENDING_STAMP_MAX_RETRY_MS = 15 * 60 * 1000;
const GPS_PENDING_STAMP_BATCH_SIZE = 3;
const GPS_PENDING_STAMP_SPACING_MS = 2000;
const GPS_PENDING_STAMP_LOCK_BUSY_BASE_RETRY_MS = 60 * 1000;
const GPS_PENDING_STAMP_LOCK_BUSY_MAX_RETRY_MS = 15 * 60 * 1000;
const GPS_PENDING_STAMP_LOCK_COOLDOWN_KEY = 'elive:gps-pending-stamp:apps-script-lock-cooldown';
const GPS_PENDING_STAMP_LOCK_COOLDOWN_SECONDS = 60;
const GPS_PENDING_STAMP_PROCESSING_RECOVERY_MS = (GPS_PENDING_STAMP_LOCK_SECONDS + 30) * 1000;
const GPS_PENDING_STAMP_MAINTENANCE_INTERVAL_MS = 10 * 60 * 1000;
const GPS_AUTO_STAMP_ETA_ENABLED = cleanText(process.env.GPS_AUTO_STAMP_ETA_ENABLED || 'true').toLowerCase() === 'true';
const GPS_AUTO_STAMP_ETD_ENABLED = cleanText(process.env.GPS_AUTO_STAMP_ETD_ENABLED || 'false').toLowerCase() === 'true';
const GPS_ETD_RECONCILIATION_ENABLED = cleanText(process.env.GPS_ETD_RECONCILIATION_ENABLED || 'true').toLowerCase() === 'true';
const GPS_R_DOCK_NO_WORK_ENABLED = cleanText(process.env.GPS_R_DOCK_NO_WORK_ENABLED || 'true').toLowerCase() === 'true';
const GPS_R_DOCK_NO_WORK_DISTANCE_METERS = Math.max(1000, Number(process.env.GPS_R_DOCK_NO_WORK_DISTANCE_METERS || 1000));
const GPS_R_DOCK_NO_WORK_GRACE_MINUTES = Math.max(0, Number(process.env.GPS_R_DOCK_NO_WORK_GRACE_MINUTES || 30));
const GPS_R_DOCK_NO_WORK_BATCH_SIZE = Math.max(1, Math.min(50, Number(process.env.GPS_R_DOCK_NO_WORK_BATCH_SIZE || 25)));
const GPS_DAILY_CLOSEOUT_ENABLED = cleanText(process.env.GPS_DAILY_CLOSEOUT_ENABLED || 'true').toLowerCase() === 'true';
const GPS_DAILY_CLOSEOUT_START_MINUTES = 18 * 60;
const GPS_DAILY_CLOSEOUT_KEY_PREFIX = 'elive:gps-daily-closeout:';
const GPS_DAILY_CLOSEOUT_TTL_SECONDS = 36 * 60 * 60;
const GPS_BACKGROUND_WORKER_ENABLED = cleanText(process.env.GPS_BACKGROUND_WORKER_ENABLED || 'false').toLowerCase() === 'true';
const GPS_BACKGROUND_WORKER_INTERVAL_MS = Math.max(15000, Number(process.env.GPS_BACKGROUND_WORKER_INTERVAL_MS || 60000));
const GPS_BACKGROUND_WORKER_CLOSED_INTERVAL_MS = 15 * 60 * 1000;
const GPS_BACKGROUND_WORKER_CLOSEOUT_INTERVAL_MS = 60 * 1000;
const GPS_WORKER_LOCK_KEY = 'elive:gps-worker:leader';
const GPS_WORKER_LOCK_SECONDS = Math.max(30, Math.ceil(GPS_BACKGROUND_WORKER_INTERVAL_MS / 1000) + 30);
const GPS_WORKER_STATUS_KEY = 'elive:gps-worker:status';
const GPS_WORKER_STATUS_TTL_SECONDS = 5 * 60;
const GPS_DAILY_PLAN_CACHE_PREFIX = 'elive:gps-worker:daily-plan:';
const GPS_DAILY_PLAN_CACHE_TTL_SECONDS = 36 * 60 * 60;
const GPS_REALTIME_CACHE_KEY = 'elive:gps-worker:realtime-snapshot';
const GPS_REALTIME_CACHE_TTL_SECONDS = 10 * 60;
const GPS_REALTIME_FALLBACK_MAX_AGE_MS = 5 * 60 * 1000;
const GPS_REALTIME_SYNCHRONIZER_LOCK_KEY = 'elive:gps-worker:realtime-synchronizer-lock';
const GPS_REALTIME_SYNCHRONIZER_LOCK_SECONDS = 90;
const GPS_REALTIME_SYNCHRONIZER_LOCK_RENEW_MS = 30000;
const GPS_REALTIME_SYNCHRONIZER_WAIT_MS = 95000;
const GPS_REALTIME_SYNCHRONIZER_POLL_MS = 250;
const GPS_REALTIME_STALE_FALLBACK_MAX_AGE_MS = GPS_REALTIME_CACHE_TTL_SECONDS * 1000;
const SERVICE_MODE = cleanText(process.env.SERVICE_MODE || 'web').toLowerCase();
const TPCAP_SITE_POLYGON = Object.freeze([
  Object.freeze({ latitude: 13.628373770556774, longitude: 101.01488672623992 }),
  Object.freeze({ latitude: 13.624058460200862, longitude: 101.01077277012493 }),
  Object.freeze({ latitude: 13.62156363013412, longitude: 101.01457300431943 }),
  Object.freeze({ latitude: 13.625365805109753, longitude: 101.01794805367612 }),
]);
const GPS_SITE_GROUP_WINDOW_MINUTES = 30;
const GPS_SITE_EXIT_CONFIRM_MS = 60 * 1000;
const GPS_SITE_GROUP_KEY_PREFIX = 'elive:gps-site-group:';
const GPS_SITE_GROUP_TTL_SECONDS = 36 * 60 * 60;

const TPCAP_LSP_POLYGON = Object.freeze([
  Object.freeze({ latitude: 13.624857244606016, longitude: 101.01561954685484 }),
  Object.freeze({ latitude: 13.624106306310814, longitude: 101.0148249703053 }),
  Object.freeze({ latitude: 13.623781427556, longitude: 101.01512623649937 }),
  Object.freeze({ latitude: 13.62459619769645, longitude: 101.01593633649198 }),
]);
const GPS_GEOFENCES = Object.freeze([
  Object.freeze({
    id: 'TPCAP-LSP',
    name: 'TPCAP-LSP',
    latitude: 13.624391050915499,
    longitude: 101.01532262451346,
    radiusMeters: 60,
    detectionMode: 'POLYGON',
    polygon: TPCAP_LSP_POLYGON,
  }),
  Object.freeze({
    id: 'TPCAP-R2',
    name: 'TPCAP-R2',
    latitude: 13.624670855780815,
    longitude: 101.01287491445134,
    radiusMeters: 50,
  }),
  Object.freeze({
    id: 'TPCAP-R1',
    name: 'TPCAP-R1',
    latitude: 13.626408220162133,
    longitude: 101.01512843208137,
    radiusMeters: 80,
  }),
]);
const MAX_LOGIN_USERNAME_LENGTH = 100;
const MAX_LOGIN_PASSWORD_LENGTH = 200;
const LOGIN_FAILURE_DELAY_MS = 650;
const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_RATE_LIMIT_MAX_FAILURES = 5;
const LOGIN_IP_RATE_LIMIT_MAX_FAILURES = 20;
const LOGIN_RATE_LIMIT_WINDOW_SECONDS = Math.floor(
  LOGIN_RATE_LIMIT_WINDOW_MS / 1000
);
const LOGIN_RATE_LIMIT_KEY_PREFIX = 'elive:rate-limit:login:';
const PASSWORD_CHANGE_RATE_LIMIT_KEY_PREFIX = 'elive:rate-limit:password-change:';
const PASSWORD_CHANGE_RATE_LIMIT_MAX_FAILURES = 5;
const AUTH_USER_OVERRIDE_KEY_PREFIX = 'elive:auth-user-override:';
const PASSWORD_MIN_LENGTH = 6;
const PASSWORD_MAX_LENGTH = 128;
const PASSWORD_HASH_ITERATIONS = 310000;
const PBKDF2_MIN_ITERATIONS = 210000;
const PBKDF2_MAX_ITERATIONS = 1000000;
const PBKDF2_KEY_LENGTH = 32;
const PBKDF2_DIGEST = 'sha256';
const pbkdf2Async = promisify(pbkdf2Callback);
const SESSION_COOKIE_NAME = '__Host-elive_session';
const SESSION_DURATION_MS = 12 * 60 * 60 * 1000;
const SESSION_IDLE_TIMEOUT_MS = 60 * 60 * 1000;
const SESSION_IDLE_TIMEOUT_EXEMPT_ROLES = Object.freeze(['TV_VIEWER']);
const SESSION_TTL_SECONDS = Math.floor(SESSION_DURATION_MS / 1000);
const SESSION_KEY_PREFIX = 'elive:session:';
const SESSION_USER_INDEX_PREFIX = 'elive:session-user:';
const SESSION_LIMITS_BY_ROLE = Object.freeze({
  DEMO: 2,
  TV_VIEWER: 3,
  OPERATOR: 2,
  PLANNER: 2,
  SUPERVISOR: 2,
  ADMIN: 1,
});
const REDIS_URL = String(process.env.REDIS_URL || '').trim();
let redisClient = null;
let redisReady = false;
let lastRedisError = null;
const ROLE_LEVELS = Object.freeze({
  DEMO: 1,
  TV_VIEWER: 10,
  OPERATOR: 20,
  PLANNER: 30,
  SUPERVISOR: 40,
  ADMIN: 50,
});
const ROLE_NAMES = Object.freeze(Object.keys(ROLE_LEVELS));
const ROLE_PERMISSIONS = Object.freeze({
  DEMO: Object.freeze(['VIEW_BLANK_DIAGRAM']),
  TV_VIEWER: Object.freeze(['VIEW_DASHBOARD', 'VIEW_LIVE_MAP', 'VIEW_PLATFORM']),
  OPERATOR: Object.freeze(['VIEW_DASHBOARD', 'VIEW_LIVE_MAP', 'USE_MOBILE_MODE', 'STAMP_TRUCK', 'SUBMIT_ACTION']),
  PLANNER: Object.freeze(['VIEW_DASHBOARD', 'VIEW_LIVE_MAP', 'VIEW_PLATFORM', 'VIEW_REPORT', 'USE_MOBILE_MODE', 'STAMP_TRUCK', 'SUBMIT_ACTION', 'VIEW_ACTION_CENTER', 'MANAGE_PLAN', 'VIEW_SUPPLIER', 'MANAGE_SUPPLIER']),
  SUPERVISOR: Object.freeze(['VIEW_DASHBOARD', 'VIEW_LIVE_MAP', 'VIEW_PLATFORM', 'VIEW_REPORT', 'SUBMIT_ACTION', 'VIEW_ACTION_CENTER']),
  ADMIN: Object.freeze(['VIEW_DASHBOARD', 'VIEW_LIVE_MAP', 'VIEW_PLATFORM', 'VIEW_REPORT', 'USE_MOBILE_MODE', 'STAMP_TRUCK', 'SUBMIT_ACTION', 'VIEW_ACTION_CENTER', 'MANAGE_PLAN', 'VIEW_SUPPLIER', 'MANAGE_SUPPLIER', 'MANAGE_SYSTEM']),
});
function roleHasPermission(role, permission) {
  return Boolean(ROLE_PERMISSIONS[cleanText(role).toUpperCase()]?.includes(permission));
}

const RETRYABLE_STATUS_CODES = new Set([
  408,
  425,
  429,
  500,
  502,
  503,
  504,
]);
const NON_RETRYABLE_APPS_SCRIPT_ERROR_PATTERNS = Object.freeze([
  'nonce has already been used',
  'signature verification failed',
  'signature has expired',
  'request signature',
  'http 400',
  'http 401',
  'http 403',
]);

const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'X-Download-Options': 'noopen',
  'X-Frame-Options': 'DENY',
  'X-Permitted-Cross-Domain-Policies': 'none',
});
const allowedOrigins = [
  'https://elive.onrender.com',
  'http://localhost:5173',
  'http://localhost:3000',
];

let truckDataCache = null;
let truckDataCacheTime = 0;
let truckDataRequestPromise = null;

let masterPlanCache = null;
let masterPlanCacheTime = 0;
let masterPlanRequestPromise = null;

let lastAppsScriptSuccessTime = null;
let lastAppsScriptErrorTime = null;
let lastAppsScriptError = null;
let gpsWorkerTimer = null;
let gpsWorkerStopping = false;
let gpsWorkerCycleRunning = false;
let lastPendingStampMaintenanceAtMs = 0;
let dailyPlanRetentionTimer = null;
let dailyPlanRetentionCycleRunning = false;
let dailyPlanRetentionStopping = false;

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
  for (const [headerName, headerValue] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(headerName, headerValue);
  }

  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
  );

  if (req.path.startsWith('/api/auth/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }

  return next();
});

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error(`Origin not allowed: ${origin}`));
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept'],
    credentials: true,
  })
);

// V92 shadow ingestion: independent from the main Apps Script queue.
const GPS_PUSH_ENABLED = process.env.GPS_PUSH_ENABLED === 'true';
const GPS_PUSH_SECRET = String(process.env.GPS_PUSH_SHARED_SECRET || '').trim();
const GPS_PUSH_KEY = 'elive:gps:latest';
// Explicit cutover switches. Default off; ingestion remains independent.
const GPS_PUSH_READ_ENABLED = GPS_PUSH_ENABLED && process.env.GPS_PUSH_READ_ENABLED === 'true';
const GPS_PUSH_WORKER_ENABLED = GPS_PUSH_READ_ENABLED && process.env.GPS_PUSH_WORKER_ENABLED === 'true';
const GPS_ACTUAL_ONLY_SYNC_ENABLED = GPS_PUSH_WORKER_ENABLED && process.env.GPS_ACTUAL_ONLY_SYNC_ENABLED === 'true';
const GPS_ACTUAL_ONLY_HEADER = ['GPS ID','\u0e17\u0e30\u0e40\u0e1a\u0e35\u0e22\u0e19\u0e23\u0e16','Latitude','Longitude','Speed','Heading','\u0e0a\u0e37\u0e48\u0e2d\u0e2a\u0e16\u0e32\u0e19\u0e35','GPS Time','Status','Received At'];
async function readPushedGpsRows(now = Date.now(), displayOnly = false) {
  const raw = await requireRedisClient().get(GPS_PUSH_KEY);
  if (!raw) return null;
  const snapshot = JSON.parse(raw);
  if (!Number.isFinite(snapshot.batchMs) || snapshot.batchMs > now + 30000 || now - snapshot.batchMs > 300000) return null;
  if (!snapshot.entries || typeof snapshot.entries !== 'object') return null;
  const rows = Object.values(snapshot.entries).filter(item => Array.isArray(item?.row) && item.row.length === 10 && Number.isFinite(item.receivedMs) && item.receivedMs <= now + 30000 && now - item.receivedMs <= (displayOnly ? 86400000 : 300000) && Number.isFinite(item.gpsMs) && item.gpsMs <= now + 30000).map(item => item.row);
  if (!rows.length) return null;
  // Stable header aliases understood by existing worker and dashboard parsers.
  return { rows: [['GPS ID','ทะเบียนรถ','Latitude','Longitude','ความเร็ว','ทิศทาง','ชื่อสถานี','เวลา GPS','สถานะ','เวลาที่ระบบดึงข้อมูล'], ...rows], batchMs: snapshot.batchMs };
}
async function overlayPushedGps(result, required = false) {
  let pushed;
  try { pushed = await readPushedGpsRows(Date.now(), !required); } catch (error) { if (required) throw error; }
  if (GPS_ACTUAL_ONLY_SYNC_ENABLED && !required) {
    return {...result,realtime:{...result.realtime,gps:pushed ? pushed.rows : [GPS_ACTUAL_ONLY_HEADER]},gpsSource:pushed?'redis-gps-push':'push-unavailable',gpsBatchAt:pushed?new Date(pushed.batchMs).toISOString():null};
  }
  if (!pushed) {
    if (required) throw new Error('GPS_PUSH_FRESH_SNAPSHOT_UNAVAILABLE');
    return { ...result, gpsSource: 'legacy-fallback' };
  }
  if (!required) {
    // Display only: preserve legacy rows for plates missing from the push snapshot.
    // Keep original GPS timestamps; never promote a cached location to a fresh event.
    const legacy = Array.isArray(result.realtime?.gps) ? result.realtime.gps : [];
    const headers = (legacy[0] || []).map(normalizeGpsHeader);
    const aliases = [['GPS ID','GPSID','\u0e23\u0e2b\u0e31\u0e2a GPS'],['License Plate','Truck Name','Plate','\u0e17\u0e30\u0e40\u0e1a\u0e35\u0e22\u0e19\u0e23\u0e16'],['Latitude','Lat','\u0e25\u0e30\u0e15\u0e34\u0e08\u0e39\u0e14'],['Longitude','Lng','Lon','\u0e25\u0e2d\u0e07\u0e08\u0e34\u0e08\u0e39\u0e14'],['Speed','\u0e04\u0e27\u0e32\u0e21\u0e40\u0e23\u0e47\u0e27'],['Heading','Direction','\u0e17\u0e34\u0e28\u0e17\u0e32\u0e07'],['ชื่อสถานี','ชื่อสถานที่','สถานที่','Station','Location','สถานี'],['GPS Time','GPS Datetime','\u0e40\u0e27\u0e25\u0e32 GPS'],['GPS Status','Status','\u0e2a\u0e16\u0e32\u0e19\u0e30'],['Received At','Fetched At','Update Time','\u0e40\u0e27\u0e25\u0e32\u0e17\u0e35\u0e48\u0e23\u0e30\u0e1a\u0e1a\u0e14\u0e36\u0e07\u0e02\u0e49\u0e2d\u0e21\u0e39\u0e25','\u0e40\u0e27\u0e25\u0e32\u0e23\u0e31\u0e1a\u0e02\u0e49\u0e2d\u0e21\u0e39\u0e25']];
    const indexes = aliases.map(names => names.map(normalizeGpsHeader).map(name => headers.indexOf(name)).find(index => index >= 0) ?? -1);
    // Keep all original rows and their schema if it cannot be mapped safely.
    if (legacy.length > 1 && [1,2,3,7,9].some(i => indexes[i] < 0)) return { ...result, gpsSource: 'legacy-fallback', gpsMergeReason: 'LEGACY_HEADER_UNMAPPED' };
    const pushedByPlate = new Map(pushed.rows.slice(1).map(row => [normalizeLicensePlate(row[1]), row]));
    const seen = new Set();
    const merged = [];
    let fallbackRows = 0;
    const time = row => { try { return parseBangkokDateTime(row[7], 'gpsTime').getTime(); } catch { return -Infinity; } };
    for (const legacyRow of legacy.slice(1)) {
      if (!Array.isArray(legacyRow)) continue;
      const row = indexes.map(index => index < 0 ? '' : (legacyRow[index] ?? ''));
      const plate = normalizeLicensePlate(row[1]);
      const replacement = pushedByPlate.get(plate);
      if (replacement && time(replacement) >= time(row)) { merged.push(replacement); seen.add(plate); }
      else { merged.push(row); fallbackRows++; if (replacement) seen.add(plate); }
    }
    for (const [plate,row] of pushedByPlate) if (!seen.has(plate)) merged.push(row);
    return { ...result, realtime: { ...result.realtime, gps: [pushed.rows[0], ...merged] }, gpsSource: fallbackRows ? 'redis-gps-push-merged' : 'redis-gps-push', gpsBatchAt: new Date(pushed.batchMs).toISOString(), gpsLegacyFallbackRows: fallbackRows };
  }
  return { ...result, realtime: { ...result.realtime, gps: pushed.rows }, gpsSource: 'redis-gps-push', gpsBatchAt: new Date(pushed.batchMs).toISOString() };
}
async function authorizeGpsPush(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  if (!GPS_PUSH_ENABLED || GPS_PUSH_SECRET.length < 32) return res.status(503).json({success:false,error:'GPS push disabled or not configured'});
  if (req.headers.origin || req.url.includes('?')) return res.status(403).json({success:false,error:'Server requests only'});
  const timestamp = String(req.headers['x-gps-timestamp'] || '');
  const nonce = String(req.headers['x-gps-nonce'] || '');
  const signature = String(req.headers['x-gps-signature'] || '');
  if (!/^\d{13}$/.test(timestamp) || Math.abs(Date.now()-Number(timestamp)) > 300000 || !/^[a-f0-9]{32,64}$/i.test(nonce) || !/^[a-f0-9]{64}$/i.test(signature)) return res.status(401).json({success:false,error:'Invalid authentication'});
  const bytes = req.method === 'POST' ? req.body : Buffer.alloc(0);
  if (!Buffer.isBuffer(bytes)) return res.status(400).json({success:false,error:'JSON body required'});
  const hash = createHash('sha256').update(bytes).digest('hex');
  const expected = createHmac('sha256',GPS_PUSH_SECRET).update([req.method,req.path,timestamp,nonce,hash].join('\n')).digest();
  if (!timingSafeEqual(expected,Buffer.from(signature,'hex'))) return res.status(401).json({success:false,error:'Invalid authentication'});
  try {
    const accepted = await requireRedisClient().set('elive:gps:push-nonce:'+nonce.toLowerCase(),'1',{NX:true,EX:601});
    if (!accepted) return res.status(409).json({success:false,error:'Replay rejected'});
    return next();
  } catch { return res.status(503).json({success:false,error:'GPS store unavailable'}); }
}
function validateGpsPushBatch(body, now = Date.now()) {
  if (!body || !Array.isArray(body.rows) || body.rows.length < 2 || body.rows.length > 2001) throw new Error('Invalid rows');
  const header = body.rows[0];
  if (!Array.isArray(header) || header.length !== 10 || header.some(v=>typeof v!=='string')) throw new Error('Invalid header');
  const batchMs = parseBangkokDateTime(body.fetchedAt,'fetchedAt').getTime();
  if (batchMs > now + 30000 || now-batchMs > 300000) throw new Error('Invalid batch time');
  const rows = new Map();
  for (const row of body.rows.slice(1)) {
    if (!Array.isArray(row) || row.length !== 10 || row.some(v=>!['string','number'].includes(typeof v)||String(v).length>512)) throw new Error('Invalid GPS row');
    const plate = normalizeLicensePlate(row[1]);
    const lat=Number(row[2]),lng=Number(row[3]),speed=Number(row[4]);
    const gpsMs=parseBangkokDateTime(row[7],'gpsTime').getTime();
    const receivedMs=parseBangkokDateTime(row[9],'receivedAt').getTime();
    if (!plate || !cleanText(row[0]) || [row[2],row[3],row[4]].some(v=>!cleanText(v)) || !Number.isFinite(lat)||Math.abs(lat)>90||!Number.isFinite(lng)||Math.abs(lng)>180||!Number.isFinite(speed)||speed<0||speed>300||gpsMs>now+30000||receivedMs>now+30000) throw new Error('Invalid GPS values');
    const old=rows.get(plate); if (!old || gpsMs>old.gpsMs || (gpsMs===old.gpsMs&&receivedMs>old.receivedMs)) rows.set(plate,{row,gpsMs,receivedMs});
  }
  return {header,entries:Object.fromEntries(rows),batchMs};
}
// Register before the browser mutation-origin middleware; only these exact routes use machine HMAC.
// V102: bootstrap only the daily plan, independent of GPS and Actual readiness.
let gpsPlanBootstrapPromise = null;
async function ensureGpsPlanBootstrap(date) {
  const client = requireRedisClient();
  const key = getGpsDailyPlanCacheKey(date);
  const raw = await client.get(key);
  if (raw) {
    const plan = JSON.parse(raw);
    if (Array.isArray(plan) && Array.isArray(plan[0])) return true;
  }
  if (gpsPlanBootstrapPromise) return false;
  const lockKey = 'elive:gps:plan-bootstrap:' + date;
  const token = randomUUID();
  gpsPlanBootstrapPromise = (async () => {
    if (!await client.set(lockKey, token, {NX:true, EX:900})) return false;
    try {
      if (await client.exists(APPS_SCRIPT_MUTATION_LOCK_KEY)) return false;
      const existing = await client.get(key);
      if (existing) {
        const parsed = JSON.parse(existing);
        if (Array.isArray(parsed) && Array.isArray(parsed[0])) return true;
      }
      const result = await getGpsWorkerDailyPlan(date,true);
      if (!Array.isArray(result.plan) || !Array.isArray(result.plan[0])) throw new Error('GPS_BOOTSTRAP_INVALID_PLAN');
      console.log(JSON.stringify({logType:'ELIVE_GPS_PLAN_BOOTSTRAP',event:'PLAN_CACHE_READY',date,rowCount:result.plan.length-1}));
      return true;
    } finally { await releaseRedisLock(client,lockKey,token); }
  })();
  try { return await gpsPlanBootstrapPromise; } finally { gpsPlanBootstrapPromise = null; }
}
function queueGpsPlanBootstrap(date) {
  void ensureGpsPlanBootstrap(date).catch(error => console.warn(JSON.stringify({logType:'ELIVE_GPS_PLAN_BOOTSTRAP',event:'PLAN_CACHE_BOOTSTRAP_FAILED',date,error:getErrorMessage(error)})));
}
app.get('/api/gps/planned-plates', authorizeGpsPush, async (req,res)=>{
  try {
    const date=getBangkokDateText(new Date());
    const raw=await requireRedisClient().get(getGpsDailyPlanCacheKey(date));
    if (!raw) { queueGpsPlanBootstrap(date); res.setHeader('Retry-After','60'); return res.status(503).json({success:false,error:'Plan cache warming',reason:'PLAN_CACHE_MISS'}); }
    const plan=JSON.parse(raw); if (!Array.isArray(plan)||!Array.isArray(plan[0])) throw new Error('Invalid plan cache');
    const c=getPlanColumnIndexes(plan); const project=findPlanColumnIndex(plan[0],['Project'],8);
    const plates=[...new Set(plan.slice(1).filter(r=>Array.isArray(r)&&parseSheetDateText(r[c.date])===date&&cleanText(r[project]).toUpperCase()==='INBOUND'&&cleanText(r[c.remark]).toUpperCase()!=='CANCEL').map(r=>normalizeLicensePlate(r[c.plate])).filter(Boolean))];
    return res.json({success:true,date,plates,source:'redis-only'});
  } catch {return res.status(503).json({success:false,error:'Plan cache unavailable'});}
});
app.post('/api/gps/ingest',express.raw({type:'application/json',limit:'2mb'}),authorizeGpsPush,async(req,res)=>{
  let batch; try {batch=validateGpsPushBatch(JSON.parse(req.body.toString('utf8')));} catch {return res.status(400).json({success:false,error:'Invalid GPS payload'});}
  try {
    // Atomic per-plate monotonic merge. Old batches cannot erase a newer position.
    const count=await requireRedisClient().eval(`local raw=redis.call('GET',KEYS[1]); local incoming=cjson.decode(ARGV[1]); local current={entries={},batchMs=0}; if raw then current=cjson.decode(raw) end; local n=0; for k,v in pairs(incoming.entries) do local old=current.entries[k]; if not old or v.gpsMs>old.gpsMs or (v.gpsMs==old.gpsMs and v.receivedMs>old.receivedMs) then current.entries[k]=v; n=n+1 end end; for k,v in pairs(current.entries) do if v.receivedMs<tonumber(ARGV[2])-86400000 then current.entries[k]=nil end end; if incoming.batchMs>=current.batchMs then current.header=incoming.header; current.batchMs=incoming.batchMs end; redis.call('SET',KEYS[1],cjson.encode(current),'EX',86400); return n`,{keys:[GPS_PUSH_KEY],arguments:[JSON.stringify(batch),String(Date.now())]});
    console.log(JSON.stringify({logType:'ELIVE_GPS_PUSH_SHADOW',event:'GPS_INGEST_ACCEPTED',updatedRows:Number(count),batchMs:batch.batchMs}));
    return res.json({success:true,mode:'shadow',updatedRows:Number(count)});
  } catch {return res.status(503).json({success:false,error:'GPS store unavailable'});}
});
app.get('/api/gps/push-status',requireAuthentication,requirePermission('MANAGE_SYSTEM'),async(req,res)=>{
  try {const raw=await requireRedisClient().get(GPS_PUSH_KEY);const snapshot=raw?JSON.parse(raw):null;res.setHeader('Cache-Control','no-store');return res.json({success:true,enabled:GPS_PUSH_ENABLED,mode:'shadow',rowCount:Object.keys(snapshot?.entries||{}).length,batchAt:snapshot?new Date(snapshot.batchMs).toISOString():null});}catch{return res.status(503).json({success:false,error:'GPS store unavailable'});}
});

app.use(express.json({ limit: '10mb' }));

function requireTrustedMutationOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  const origin = cleanText(req.headers.origin);
  const fetchSite = cleanText(req.headers['sec-fetch-site']).toLowerCase();

  if (!origin || !allowedOrigins.includes(origin)) {
    return res.status(403).json({
      success: false,
      error: 'Request origin is not allowed.',
    });
  }

  if (fetchSite && !['same-origin', 'same-site', 'cross-site'].includes(fetchSite)) {
    return res.status(403).json({
      success: false,
      error: 'Request context is not allowed.',
    });
  }

  return next();
}

app.use(requireTrustedMutationOrigin);

function hashAuditValue(value) {
  const text = cleanText(value);
  if (!text) return null;
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function getRequestIp(req) {
  const forwardedFor = cleanText(req.headers['x-forwarded-for']);
  if (forwardedFor) return forwardedFor.split(',')[0].trim();
  return cleanText(req.socket?.remoteAddress) || 'unknown';
}

function getRateLimitKey(req, username) {
  return hashAuditValue(`${getRequestIp(req)}|${cleanText(username).toLowerCase()}`);
}

function getRateLimitIpKey(req) {
  return hashAuditValue(getRequestIp(req));
}

function getLoginUserRateLimitKey(req, username) {
  return `${LOGIN_RATE_LIMIT_KEY_PREFIX}user:${getRateLimitKey(req, username)}`;
}

function getLoginIpRateLimitKey(req) {
  return `${LOGIN_RATE_LIMIT_KEY_PREFIX}ip:${getRateLimitIpKey(req)}`;
}

async function getRateLimitState(client, key, maximumFailures) {
  const values = await client.multi().get(key).ttl(key).exec();
  const count = Number(values[0] || 0);
  const ttlSeconds = Number(values[1] || LOGIN_RATE_LIMIT_WINDOW_SECONDS);
  return {
    count,
    blocked: count >= maximumFailures,
    retryAfterSeconds: Math.max(1, ttlSeconds),
  };
}

async function incrementRateLimitFailure(client, key) {
  await client.eval(
    `
      local count = redis.call('INCR', KEYS[1])
      if count == 1 then
        redis.call('EXPIRE', KEYS[1], ARGV[1])
      end
      return count
    `,
    {
      keys: [key],
      arguments: [String(LOGIN_RATE_LIMIT_WINDOW_SECONDS)],
    }
  );
}

async function clearLoginRateLimit(req, username) {
  const client = requireRedisClient();
  await client.del([
    getLoginUserRateLimitKey(req, username),
    getLoginIpRateLimitKey(req),
  ]);
}

async function loginRateLimit(req, res, next) {
  try {
    const client = requireRedisClient();
    const username = cleanText(req.body?.username).toLowerCase();
    const userKey = getLoginUserRateLimitKey(req, username);
    const ipKey = getLoginIpRateLimitKey(req);
    const [userState, ipState] = await Promise.all([
      getRateLimitState(client, userKey, LOGIN_RATE_LIMIT_MAX_FAILURES),
      getRateLimitState(client, ipKey, LOGIN_IP_RATE_LIMIT_MAX_FAILURES),
    ]);
    const blockedState = userState.blocked
      ? userState
      : ipState.blocked
        ? ipState
        : null;

    if (blockedState) {
      res.setHeader('Retry-After', String(blockedState.retryAfterSeconds));
      res.setHeader('X-RateLimit-Limit', String(LOGIN_RATE_LIMIT_MAX_FAILURES));
      res.setHeader('X-RateLimit-Remaining', '0');
      return res.status(429).json({
        success: false,
        error: 'Too many login attempts. Please try again later.',
        retryAfterSeconds: blockedState.retryAfterSeconds,
      });
    }

    res.on('finish', () => {
      if (res.statusCode === 200) {
        void clearLoginRateLimit(req, username).catch(error => {
          console.error('Unable to clear Login Rate Limit:', getErrorMessage(error));
        });
        return;
      }
      if (res.statusCode === 400 || res.statusCode === 401) {
        void Promise.all([
          incrementRateLimitFailure(client, userKey),
          incrementRateLimitFailure(client, ipKey),
        ]).catch(error => {
          console.error('Unable to update Login Rate Limit:', getErrorMessage(error));
        });
      }
    });

    res.setHeader('X-RateLimit-Limit', String(LOGIN_RATE_LIMIT_MAX_FAILURES));
    res.setHeader(
      'X-RateLimit-Remaining',
      String(Math.max(0, LOGIN_RATE_LIMIT_MAX_FAILURES - userState.count))
    );
    return next();
  } catch (error) {
    if (getErrorMessage(error) === 'SESSION_STORE_UNAVAILABLE') {
      return res.status(503).json({
        success: false,
        error: 'Security service is temporarily unavailable.',
      });
    }
    return next(error);
  }
}

function getMaskedRequestIp(req) {
  const forwardedFor = cleanText(req.headers['x-forwarded-for']);
  const rawIp = forwardedFor
    ? forwardedFor.split(',')[0].trim()
    : cleanText(req.socket?.remoteAddress);
  return rawIp ? `sha256:${hashAuditValue(rawIp)}` : null;
}

function getAuditDescriptor(req) {
  const method = String(req.method || '').toUpperCase();
  const path = String(req.path || '');

  if (method === 'POST' && path === '/api/auth/login') {
    return {
      action: 'AUTH_LOGIN',
      targetType: 'AUTH_USER',
      targetIdHash: hashAuditValue(req.body?.username),
    };
  }
  if (method === 'POST' && path === '/api/auth/logout') {
    return { action: 'AUTH_LOGOUT', targetType: 'SESSION', targetIdHash: null };
  }
  if (method === 'POST' && path === '/api/auth/change-password') {
    return {
      action: 'AUTH_PASSWORD_CHANGE',
      targetType: 'AUTH_USER',
      targetIdHash: hashAuditValue(req.auth?.username),
    };
  }
  if (method === 'POST' && path === '/api/master-plan/rows') {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
    return rows
      ? { action: 'MASTER_PLAN_BATCH_CREATE', targetType: 'MASTER_PLAN_ROWS', targetIdHash: hashAuditValue(String(rows.length)) }
      : { action: 'MASTER_PLAN_CREATE', targetType: 'MASTER_PLAN_ROW', targetIdHash: null };
  }
  if (method === 'PUT' && /^\/api\/master-plan\/rows\/\d+$/.test(path)) {
    return {
      action: 'MASTER_PLAN_UPDATE',
      targetType: 'MASTER_PLAN_ROW',
      targetIdHash: hashAuditValue(path.split('/').pop()),
    };
  }
  if (method === 'DELETE' && path === '/api/master-plan/rows') {
    const sheetRows = Array.isArray(req.body?.sheetRows) ? req.body.sheetRows : [];
    return { action: 'MASTER_PLAN_BATCH_DELETE', targetType: 'MASTER_PLAN_ROWS', targetIdHash: hashAuditValue(sheetRows.join('|')) };
  }
  if (method === 'DELETE' && /^\/api\/master-plan\/rows\/\d+$/.test(path)) {
    return {
      action: 'MASTER_PLAN_DELETE',
      targetType: 'MASTER_PLAN_ROW',
      targetIdHash: hashAuditValue(path.split('/').pop()),
    };
  }
  if (method === 'POST' && path === '/api/plans/create') {
    return { action: 'PLAN_PERIOD_CREATE', targetType: 'PLAN_PERIOD', targetIdHash: null };
  }
  if (method === 'POST' && path === '/api/plans/daily/batch') {
    const plans = Array.isArray(req.body?.plans) ? req.body.plans : [];
    return { action: 'DAILY_PLAN_BATCH_CREATE', targetType: 'PLAN_BATCH', targetIdHash: hashAuditValue(String(plans.length)) };
  }
  if (method === 'POST' && path === '/api/plans/extra') {
    return { action: 'PLAN_EXTRA_CREATE', targetType: 'PLAN', targetIdHash: null };
  }
  if (method === 'POST' && path === '/api/plans/delete-batch') {
    return { action: 'PLAN_BATCH_DELETE', targetType: 'PLAN_BATCH', targetIdHash: hashAuditValue((req.body?.codeRuns || []).join('|')) };
  }
  if (method === 'DELETE' && /^\/api\/plans\/A\d+$/i.test(path)) {
    return {
      action: 'PLAN_DELETE',
      targetType: 'PLAN',
      targetIdHash: hashAuditValue(path.split('/').pop()),
    };
  }
  if (method === 'PUT' && /^\/api\/plans\/A\d+$/i.test(path)) {
    return {
      action: 'PLAN_UPDATE',
      targetType: 'PLAN',
      targetIdHash: hashAuditValue(path.split('/').pop()),
    };
  }
  if (method === 'POST' && /^\/api\/plans\/A\d+\/stamp$/i.test(path)) {
    return {
      action: 'PLAN_STAMP',
      targetType: 'ACTUAL_STAMP',
      targetIdHash: hashAuditValue(path.split('/')[3]),
    };
  }
  if (method === 'POST' && /^\/api\/plans\/A\d+\/confirm-work-detail$/i.test(path)) {
    return {
      action: 'WORK_DETAIL_CONFIRM',
      targetType: 'PLAN',
      targetIdHash: hashAuditValue(path.split('/')[3]),
    };
  }
  if (method === 'POST' && /^\/api\/plans\/A\d+\/cancel$/i.test(path)) {
    return {
      action: 'PLAN_CANCEL',
      targetType: 'PLAN',
      targetIdHash: hashAuditValue(path.split('/')[3]),
    };
  }
  if (method === 'POST' && /^\/api\/plans\/A\d+\/restore$/i.test(path)) {
    return {
      action: 'PLAN_RESTORE',
      targetType: 'PLAN',
      targetIdHash: hashAuditValue(path.split('/')[3]),
    };
  }
  if (method === 'POST' && path === '/api/gps/dock/evaluate') {
    return {
      action: 'GPS_DOCK_EVALUATE',
      targetType: 'GPS_DWELL',
      targetIdHash: hashAuditValue(req.body?.codeRun || req.body?.gpsId),
    };
  }
  if (method === 'GET' && path === '/api/gps/vehicle-cycle') {
    return {
      action: 'GPS_VEHICLE_CYCLE_READ',
      targetType: 'GPS_VEHICLE_CYCLE',
      targetIdHash: hashAuditValue(req.query?.licensePlate),
    };
  }
  if (method === 'DELETE' && /^\/api\/gps\/dock-status\/A\d+$/i.test(path)) {
    return {
      action: 'GPS_DOCK_RESET',
      targetType: 'GPS_DWELL',
      targetIdHash: hashAuditValue(path.split('/').pop()),
    };
  }
  if (method === 'POST' && path === '/api/trucks/update') {
    return {
      action: 'TRUCK_UPDATE',
      targetType: 'TRUCK',
      targetIdHash: hashAuditValue(req.body?.truckId),
    };
  }
  if (method === 'GET' && path === '/api/admin/sessions') {
    return {
      action: 'ADMIN_SESSION_LIST',
      targetType: 'SESSION',
      targetIdHash: null,
    };
  }
  if (method === 'POST' && path === '/api/admin/sessions/revoke-user') {
    return {
      action: 'ADMIN_SESSION_REVOKE_USER',
      targetType: 'AUTH_USER',
      targetIdHash: hashAuditValue(req.body?.username),
    };
  }
  if (method === 'POST' && path === '/api/admin/sessions/revoke-all') {
    return {
      action: 'ADMIN_SESSION_REVOKE_ALL',
      targetType: 'SESSION',
      targetIdHash: null,
    };
  }
  if (method === 'POST' && path === '/api/suppliers') return { action: 'SUPPLIER_CREATE', targetType: 'SUPPLIER_LOCATION', targetIdHash: hashAuditValue(`${req.body?.row?.supplierCode}|${req.body?.row?.siteId}`) };
  if (method === 'PUT' && /^\/api\/suppliers\/[^/]+\/[^/]+$/.test(path)) return { action: 'SUPPLIER_UPDATE', targetType: 'SUPPLIER_LOCATION', targetIdHash: hashAuditValue(path) };
  if (method === 'DELETE' && /^\/api\/suppliers\/[^/]+\/[^/]+$/.test(path)) return { action: 'SUPPLIER_DEACTIVATE', targetType: 'SUPPLIER_LOCATION', targetIdHash: hashAuditValue(path) };
  if (method === 'POST' && path === '/api/suppliers/import') return { action: 'SUPPLIER_IMPORT', targetType: 'SUPPLIER_LOCATIONS', targetIdHash: hashAuditValue(String(req.body?.rows?.length || 0)) };
  if (method === 'POST' && path === '/api/cache/daily-plan/clear') {
    return {
      action: 'DAILY_PLAN_CACHE_CLEAR',
      targetType: 'DAILY_PLAN_CACHE',
      targetIdHash: hashAuditValue(req.body?.date),
    };
  }
  if (method === 'POST' && path === '/api/cache/clear') {
    return { action: 'CACHE_CLEAR', targetType: 'CACHE', targetIdHash: null };
  }
  return null;
}

function writeAuditLog(event) {
  console.log(JSON.stringify({
    logType: 'ELIVE_AUDIT',
    ...event,
  }));
}

function writeSessionRevocationAudit(req, record) {
  if (!record?.invalidReason || !record?.session) return;

  writeAuditLog({
    requestId: randomUUID(),
    timestamp: new Date().toISOString(),
    actorUsername: record.session.username,
    actorRole: record.session.role,
    method: req.method,
    path: req.path,
    action: 'SESSION_REVOKED',
    targetType: 'SESSION',
    targetIdHash: hashAuditValue(record.session.username),
    reason: record.invalidReason,
    result: 'SUCCESS',
    statusCode: 401,
    durationMs: 0,
    ipHash: getMaskedRequestIp(req),
    userAgentHash: hashAuditValue(req.headers['user-agent']),
  });
}

app.use((req, res, next) => {
  const descriptor = getAuditDescriptor(req);
  if (!descriptor) return next();

  const requestId = randomUUID();
  const startedAt = Date.now();
  res.setHeader('X-Request-ID', requestId);

  res.on('finish', () => {
    const actorUsername = req.auth?.username || (
      descriptor.action === 'AUTH_LOGIN'
        ? cleanText(req.body?.username).toLowerCase() || null
        : null
    );
    const statusCode = Number(res.statusCode || 500);

    writeAuditLog({
      requestId,
      timestamp: new Date().toISOString(),
      actorUsername,
      actorRole: req.auth?.role || null,
      method: req.method,
      path: req.path,
      action: descriptor.action,
      targetType: descriptor.targetType,
      targetIdHash: descriptor.targetIdHash,
      ...(req.auditDetails || {}),
      result: statusCode >= 200 && statusCode < 400 ? 'SUCCESS' : 'FAILURE',
      statusCode,
      durationMs: Math.max(0, Date.now() - startedAt),
      ipHash: getMaskedRequestIp(req),
      userAgentHash: hashAuditValue(req.headers['user-agent']),
    });
  });

  return next();
});

function wait(milliseconds) {
  return new Promise(resolve => {
    setTimeout(resolve, milliseconds);
  });
}

function getErrorMessage(error) {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  return String(error || 'Unknown error');
}

function cleanText(value) {
  return String(value ?? '').trim();
}
function normalizeLicensePlate(value) {
  const source = cleanText(value)
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
    .toUpperCase();
  const match = source.match(/^([0-9A-Zก-๙]{1,4})\s*-?\s*([0-9]{1,4})/u);
  if (match) return `${match[1]}${match[2]}`.replace(/[\s-]/g, '');
  return source
    .split('(')[0]
    .replace(/\s*(?:EXTRA|EX)(?:\s*-.*)?$/i, '')
    .replace(/[\s-]/g, '');
}
function parseBangkokDateTime(value, fieldName) {
  const text = cleanText(value);
  if (!text) throw new Error(`${fieldName} is required.`);
  const isoText = text.includes('T') ? text : text.replace(' ', 'T');
  const normalizedText = /(?:Z|[+-]\d{2}:\d{2})$/.test(isoText)
    ? isoText
    : `${isoText}+07:00`;
  const date = new Date(normalizedText);
  if (Number.isNaN(date.getTime())) throw new Error(`${fieldName} is invalid.`);
  return date;
}
function calculateDistanceMeters(firstLatitude, firstLongitude, secondLatitude, secondLongitude) {
  const earthRadiusMeters = 6371000;
  const toRadians = value => value * Math.PI / 180;
  const latitudeDelta = toRadians(secondLatitude - firstLatitude);
  const longitudeDelta = toRadians(secondLongitude - firstLongitude);
  const firstLatitudeRadians = toRadians(firstLatitude);
  const secondLatitudeRadians = toRadians(secondLatitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(firstLatitudeRadians) * Math.cos(secondLatitudeRadians) *
    Math.sin(longitudeDelta / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.sqrt(haversine));
}
function distancePointToSegmentMeters(point, segmentStart, segmentEnd) {
  const referenceLatitude =
    (Number(point.lat) + Number(segmentStart.lat) + Number(segmentEnd.lat)) / 3;
  const earthRadiusMeters = 6371000;
  const toRadians = value => value * Math.PI / 180;
  const project = coordinate => ({
    x:
      earthRadiusMeters *
      toRadians(Number(coordinate.lng)) *
      Math.cos(toRadians(referenceLatitude)),
    y: earthRadiusMeters * toRadians(Number(coordinate.lat)),
  });

  const projectedPoint = project(point);
  const projectedStart = project(segmentStart);
  const projectedEnd = project(segmentEnd);
  const deltaX = projectedEnd.x - projectedStart.x;
  const deltaY = projectedEnd.y - projectedStart.y;
  const segmentLengthSquared = deltaX * deltaX + deltaY * deltaY;

  if (!Number.isFinite(segmentLengthSquared)) return Number.POSITIVE_INFINITY;
  if (segmentLengthSquared === 0) {
    return Math.hypot(
      projectedPoint.x - projectedStart.x,
      projectedPoint.y - projectedStart.y
    );
  }

  const projectionRatio = Math.max(
    0,
    Math.min(
      1,
      ((projectedPoint.x - projectedStart.x) * deltaX +
        (projectedPoint.y - projectedStart.y) * deltaY) /
        segmentLengthSquared
    )
  );
  const nearestX = projectedStart.x + projectionRatio * deltaX;
  const nearestY = projectedStart.y + projectionRatio * deltaY;
  return Math.hypot(projectedPoint.x - nearestX, projectedPoint.y - nearestY);
}

function getForbiddenRoutePointHit(geometry) {
  const coordinates = Array.isArray(geometry?.coordinates) ? geometry.coordinates : [];
  if (coordinates.length < 2) return null;

  for (const forbiddenPoint of TPCAP_FORBIDDEN_ROUTE_POINTS) {
    for (let index = 1; index < coordinates.length; index += 1) {
      const previous = coordinates[index - 1];
      const current = coordinates[index];
      if (!Array.isArray(previous) || !Array.isArray(current)) continue;

      const distanceMeters = distancePointToSegmentMeters(
        { lat: forbiddenPoint.latitude, lng: forbiddenPoint.longitude },
        { lat: Number(previous[1]), lng: Number(previous[0]) },
        { lat: Number(current[1]), lng: Number(current[0]) }
      );

      if (
        Number.isFinite(distanceMeters) &&
        distanceMeters <= forbiddenPoint.radiusMeters
      ) {
        return {
          forbiddenPointId: forbiddenPoint.id,
          forbiddenPoint: { ...forbiddenPoint },
          routeSegmentIndex: index - 1,
          distanceMeters: Number(distanceMeters.toFixed(2)),
        };
      }
    }
  }

  return null;
}

function getBangkokDateText(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}
function shiftIsoDateText(dateText, dayOffset) {
  const validated = validateDateText(dateText, 'dateText');
  const [year, month, day] = validated.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + Number(dayOffset || 0)));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}
function getDailyPlanRetentionDecision(now = new Date()) {
  const operationDate = getBangkokDateText(now);
  const minuteOfDay = getBangkokMinuteOfDay(now);
  const cutoffDate = shiftIsoDateText(operationDate, -DAILY_PLAN_RETENTION_DAYS);
  return {
    enabled: DAILY_PLAN_RETENTION_ENABLED,
    operationDate,
    cutoffDate,
    retentionDays: DAILY_PLAN_RETENTION_DAYS,
    minuteOfDay,
    scheduledMinutes: DAILY_PLAN_RETENTION_RUN_MINUTES,
    scheduledTime: '20:00',
    eligibleToRun: minuteOfDay >= DAILY_PLAN_RETENTION_RUN_MINUTES,
  };
}
function getDailyPlanRetentionCompletionKey(operationDate) {
  return `${DAILY_PLAN_RETENTION_COMPLETION_KEY_PREFIX}${operationDate}`;
}
function parseSheetDateText(value) {
  const text = cleanText(value);
  if (!text) return '';
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const slashMatch = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashMatch) {
    return `${slashMatch[3]}-${String(Number(slashMatch[2])).padStart(2, '0')}-${String(Number(slashMatch[1])).padStart(2, '0')}`;
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? '' : getBangkokDateText(date);
}
function parsePlanMinutes(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.round((((value * 1440) % 1440) + 1440) % 1440);
  }
  const text = cleanText(value);
  const match = text.match(/^(\d{1,2}):(\d{2})/);
  if (match) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59
      ? hour * 60 + minute
      : null;
  }
  if (text.includes('T')) {
    const date = new Date(text);
    if (!Number.isNaN(date.getTime())) {
      const sheetsTimeValue = date.getUTCFullYear() === 1899 || date.getUTCFullYear() === 1900;
      if (sheetsTimeValue) {
        const bangkokMinutes = date.getUTCHours() * 60 + date.getUTCMinutes() + 7 * 60;
        return bangkokMinutes % (24 * 60);
      }
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Bangkok',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(date);
      const hour = Number(parts.find(part => part.type === 'hour')?.value || 0) % 24;
      const minute = Number(parts.find(part => part.type === 'minute')?.value || 0);
      return hour * 60 + minute;
    }
  }
  return null;
}
function getBangkokMinuteOfDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find(part => part.type === 'hour')?.value || 0) % 24;
  const minute = Number(parts.find(part => part.type === 'minute')?.value || 0);
  return hour * 60 + minute;
}
function getGpsOperationCutoffDate(operationDate) {
  return parseBangkokDateTime(`${operationDate}T18:20:00+07:00`, 'operationCutoff');
}
function getGpsOperationStateTtlSeconds(operationDate, now = new Date()) {
  const cutoffMs = getGpsOperationCutoffDate(operationDate).getTime();
  return Math.max(1, Math.floor((cutoffMs - now.getTime()) / 1000));
}
function getBangkokWeekday(date = new Date()) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Bangkok',
    weekday: 'short',
  }).format(date);
}
function getGpsOperationDecision(date = new Date()) {
  const operationDate = getBangkokDateText(date);
  const minuteOfDay = getBangkokMinuteOfDay(date);
  const weekday = getBangkokWeekday(date);
  const isSunday = weekday === 'Sun';
  const active = !isSunday && minuteOfDay >= GPS_OPERATION_START_MINUTES && minuteOfDay < GPS_OPERATION_END_MINUTES;
  const closeout = !isSunday && minuteOfDay >= GPS_OPERATION_END_MINUTES && minuteOfDay < GPS_CLOSEOUT_END_MINUTES;
  const mode = active ? 'ACTIVE' : closeout ? 'CLOSEOUT' : 'CLOSED';
  const reason = isSunday
    ? 'SUNDAY_CLOSED'
    : minuteOfDay < GPS_OPERATION_START_MINUTES
      ? 'BEFORE_OPERATION_HOURS'
      : minuteOfDay >= GPS_CLOSEOUT_END_MINUTES
        ? 'AFTER_OPERATION_HOURS'
        : null;
  return {
    operationDate, weekday, minuteOfDay, isSunday, active, closeout,
    open: active || closeout, mode, reason,
    startMinutes: GPS_OPERATION_START_MINUTES,
    endMinutes: GPS_OPERATION_END_MINUTES,
    closeoutEndMinutes: GPS_CLOSEOUT_END_MINUTES,
    cutoffMinutes: GPS_CLOSEOUT_END_MINUTES,
    cutoffAt: getGpsOperationCutoffDate(operationDate).toISOString(),
  };
}
function getVehicleCycleKey(licensePlate) {
  const normalizedPlate = normalizeLicensePlate(licensePlate);
  if (!normalizedPlate) throw new Error('licensePlate is required for Vehicle Cycle.');
  return `${GPS_VEHICLE_CYCLE_KEY_PREFIX}${createHash('sha256').update(normalizedPlate).digest('hex')}`;
}
async function readVehicleCycleState(licensePlate) {
  const client = requireRedisClient();
  const raw = await client.get(getVehicleCycleKey(licensePlate));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    await client.del(getVehicleCycleKey(licensePlate));
    return null;
  }
}
async function writeVehicleCycleState(licensePlate, state) {
  const client = requireRedisClient();
  const operationDate = state?.date || getBangkokDateText(new Date());
  await client.set(getVehicleCycleKey(licensePlate), JSON.stringify({
    ...state,
    operationDate,
  }), {
    EX: Math.min(
      GPS_VEHICLE_CYCLE_TTL_SECONDS,
      getGpsOperationStateTtlSeconds(operationDate)
    ),
  });
  return state;
}
function getGpsDailyPlanCacheKey(dateText) {
  return `${GPS_DAILY_PLAN_CACHE_PREFIX}${dateText}`;
}
// V97 phase 1: bounded, independently verified worker plan cache.
// Fresh Actual synchronization remains mandatory; never use display fallback for stamping.
const GPS_WORKER_PLAN_CACHE_ENABLED = process.env.GPS_WORKER_PLAN_CACHE_ENABLED === 'true';
const GPS_WORKER_VERIFIED_PLAN_KEY = 'elive:gps-worker:verified-plan:v97:';
const GPS_WORKER_PLAN_REVISION_KEY = 'elive:gps-worker:plan-revision:v97';
const GPS_WORKER_VERIFIED_PLAN_MAX_AGE_MS = 120000;
const GPS_WORKER_PLAN_MUTATIONS = new Set(['createPlanPeriod','createDailyPlansBatch','createExtraPlan','updatePlan','deletePlansBatch','deletePlan','cancelPlan','restorePlan','deleteExpiredDailyPlans','confirmWorkDetail']);
async function getVerifiedWorkerPlan(date, allowCache) {
  if (!GPS_WORKER_PLAN_CACHE_ENABLED || !allowCache) return getGpsWorkerDailyPlan(date, true);
  const client = requireRedisClient();
  const key = GPS_WORKER_VERIFIED_PLAN_KEY + date;
  const revision = String(await client.get(GPS_WORKER_PLAN_REVISION_KEY) || '0');
  if (await client.exists(APPS_SCRIPT_MUTATION_LOCK_KEY)) throw new Error('GPS_WORKER_PLAN_MUTATION_BUSY');
  const raw = await client.get(key);
  let cached = null;
  try { cached = raw ? JSON.parse(raw) : null; } catch { /* refresh */ }
  const age = Date.now() - Number(cached?.verifiedAtMs);
  if (cached?.date === date && cached.revision === revision && Number.isFinite(age) && age >= 0 && age <= GPS_WORKER_VERIFIED_PLAN_MAX_AGE_MS && Array.isArray(cached.plan) && Array.isArray(cached.plan[0]) && await client.exists(getGpsDailyPlanCacheKey(date))) {
    if (await client.exists(APPS_SCRIPT_MUTATION_LOCK_KEY) || String(await client.get(GPS_WORKER_PLAN_REVISION_KEY) || '0') !== revision) throw new Error('GPS_WORKER_PLAN_CHANGED');
    return { plan: cached.plan, source: 'redis-worker-verified-plan', verifiedAtMs: cached.verifiedAtMs };
  }
  const started = Date.now();
  const fresh = await getGpsWorkerDailyPlan(date, true);
  if (!Array.isArray(fresh.plan) || !Array.isArray(fresh.plan[0])) throw new Error('GPS_WORKER_PLAN_INVALID');
  if (await client.exists(APPS_SCRIPT_MUTATION_LOCK_KEY) || String(await client.get(GPS_WORKER_PLAN_REVISION_KEY) || '0') !== revision) throw new Error('GPS_WORKER_PLAN_CHANGED');
  await client.set(key, JSON.stringify({date, revision, verifiedAtMs: started, plan: fresh.plan}), {EX: 120});
  return fresh;
}
async function getGpsWorkerDailyPlan(dateText, forceRefresh = false) {
  const client = requireRedisClient();
  const cacheKey = getGpsDailyPlanCacheKey(dateText);
  if (!forceRefresh) {
    const cachedText = await client.get(cacheKey);
    if (cachedText) {
      try {
        const cachedPlan = JSON.parse(cachedText);
        if (Array.isArray(cachedPlan)) {
          return { plan: cachedPlan, source: 'redis-daily-plan-cache' };
        }
      } catch {
        await client.del(cacheKey);
      }
    }
  }
  const revision = PLAN_REMARK_WRITE_THROUGH_ENABLED ? String(await client.get(GPS_WORKER_PLAN_REVISION_KEY) || '0') : null;
  const response = await requestAppsScriptGet('getGpsWorkerDailyPlan', { date: dateText });
  const plan = Array.isArray(response?.plan) ? response.plan : [];
  if (revision === null) {
    await client.set(cacheKey, JSON.stringify(plan), { EX: GPS_DAILY_PLAN_CACHE_TTL_SECONDS });
  } else {
    const saved = await client.eval(`
      if redis.call('EXISTS', KEYS[1]) == 1 or (redis.call('GET', KEYS[2]) or '0') ~= ARGV[1] then return 0 end;
      redis.call('SET', KEYS[3], ARGV[2], 'EX', ARGV[3]); return 1;
    `, {keys:[APPS_SCRIPT_MUTATION_LOCK_KEY,GPS_WORKER_PLAN_REVISION_KEY,cacheKey],arguments:[revision,JSON.stringify(plan),String(GPS_DAILY_PLAN_CACHE_TTL_SECONDS)]});
    if (Number(saved) !== 1) throw new Error('GPS_WORKER_PLAN_CHANGED');
  }
  return { plan, source: 'google-apps-script' };
}
async function refreshGpsWorkerDailyPlanCache(dateText) {
  const validatedDate = validateDateText(dateText, 'date');
  const result = await getGpsWorkerDailyPlan(validatedDate, true);
  const rowCount = Math.max(0, result.plan.length - 1);
  console.log(JSON.stringify({
    logType: 'ELIVE_GPS_PLAN_CACHE',
    event: 'DAILY_PLAN_CACHE_REFRESHED',
    date: validatedDate,
    rowCount,
    source: result.source,
    ttlSeconds: GPS_DAILY_PLAN_CACHE_TTL_SECONDS,
  }));
  return { date: validatedDate, rowCount, source: result.source };
}
async function refreshCurrentGpsPlanCacheIfAffected(startDate, endDate = startDate) {
  const today = getBangkokDateText(new Date());
  if (today < startDate || today > endDate) {
    return { refreshed: false, date: today, reason: 'CURRENT_DATE_NOT_AFFECTED' };
  }
  const result = await refreshGpsWorkerDailyPlanCache(today);
  return { refreshed: true, ...result };
}
async function clearGpsWorkerDailyPlanCache(dateText = null) {
  const client = requireRedisClient();
  if (dateText) return await client.del(getGpsDailyPlanCacheKey(dateText));
  let cursor = '0';
  let deletedCount = 0;
  do {
    const result = await client.scan(cursor, { MATCH: `${GPS_DAILY_PLAN_CACHE_PREFIX}*`, COUNT: 100 });
    cursor = String(result.cursor);
    if (result.keys.length) deletedCount += await client.del(result.keys);
  } while (cursor !== '0');
  return deletedCount;
}
// V99: verified Actual cache, independent of display fallback. All POSTs invalidate it.
const GPS_WORKER_ACTUAL_CACHE_ENABLED = GPS_PUSH_WORKER_ENABLED && process.env.GPS_WORKER_ACTUAL_CACHE_ENABLED === 'true';
const GPS_WORKER_ACTUAL_KEY = 'elive:gps-worker:verified-actual:v99';
const GPS_WORKER_ACTUAL_REVISION_KEY = 'elive:gps-worker:actual-revision:v99';
const GPS_WORKER_ACTUAL_MAX_AGE_MS = 120000;
async function getActualRevision(client) {
  return String(await client.get(GPS_WORKER_ACTUAL_REVISION_KEY) || '0');
}
async function readVerifiedActual(client, date) {
  // Atomic read of cache and revision while no mutation is active.
  const raw = await client.eval("if redis.call('EXISTS',KEYS[1]) == 1 then return nil end; local raw=redis.call('GET',KEYS[2]); if not raw then return nil end; local s=cjson.decode(raw); if s.revision ~= (redis.call('GET',KEYS[3]) or '0') then return nil end; return raw", {keys:[APPS_SCRIPT_MUTATION_LOCK_KEY,GPS_WORKER_ACTUAL_KEY,GPS_WORKER_ACTUAL_REVISION_KEY],arguments:[]});
  if (!raw) return null;
  const snapshot = JSON.parse(raw);
  const age = Date.now() - snapshot.verifiedAtMs;
  if (snapshot.date !== date || !Number.isFinite(age) || age < 0 || age > GPS_WORKER_ACTUAL_MAX_AGE_MS || !Array.isArray(snapshot.actual) || !Array.isArray(snapshot.actual[0])) return null;
  return snapshot;
}
async function getVerifiedWorkerRealtime(date, allowCache) {
  if (!GPS_WORKER_ACTUAL_CACHE_ENABLED || !allowCache) return synchronizeGpsWorkerRealtime({requireFresh:true});
  const client = requireRedisClient();
  const cached = await readVerifiedActual(client,date);
  if (cached) return {realtime:{actual:cached.actual,gps:[],cachedAt: new Date(cached.verifiedAtMs).toISOString()},source:'redis-worker-verified-actual',fallbackUsed:false,synchronized:false,verifiedRevision:cached.revision,verifiedAtMs:cached.verifiedAtMs};
  const revision = await getActualRevision(client);
  const started = Date.now();
  const fresh = await synchronizeGpsWorkerRealtime({requireFresh:true});
  if (!fresh.synchronized || fresh.fallbackUsed || !Array.isArray(fresh.realtime?.actual?.[0])) throw new Error('GPS_ACTUAL_FRESH_RESPONSE_UNAVAILABLE');
  const snapshot = {date,revision,verifiedAtMs:started,actual:fresh.realtime.actual};
  const accepted = await client.eval("if redis.call('EXISTS',KEYS[1]) == 1 or (redis.call('GET',KEYS[3]) or '0') ~= ARGV[1] then return 0 end; redis.call('SET',KEYS[2],ARGV[2],'EX',120); return 1", {keys:[APPS_SCRIPT_MUTATION_LOCK_KEY,GPS_WORKER_ACTUAL_KEY,GPS_WORKER_ACTUAL_REVISION_KEY],arguments:[revision,JSON.stringify(snapshot)]});
  if (Number(accepted)!==1) throw new Error('GPS_ACTUAL_CHANGED_DURING_SYNC');
  return {...fresh,verifiedRevision:revision,verifiedAtMs:started};
}
async function assertVerifiedActualCurrent(result, client) {
  if (result.verifiedRevision === undefined) return;
  if (await client.exists(APPS_SCRIPT_MUTATION_LOCK_KEY) || await getActualRevision(client) !== result.verifiedRevision || Date.now()-result.verifiedAtMs > GPS_WORKER_ACTUAL_MAX_AGE_MS) throw new Error('GPS_ACTUAL_REVALIDATION_REQUIRED');
}
// V101: lossless compression of the display/shared realtime cache only.
const GPS_REALTIME_COMPRESSION_ENABLED = process.env.GPS_REALTIME_COMPRESSION_ENABLED === 'true';
const gzipRealtime = promisify(gzip);
const gunzipRealtime = promisify(gunzip);
async function encodeRealtimeSnapshot(snapshot) {
  const json = JSON.stringify(snapshot);
  if (!GPS_REALTIME_COMPRESSION_ENABLED) return json;
  const compressed = 'gz1:' + (await gzipRealtime(Buffer.from(json,'utf8'))).toString('base64');
  return Buffer.byteLength(compressed) < Buffer.byteLength(json) ? compressed : json;
}
async function decodeRealtimeSnapshot(raw) {
  const text = String(raw);
  const json = text.startsWith('gz1:') ? (await gunzipRealtime(Buffer.from(text.slice(4),'base64'),{maxOutputLength:64*1024*1024})).toString('utf8') : text;
  return JSON.parse(json);
}
async function writeGpsWorkerRealtimeSnapshot(realtime) {
  const snapshot = {
    actual: Array.isArray(realtime?.actual) ? realtime.actual : [],
    gps: Array.isArray(realtime?.gps) ? realtime.gps : [],
    cachedAtMs: Date.now(),
    cachedAt: new Date().toISOString(),
  };
  await requireRedisClient().set(
    GPS_REALTIME_CACHE_KEY,
    await encodeRealtimeSnapshot(snapshot),
    { EX: GPS_REALTIME_CACHE_TTL_SECONDS }
  );
  return snapshot;
}
async function readGpsWorkerRealtimeSnapshot(maximumAgeMs = GPS_REALTIME_FALLBACK_MAX_AGE_MS) {
  const client = requireRedisClient();
  const raw = await client.get(GPS_REALTIME_CACHE_KEY);
  if (!raw) return null;
  try {
    const snapshot = await decodeRealtimeSnapshot(raw);
    const ageMs = Date.now() - Number(snapshot.cachedAtMs || 0);
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > maximumAgeMs) return null;
    if (!Array.isArray(snapshot.actual) || !Array.isArray(snapshot.gps)) return null;
    return { ...snapshot, ageMs };
  } catch {
    await client.del(GPS_REALTIME_CACHE_KEY);
    return null;
  }
}
async function renewGpsRealtimeSynchronizerLock(client, lockValue) {
  return Number(await client.eval(
    "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('EXPIRE', KEYS[1], ARGV[2]) else return 0 end",
    {
      keys: [GPS_REALTIME_SYNCHRONIZER_LOCK_KEY],
      arguments: [lockValue, String(GPS_REALTIME_SYNCHRONIZER_LOCK_SECONDS)],
    }
  )) === 1;
}

async function synchronizeGpsWorkerRealtime({ requireFresh = false } = {}) {
  const client = requireRedisClient();
  const deadline = Date.now() + GPS_REALTIME_SYNCHRONIZER_WAIT_MS;
  while (Date.now() < deadline) {
    const lockValue = JSON.stringify({
      token: randomUUID(),
      action: 'getGpsWorkerRealtime',
      startedAt: new Date().toISOString(),
    });
    const acquired = await client.set(
      GPS_REALTIME_SYNCHRONIZER_LOCK_KEY,
      lockValue,
      { NX: true, EX: GPS_REALTIME_SYNCHRONIZER_LOCK_SECONDS }
    );
    if (!acquired) {
      // Worker must not consume display-only snapshots. Wait for ownership instead.
      if (requireFresh) {
        await wait(GPS_REALTIME_SYNCHRONIZER_POLL_MS);
        continue;
      }
      const sharedSnapshot = await readGpsWorkerRealtimeSnapshot(
        GPS_REALTIME_STALE_FALLBACK_MAX_AGE_MS
      );
      if (sharedSnapshot) {
        return {
          realtime: sharedSnapshot,
          source: 'redis-realtime-shared',
          fallbackUsed: sharedSnapshot.ageMs > GPS_REALTIME_FALLBACK_MAX_AGE_MS,
          fallbackAgeMs: sharedSnapshot.ageMs,
          synchronized: false,
        };
      }
      await wait(GPS_REALTIME_SYNCHRONIZER_POLL_MS);
      continue;
    }

    let leaseTimer = null;
    try {
      leaseTimer = setInterval(() => {
        void renewGpsRealtimeSynchronizerLock(client, lockValue)
          .then(renewed => {
            if (!renewed) {
              console.warn(JSON.stringify({
                logType: 'ELIVE_GPS_REALTIME_SYNCHRONIZER',
                event: 'SYNC_LOCK_LEASE_LOST',
              }));
            }
          })
          .catch(error => {
            console.error(JSON.stringify({
              logType: 'ELIVE_GPS_REALTIME_SYNCHRONIZER',
              event: 'SYNC_LOCK_RENEW_FAILED',
              error: getErrorMessage(error),
            }));
          });
      }, GPS_REALTIME_SYNCHRONIZER_LOCK_RENEW_MS);
      leaseTimer.unref?.();

      console.log(JSON.stringify({
        logType: 'ELIVE_GPS_REALTIME_SYNCHRONIZER',
        event: 'SYNC_STARTED',
      }));
      const action = GPS_ACTUAL_ONLY_SYNC_ENABLED ? 'getGpsWorkerActual' : 'getGpsWorkerRealtime';
      const realtime = await requestAppsScriptGet(action);
      if (GPS_ACTUAL_ONLY_SYNC_ENABLED) {
        if (realtime.action !== action || !Array.isArray(realtime.actual?.[0]) || !String(realtime.actual[0][0] || '').trim()) throw new Error('GPS_ACTUAL_ONLY_RESPONSE_INVALID');
        realtime.gps = [GPS_ACTUAL_ONLY_HEADER];
      }
      const snapshot = await writeGpsWorkerRealtimeSnapshot(realtime);
      console.log(JSON.stringify({
        logType: 'ELIVE_GPS_REALTIME_SYNCHRONIZER',
        event: 'SYNC_COMPLETED',
        cachedAt: snapshot.cachedAt,
        syncAction: action,
        actualRows: Math.max(0, snapshot.actual.length - 1),
        gpsRows: Math.max(0, snapshot.gps.length - 1),
      }));
      return {
        realtime: snapshot,
        source: 'google-apps-script-synchronizer',
        fallbackUsed: false,
        fallbackAgeMs: 0,
        synchronized: true,
      };
    } catch (error) {
      if (requireFresh) throw error;
      const fallback = await readGpsWorkerRealtimeSnapshot(
        GPS_REALTIME_STALE_FALLBACK_MAX_AGE_MS
      );
      if (!fallback) {
        console.error(JSON.stringify({
          logType: 'ELIVE_GPS_REALTIME_SYNCHRONIZER',
          event: 'SYNC_FAILED',
          reason: getErrorMessage(error),
          fallbackAvailable: false,
        }));
        throw error;
      }
      console.warn(JSON.stringify({
        logType: 'ELIVE_GPS_REALTIME_SYNCHRONIZER',
        event: 'SYNC_FALLBACK_USED',
        reason: getErrorMessage(error),
        fallbackAgeMs: fallback.ageMs,
        cachedAt: fallback.cachedAt,
      }));
      return {
        realtime: fallback,
        source: 'redis-realtime-fallback',
        fallbackUsed: true,
        fallbackAgeMs: fallback.ageMs,
        synchronized: false,
      };
    } finally {
      if (leaseTimer) clearInterval(leaseTimer);
      const released = await releaseRedisLock(
        client,
        GPS_REALTIME_SYNCHRONIZER_LOCK_KEY,
        lockValue
      ).then(() => true).catch(() => false);
      console.log(JSON.stringify({
        logType: 'ELIVE_GPS_REALTIME_SYNCHRONIZER',
        event: 'SYNC_FINISHED',
        lockReleaseAttempted: true,
        lockReleaseSucceeded: released,
      }));
    }
  }

  if (requireFresh) throw new Error('GPS_FRESH_SYNC_LOCK_WAIT_TIMEOUT');
  const fallback = await readGpsWorkerRealtimeSnapshot(
    GPS_REALTIME_STALE_FALLBACK_MAX_AGE_MS
  );
  if (fallback) {
    console.warn(JSON.stringify({
      logType: 'ELIVE_GPS_REALTIME_SYNCHRONIZER',
      event: 'SYNC_WAIT_TIMEOUT_FALLBACK_USED',
      fallbackAgeMs: fallback.ageMs,
      cachedAt: fallback.cachedAt,
    }));
    return {
      realtime: fallback,
      source: 'redis-realtime-wait-timeout-fallback',
      fallbackUsed: true,
      fallbackAgeMs: fallback.ageMs,
      synchronized: false,
    };
  }
  throw new Error('GPS_REALTIME_SYNCHRONIZER_WAIT_TIMEOUT');
}

async function refreshRealtimeAfterMutation() {
  clearTruckCache();

  // Keep the last confirmed Redis snapshot available while a fresh sync runs.
  // Deleting it here previously left Dashboard requests with no fallback and
  // caused GPS_REALTIME_SYNCHRONIZER_WAIT_TIMEOUT during concurrent Worker sync.
  const synchronized = await synchronizeGpsWorkerRealtime();
  return {
    snapshotRefreshed: synchronized.synchronized === true,
    realtimeSource: synchronized.source,
    refreshedAt: synchronized.realtime?.cachedAt || new Date().toISOString(),
    realtime: synchronized.realtime,
  };
}

function findActualRowByCodeRun(actualRows, codeRun) {
  return (Array.isArray(actualRows) ? actualRows : []).slice(1).find(row => Array.isArray(row) && cleanText(row[0]).toUpperCase() === cleanText(codeRun).toUpperCase()) || null;
}

async function getSharedGpsWorkerRealtime(maximumAgeMs = GPS_REALTIME_STALE_FALLBACK_MAX_AGE_MS) {
  const snapshot = await readGpsWorkerRealtimeSnapshot(maximumAgeMs);
  if (!snapshot) throw new Error('GPS_REALTIME_SNAPSHOT_UNAVAILABLE');
  return {
    realtime: snapshot,
    source: 'redis-realtime-shared',
    fallbackUsed: false,
    fallbackAgeMs: snapshot.ageMs,
    synchronized: false,
  };
}
async function getGpsWorkerCycleData(dateText) {
  const dailyPlanResult = await getGpsWorkerDailyPlan(dateText);
  const realtimeResult = await getSharedGpsWorkerRealtime();
  const realtime = realtimeResult.realtime;
  return {
    data: {
      plan: dailyPlanResult.plan,
      actual: Array.isArray(realtime?.actual) ? realtime.actual : [],
      gps: Array.isArray(realtime?.gps) ? realtime.gps : [],
    },
    planSource: dailyPlanResult.source,
    realtimeSource: realtimeResult.source,
    realtimeFallbackUsed: realtimeResult.fallbackUsed,
    realtimeFallbackAgeMs: realtimeResult.fallbackAgeMs,
    realtimeSynchronized: realtimeResult.synchronized,
  };
}

function isPointInsidePolygon(latitude, longitude, polygon = TPCAP_SITE_POLYGON) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Array.isArray(polygon) || polygon.length < 3) return false;
  let inside = false;
  for (let currentIndex = 0, previousIndex = polygon.length - 1; currentIndex < polygon.length; previousIndex = currentIndex, currentIndex += 1) {
    const current = polygon[currentIndex];
    const previous = polygon[previousIndex];
    const intersects =
      ((current.latitude > latitude) !== (previous.latitude > latitude)) &&
      (longitude <
        ((previous.longitude - current.longitude) * (latitude - current.latitude)) /
          (previous.latitude - current.latitude || Number.EPSILON) +
        current.longitude);
    if (intersects) inside = !inside;
  }
  return inside;
}
function getDistanceToPolygonBoundaryMeters(latitude, longitude, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return Number.POSITIVE_INFINITY;
  let minimumDistanceMeters = Number.POSITIVE_INFINITY;
  for (let index = 0; index < polygon.length; index += 1) {
    const start = polygon[index];
    const end = polygon[(index + 1) % polygon.length];
    const distanceMeters = distancePointToSegmentMeters(
      { lat: latitude, lng: longitude },
      { lat: start.latitude, lng: start.longitude },
      { lat: end.latitude, lng: end.longitude }
    );
    minimumDistanceMeters = Math.min(minimumDistanceMeters, distanceMeters);
  }
  return minimumDistanceMeters;
}
function evaluateGpsGeofence(geofence, latitude, longitude) {
  const centerDistanceMeters = calculateDistanceMeters(
    latitude,
    longitude,
    geofence.latitude,
    geofence.longitude
  );
  if (geofence.detectionMode === 'POLYGON' && Array.isArray(geofence.polygon)) {
    const inside = isPointInsidePolygon(latitude, longitude, geofence.polygon);
    const boundaryDistanceMeters = getDistanceToPolygonBoundaryMeters(
      latitude,
      longitude,
      geofence.polygon
    );
    return {
      ...geofence,
      inside,
      distanceMeters: inside ? 0 : boundaryDistanceMeters,
      boundaryDistanceMeters,
      centerDistanceMeters,
      marginMeters: inside ? boundaryDistanceMeters : -boundaryDistanceMeters,
      decisionShape: 'POLYGON',
    };
  }
  const inside = centerDistanceMeters <= geofence.radiusMeters;
  return {
    ...geofence,
    inside,
    distanceMeters: centerDistanceMeters,
    boundaryDistanceMeters: Math.abs(geofence.radiusMeters - centerDistanceMeters),
    centerDistanceMeters,
    marginMeters: geofence.radiusMeters - centerDistanceMeters,
    decisionShape: 'CIRCLE',
  };
}
function getGpsSiteGroupKey(licensePlate, operationDate) {
  return `${GPS_SITE_GROUP_KEY_PREFIX}${operationDate}:${createHash('sha256').update(normalizeLicensePlate(licensePlate)).digest('hex')}`;
}
async function readGpsSiteGroupState(licensePlate, operationDate) {
  const raw = await requireRedisClient().get(getGpsSiteGroupKey(licensePlate, operationDate));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch {
    await requireRedisClient().del(getGpsSiteGroupKey(licensePlate, operationDate));
    return null;
  }
}
async function writeGpsSiteGroupState(licensePlate, operationDate, state) {
  await requireRedisClient().set(
    getGpsSiteGroupKey(licensePlate, operationDate),
    JSON.stringify({ ...state, operationDate, updatedAt: new Date().toISOString() }),
    { EX: Math.min(GPS_SITE_GROUP_TTL_SECONDS, getGpsOperationStateTtlSeconds(operationDate)) }
  );
  return state;
}
function normalizeGroupCode(value){return cleanText(value).toUpperCase().replace(/\s+/g,'');}
function buildGpsPlanGroups(trips){
 const sorted=[...trips].filter(t=>Number.isFinite(t.planEtaMinutes)).sort(compareTripsByPlanTime), coded=new Map(), fallback=[];
 for(const t of sorted){const c=normalizeGroupCode(t.groupCode);if(!c){fallback.push(t);continue;}const id=`${t.planDate}:${normalizeLicensePlate(t.planLicensePlate)}:${c}`;let g=coded.get(id);if(!g){g={id,groupCode:c,groupingMode:'GROUP_CODE',startMinutes:t.planEtaMinutes,endMinutes:t.planEtaMinutes,routes:[],trips:[]};coded.set(id,g);}g.trips.push(t);g.startMinutes=Math.min(g.startMinutes,t.planEtaMinutes);g.endMinutes=Math.max(g.endMinutes,t.planEtaMinutes);if(t.route&&!g.routes.includes(t.route))g.routes.push(t.route);}
 const timed=[];for(const t of fallback){let g=timed[timed.length-1];if(!g||t.planEtaMinutes>g.startMinutes+GPS_SITE_GROUP_WINDOW_MINUTES){g={id:`${t.planDate}:${normalizeLicensePlate(t.planLicensePlate)}:TIME:${t.planEtaMinutes}`,groupCode:'',groupingMode:'TIME_FALLBACK',startMinutes:t.planEtaMinutes,endMinutes:t.planEtaMinutes,routes:[],trips:[]};timed.push(g);}g.trips.push(t);g.endMinutes=Math.max(g.endMinutes,t.planEtaMinutes);}
 return [...coded.values(),...timed].sort((a,b)=>a.startMinutes-b.startMinutes);
}
function selectRecoverableOutsideSiteGroup(groups){return [...groups].filter(g=>g.trips.some(t=>t.stampEta||t.stampEtd)&&g.trips.some(t=>!t.stampEta&&!t.stampEtd&&!t.noWorkAction)).sort((a,b)=>Math.max(0,...b.trips.map(t=>t.stampEtdTimeMs||0))-Math.max(0,...a.trips.map(t=>t.stampEtdTimeMs||0))||b.startMinutes-a.startMinutes)[0]||null;}
function groupHasEligibleTripForGeofence(group, detectedGeofenceId, nowMinutes) {
  if (!group || !detectedGeofenceId) return false;
  return getEligibleEtaTripsForVehicle(
    group.trips,
    detectedGeofenceId,
    nowMinutes
  ).length > 0;
}
function selectGpsSiteGroup(
  groups,
  detectedGeofenceId,
  closedGroupIds = [],
  nowMinutes = getBangkokMinuteOfDay(new Date())
) {
  const closed = new Set(Array.isArray(closedGroupIds) ? closedGroupIds : []);
  const openGroups = groups
    .filter(group =>
      !closed.has(group.id) &&
      group.trips.some(trip => !trip.stampEta && !trip.stampEtd && !trip.noWorkAction)
    )
    .sort((first, second) => first.startMinutes - second.startMinutes);
  if (!detectedGeofenceId) return openGroups[0] || null;
  return openGroups.find(group =>
    groupHasEligibleTripForGeofence(group, detectedGeofenceId, nowMinutes)
  ) || null;
}

function compareTripsByPlanTime(first, second) {
  const firstDate = cleanText(first.planDate);
  const secondDate = cleanText(second.planDate);
  if (firstDate !== secondDate) return firstDate.localeCompare(secondDate);
  const firstMinutes = first.planEtaMinutes ?? Number.MAX_SAFE_INTEGER;
  const secondMinutes = second.planEtaMinutes ?? Number.MAX_SAFE_INTEGER;
  if (firstMinutes !== secondMinutes) return firstMinutes - secondMinutes;
  return first.codeRun.localeCompare(second.codeRun, undefined, { numeric: true });
}
function findPlanColumnIndex(h,a,f){const n=(h||[]).map(v=>cleanText(v).toLowerCase().replace(/\s+/g,''));for(const x of a){const i=n.indexOf(cleanText(x).toLowerCase().replace(/\s+/g,''));if(i>=0)return i;}return f;}
function getPlanColumnIndexes(rows){const h=Array.isArray(rows?.[0])?rows[0]:[];return {code:findPlanColumnIndex(h,['Code run','CodeRun'],0),date:findPlanColumnIndex(h,['Date'],1),route:findPlanColumnIndex(h,['Route'],2),plate:findPlanColumnIndex(h,['Truck Name','ทะเบียนรถ'],4),drop:findPlanColumnIndex(h,['Doc','Drop Point'],9),eta:findPlanColumnIndex(h,['Plan ETA'],10),remark:findPlanColumnIndex(h,['Remark'],12),group:findPlanColumnIndex(h,['Group Code','GroupCode'],15)};}
function parseActualStampTimeMs(date,value){const m=cleanText(value).match(/^(\d{1,2}):(\d{2})/);if(!m)return null;return parseBangkokDateTime(`${date}T${m[1].padStart(2,'0')}:${m[2]}:00+07:00`,'actualStampTime').getTime();}
function isNoWorkActualState(...values) {
  return values.some(value => {
    const normalized = cleanText(value).normalize('NFKC').toUpperCase().replace(/[\s_-]+/g, '');
    return normalized.includes('NOWORK') || normalized.includes('NODROP') || normalized.includes('ไม่มีงานลง') || normalized.includes('ไม่มีงาน');
  });
}
function buildTripsForPlate(data, licensePlate, dateText) {
  const targetPlate = normalizeLicensePlate(licensePlate);
  const planRows = Array.isArray(data?.plan) ? data.plan : [];
  const actualRows = Array.isArray(data?.actual) ? data.actual : [];
  const c=getPlanColumnIndexes(planRows);
  const actualByCodeRun = new Map();
  for (const row of actualRows.slice(1)) {
    if (!Array.isArray(row)) continue;
    const codeRun = cleanText(row[c.code]).toUpperCase();
    if (codeRun) actualByCodeRun.set(codeRun, row);
  }
  const trips = [];
  for (const row of planRows.slice(1)) {
    if (!Array.isArray(row)) continue;
    const codeRun = cleanText(row[c.code]).toUpperCase();
    const planDate = parseSheetDateText(row[c.date]);
    const planPlate = cleanText(row[c.plate]);
    const remark = cleanText(row[c.remark]).toUpperCase();
    if (!/^A\d+$/.test(codeRun) || remark === 'CANCEL') continue;
    if (normalizeLicensePlate(planPlate) !== targetPlate) continue;
    if (planDate !== dateText) continue;
    const actual = actualByCodeRun.get(codeRun) || [];
    trips.push({
      codeRun,
      route: cleanText(row[c.route]).toUpperCase(),
      planDate,
      planLicensePlate: planPlate,
      dropPoint: cleanText(row[c.drop]).toUpperCase(),
      planEta: cleanText(row[c.eta]),
      planEtaMinutes: parsePlanMinutes(row[c.eta]),
      groupCode: normalizeGroupCode(row[c.group]),
      stampEta: cleanText(actual[4]),
      stampEtd: cleanText(actual[5]),
      stampEtdTimeMs: parseActualStampTimeMs(planDate,actual[5]),
      actionStatus: cleanText(actual[1]),
      performanceStatus: cleanText(actual[2]),
      actionProblem: cleanText(actual[6]),
      noWorkAction: isNoWorkActualState(actual[1], actual[2], actual[6]),
      completed: Boolean(cleanText(actual[5])),
    });
  }
  return trips.sort(compareTripsByPlanTime).map((trip, index, sortedTrips) => ({
    ...trip,
    tripSequence: index + 1,
    tripCount: sortedTrips.length,
  }));
}
function getGeofenceIdForDropPoint(dropPoint) {
  const normalizedDropPoint = cleanText(dropPoint).toUpperCase();
  if (/^R1(?:-|\b)/.test(normalizedDropPoint)) return 'TPCAP-R1';
  if (/^R2(?:-|\b)/.test(normalizedDropPoint)) return 'TPCAP-R2';
  if (/^(?:L1|L2|L3|M1)(?:-|\b)/.test(normalizedDropPoint)) return 'TPCAP-LSP';
  return null;
}
function isPlanAllowedForGpsEtaOperation(planEtaMinutes) {
  return Boolean(Number.isFinite(planEtaMinutes) && planEtaMinutes >= 0 && planEtaMinutes < GPS_OPERATION_CUTOFF_MINUTES);
}
function getEligibleEtaTripsForVehicle(trips, geofenceId, nowMinutes) {
  if (!geofenceId) return [];
  const sortedTrips = [...trips].sort(compareTripsByPlanTime);
  return sortedTrips.filter((trip, tripIndex) => {
    if (
      trip.stampEta ||
      trip.stampEtd ||
      trip.noWorkAction ||
      !Number.isFinite(trip.planEtaMinutes) ||
      !isPlanAllowedForGpsEtaOperation(trip.planEtaMinutes) ||
      nowMinutes < trip.planEtaMinutes - GPS_NEXT_TRIP_EARLY_WINDOW_MINUTES ||
      getGeofenceIdForDropPoint(trip.dropPoint) !== geofenceId
    ) {
      return false;
    }
    const tripGeofenceId = getGeofenceIdForDropPoint(trip.dropPoint);
    const previousSameGeofenceTripUnfinished = sortedTrips
      .slice(0, tripIndex)
      .some(previousTrip =>
        !previousTrip.noWorkAction &&
        getGeofenceIdForDropPoint(previousTrip.dropPoint) === tripGeofenceId &&
        previousTrip.planEtaMinutes <= trip.planEtaMinutes &&
        !previousTrip.stampEtd
      );
    return !previousSameGeofenceTripUnfinished;
  });
}
function findBlockedEtaCandidate(trips, geofenceId, eventMinutes) {
  if (!geofenceId || !Number.isFinite(eventMinutes)) return null;
  const sortedTrips = [...trips].sort(compareTripsByPlanTime);
  for (let tripIndex = 0; tripIndex < sortedTrips.length; tripIndex += 1) {
    const trip = sortedTrips[tripIndex];
    if (
      trip.stampEta ||
      trip.stampEtd ||
      trip.noWorkAction ||
      !Number.isFinite(trip.planEtaMinutes) ||
      !isPlanAllowedForGpsEtaOperation(trip.planEtaMinutes) ||
      eventMinutes < trip.planEtaMinutes - GPS_NEXT_TRIP_EARLY_WINDOW_MINUTES ||
      getGeofenceIdForDropPoint(trip.dropPoint) !== geofenceId
    ) continue;
    const blocker = sortedTrips.slice(0, tripIndex).find(previousTrip =>
      !previousTrip.noWorkAction &&
      getGeofenceIdForDropPoint(previousTrip.dropPoint) === geofenceId &&
      previousTrip.planEtaMinutes <= trip.planEtaMinutes &&
      !previousTrip.stampEtd
    );
    if (blocker) return { candidate: trip, blocker };
  }
  return null;
}
function findGeofenceTransitionEtaCandidate(trips, activeTrip, geofenceId, eventMinutes) {
  if (!activeTrip?.stampEta || activeTrip.stampEtd || !geofenceId || !Number.isFinite(eventMinutes)) return null;
  const activeGeofenceId = getGeofenceIdForDropPoint(activeTrip.dropPoint);
  if (!activeGeofenceId || activeGeofenceId === geofenceId) return null;
  const candidate = [...trips]
    .sort(compareTripsByPlanTime)
    .find(trip =>
      trip.codeRun !== activeTrip.codeRun &&
      !trip.stampEta &&
      !trip.stampEtd &&
      !trip.noWorkAction &&
      Number.isFinite(trip.planEtaMinutes) &&
      isPlanAllowedForGpsEtaOperation(trip.planEtaMinutes) &&
      eventMinutes >= trip.planEtaMinutes - GPS_NEXT_TRIP_EARLY_WINDOW_MINUTES &&
      getGeofenceIdForDropPoint(trip.dropPoint) === geofenceId
    ) || null;
  return candidate ? { candidate, blocker: activeTrip } : null;
}
// A blocked event may only be recovered within the same planned site visit.
function sameGpsPlanGroup(trips, candidate, blocker) {
  if (!candidate || !blocker) return false;
  return buildGpsPlanGroups(trips).some(group =>
    group.trips.some(t => t.codeRun === candidate.codeRun) &&
    group.trips.some(t => t.codeRun === blocker.codeRun));
}
function gpsGroupEventAllowed(group, state, gpsTime) {
  if (!group || !state || state.activeGroupId !== group.id ||
      (state.closedGroupIds || []).includes(group.id)) return false;
  const eventMs = Date.parse(gpsTime);
  const entryMs = Date.parse(state.visitGpsEnteredAt || '');
  const exitMs = Date.parse(state.lastVisitGpsExitAt || '');
  return Number.isFinite(eventMs) && (!Number.isFinite(entryMs) || eventMs >= entryMs) &&
    (!Number.isFinite(exitMs) || eventMs > exitMs);
}
function getGpsBlockedEntryKey(operationDate, licensePlate, geofenceId) {
  const identity = `${operationDate}|${normalizeLicensePlate(licensePlate)}|${cleanText(geofenceId).toUpperCase()}`;
  return `${GPS_BLOCKED_ENTRY_KEY_PREFIX}${createHash('sha256').update(identity).digest('hex')}`;
}
async function storeGpsBlockedEntry(input, geofence, candidate, blocker, blockedReason = 'PREVIOUS_SAME_GEOFENCE_TRIP_UNFINISHED') {
  const operationDate = getBangkokDateText(input.gpsTime);
  // Callers provide candidates from one group only; reject unequal explicit codes defensively.
  if (normalizeGroupCode(candidate.groupCode) !== normalizeGroupCode(blocker.groupCode)) return null;
  const key = getGpsBlockedEntryKey(operationDate, input.licensePlate, geofence.id);
  const existingRaw = await requireRedisClient().get(key);
  let existing = null;
  try { existing = existingRaw ? JSON.parse(existingRaw) : null; } catch { existing = null; }
  const gpsTime = input.gpsTime.toISOString();
  if (existing?.gpsTime && Date.parse(existing.gpsTime) <= Date.parse(gpsTime)) return existing;
  const record = {
    schemaVersion: 1,
    operationDate,
    licensePlate: input.licensePlate,
    normalizedLicensePlate: normalizeLicensePlate(input.licensePlate),
    gpsId: input.gpsId,
    gpsTime,
    receivedAt: input.receivedAt.toISOString(),
    latitude: input.latitude,
    longitude: input.longitude,
    speedKmh: input.speedKmh,
    geofenceId: geofence.id,
    geofenceName: geofence.name,
    candidateCodeRun: candidate.codeRun,
    candidatePlanDate: candidate.planDate,
    candidatePlanEta: candidate.planEta,
    candidateDropPoint: candidate.dropPoint,
    blockerCodeRun: blocker.codeRun,
    blockerPlanEta: blocker.planEta,
    blockedReason,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await requireRedisClient().set(key, JSON.stringify(record), {
    EX: Math.min(GPS_BLOCKED_ENTRY_TTL_SECONDS, getGpsOperationStateTtlSeconds(operationDate)),
  });
  console.warn(JSON.stringify({
    logType: 'ELIVE_GPS_BLOCKED_ENTRY',
    event: 'GPS_BLOCKED_ENTRY_STORED',
    licensePlate: record.licensePlate,
    gpsTime: record.gpsTime,
    geofenceId: record.geofenceId,
    candidateCodeRun: record.candidateCodeRun,
    blockerCodeRun: record.blockerCodeRun,
    reason: record.blockedReason,
  }));
  return record;
}
async function readGpsBlockedEntry(operationDate, licensePlate, geofenceId) {
  if (!operationDate || !licensePlate || !geofenceId) return null;
  const raw = await requireRedisClient().get(
    getGpsBlockedEntryKey(operationDate, licensePlate, geofenceId)
  );
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
async function recoverGpsBlockedEntries(data, operationDate) {
  const client = requireRedisClient();
  let cursor = '0';
  const keys = [];
  do {
    const result = await client.scan(cursor, { MATCH: `${GPS_BLOCKED_ENTRY_KEY_PREFIX}*`, COUNT: 100 });
    cursor = String(result.cursor);
    keys.push(...result.keys);
  } while (cursor !== '0');
  const summary = { inspected: 0, recovered: 0, alreadyFinal: 0, waiting: 0, expired: 0, failed: 0 };
  for (const key of keys) {
    summary.inspected += 1;
    try {
      const raw = await client.get(key);
      if (!raw) continue;
      const record = JSON.parse(raw);
      if (record.operationDate !== operationDate) {
        await client.del(key);
        summary.expired += 1;
        continue;
      }
      const trips = buildTripsForPlate(data, record.licensePlate, operationDate);
      const candidate = trips.find(trip => trip.codeRun === record.candidateCodeRun) || null;
      const blocker = trips.find(trip => trip.codeRun === record.blockerCodeRun) || null;
      if (!candidate || candidate.stampEta || candidate.stampEtd || candidate.noWorkAction) {
        await client.del(key);
        summary.alreadyFinal += 1;
        continue;
      }
      const group = buildGpsPlanGroups(trips).find(g => g.trips.some(t => t.codeRun === candidate.codeRun));
      const siteState = await readGpsSiteGroupState(record.licensePlate, operationDate);
      if (!sameGpsPlanGroup(trips, candidate, blocker) || !gpsGroupEventAllowed(group, siteState, record.gpsTime) ||
          (blocker?.stampEtd && (!Number.isFinite(blocker.stampEtdTimeMs) || Date.parse(record.gpsTime) < blocker.stampEtdTimeMs) && record.blockedReason !== 'ACTIVE_TRIP_LOCK_GEOFENCE_TRANSITION')) {
        await client.del(key);
        summary.expired += 1;
        console.warn(JSON.stringify({logType:'ELIVE_GPS_BLOCKED_ENTRY',event:'GPS_BLOCKED_ENTRY_REJECTED_GROUP_CYCLE',candidateCodeRun:record.candidateCodeRun,blockerCodeRun:record.blockerCodeRun,gpsTime:record.gpsTime}));
        continue;
      }
      const blockerNoWorkConfirmed = Boolean(blocker?.noWorkAction || isNoWorkActualState(blocker?.actionStatus, blocker?.performanceStatus, blocker?.actionProblem));
      const blockerResolved = Boolean(blockerNoWorkConfirmed || blocker?.stampEtd);
      if (!blockerResolved) {
        summary.waiting += 1;
        continue;
      }
      const eventTime = parseBangkokDateTime(record.gpsTime, 'gpsTime');
      const eventMinutes = getBangkokMinuteOfDay(eventTime);
      const eligible = getEligibleEtaTripsForVehicle(trips, record.geofenceId, eventMinutes)
        .find(trip => trip.codeRun === candidate.codeRun);
      if (!eligible) {
        summary.waiting += 1;
        continue;
      }
      const pending = await createPendingGpsStamp('ETA', {
        operationDate,
        codeRun: candidate.codeRun,
        activeCodeRun: candidate.codeRun,
        activePlanDate: candidate.planDate,
        activePlanEta: candidate.planEta,
        activeTripSequence: candidate.tripSequence,
        licensePlate: record.licensePlate,
        planLicensePlate: candidate.planLicensePlate,
        gpsId: record.gpsId,
        gpsTime: record.gpsTime,
        receivedAt: record.receivedAt,
        latitude: record.latitude,
        longitude: record.longitude,
        speedKmh: record.speedKmh,
        geofenceId: record.geofenceId,
        geofenceName: record.geofenceName,
        isInside: true,
        readyForGpsStampEta: true,
        waitingForExit: false,
        noWorkAction: false,
      });
      if (isActivePendingStamp(pending) || ['STAMPED', 'ALREADY_STAMPED'].includes(pending?.status)) {
        await client.del(key);
        summary.recovered += 1;
        console.log(JSON.stringify({
          logType: 'ELIVE_GPS_BLOCKED_ENTRY',
          event: record.blockedReason === 'ACTIVE_TRIP_LOCK_GEOFENCE_TRANSITION'
            ? 'GPS_BLOCKED_ENTRY_RECOVERED_GEOFENCE_TRANSITION'
            : 'GPS_BLOCKED_ENTRY_RECOVERED_NO_WORK',
          licensePlate: record.licensePlate,
          gpsTime: record.gpsTime,
          geofenceId: record.geofenceId,
          candidateCodeRun: candidate.codeRun,
          blockerCodeRun: blocker.codeRun,
          pendingStatus: pending?.status || null,
        }));
      } else {
        summary.waiting += 1;
      }
    } catch (error) {
      summary.failed += 1;
      console.error(JSON.stringify({
        logType: 'ELIVE_GPS_BLOCKED_ENTRY',
        event: 'GPS_BLOCKED_ENTRY_RECOVERY_FAILED',
        keyHash: hashAuditValue(key),
        error: getErrorMessage(error),
      }));
    }
  }
  return summary;
}

function selectGpsEtaArrivalGroup(trips, activeTrip, geofenceId, nowMinutes) {
  const eligibleTrips = getEligibleEtaTripsForVehicle(trips, geofenceId, nowMinutes);
  if (!eligibleTrips.length) return [];
  const primaryTrip = activeTrip
    ? eligibleTrips.find(trip => trip.codeRun === activeTrip.codeRun) || eligibleTrips[0]
    : eligibleTrips[0];
  if (geofenceId !== 'TPCAP-LSP') return [primaryTrip];
  const sharedTrips = getLspSharedVisitTrips(trips, primaryTrip)
    .filter(trip => !trip.stampEta && !trip.stampEtd && !trip.noWorkAction);
  if (sharedTrips.length > 1) {
    console.log(JSON.stringify({ logType:'ELIVE_GPS_STAMP', event:'LSP_SHARED_VISIT_SELECTED', visitId:getLspSharedVisitId(primaryTrip, primaryTrip.planLicensePlate), groupCode:primaryTrip.groupCode, codeRuns:sharedTrips.map(trip=>trip.codeRun), dropPoints:sharedTrips.map(trip=>trip.dropPoint) }));
    return sharedTrips;
  }
  return [primaryTrip];
}

function selectTripForVehicle(trips, nowMinutes, previousCycle = null, detectedGeofenceId = null) {
  const inProgress = trips.filter(trip => trip.stampEta && !trip.stampEtd && !trip.noWorkAction).sort(compareTripsByPlanTime);
  if (inProgress.length) {
    const locked = inProgress.find(trip => trip.codeRun === previousCycle?.activeCodeRun);
    return { activeTrip: locked || inProgress[0], selectionReason: locked ? 'LOCKED_ACTIVE_TRIP' : 'ETA_WITHOUT_ETD', planEtaDifferenceMinutes: null };
  }
  const candidates = getEligibleEtaTripsForVehicle(trips, detectedGeofenceId, nowMinutes);
  const activeTrip = candidates[0] || null;
  return {
    activeTrip,
    selectionReason: activeTrip ? 'EARLIEST_UNSTAMPED_PLAN_IN_OPERATION_DAY' : 'NO_ELIGIBLE_PLAN_IN_OPERATION_DAY',
    planEtaDifferenceMinutes: activeTrip?.planEtaMinutes == null ? null : activeTrip.planEtaMinutes - nowMinutes,
  };
}

function groupHasOpenEtaTrip(group) {
  return Boolean(group?.trips?.some(trip =>
    Boolean(trip.stampEta) &&
    !trip.stampEtd &&
    !trip.noWorkAction
  ));
}
function selectGroupWithOpenEtaTrip(groups, previousActiveCodeRun = null) {
  const candidates = (Array.isArray(groups) ? groups : [])
    .filter(groupHasOpenEtaTrip)
    .sort((first, second) => first.startMinutes - second.startMinutes);
  if (!candidates.length) return null;
  const locked = candidates.find(group =>
    group.trips.some(trip => trip.codeRun === previousActiveCodeRun)
  );
  return locked || candidates[0];
}
async function resolveVehicleTrip(input, isInside, dataOverride = null, detectedGeofenceId = null) {
  const truckResult = dataOverride ? { data: dataOverride, source: 'gps-worker-cycle' } : GPS_ACTUAL_ONLY_SYNC_ENABLED
    ? await getGpsWorkerCycleData(getBangkokDateText(input.gpsTime))
    : await getTruckDataWithCache(false);
  const dateText = getBangkokDateText(input.gpsTime);
  const trips = buildTripsForPlate(truckResult.data, input.licensePlate, dateText);
  const storedCycle = await readVehicleCycleState(input.licensePlate);
  const previousCycle = storedCycle?.date === dateText ? storedCycle : null;
  const nowMinutes = getBangkokMinuteOfDay(input.gpsTime);
  let siteGroupState = await readGpsSiteGroupState(input.licensePlate, dateText);
  const groups = buildGpsPlanGroups(trips);
  const closedGroupIds = Array.isArray(siteGroupState?.closedGroupIds)
    ? siteGroupState.closedGroupIds
    : [];
  let activeGroup = groups.find(group => group.id === siteGroupState?.activeGroupId) || null;
  const openEtaGroup = selectGroupWithOpenEtaTrip(
    groups,
    previousCycle?.activeCodeRun || null
  );
  if (openEtaGroup && openEtaGroup.id !== activeGroup?.id) {
    const previousActiveGroupId = activeGroup?.id || siteGroupState?.activeGroupId || null;
    activeGroup = openEtaGroup;
    siteGroupState = await writeGpsSiteGroupState(input.licensePlate, dateText, {
      ...(siteGroupState || {}),
      operationDate: dateText,
      licensePlate: input.licensePlate,
      normalizedLicensePlate: normalizeLicensePlate(input.licensePlate),
      activeGroupId: openEtaGroup.id,
      activeGroupStartMinutes: openEtaGroup.startMinutes,
      activeGroupEndMinutes: openEtaGroup.endMinutes,
      activeGroupCode: openEtaGroup.groupCode || null,
      activeGroupGroupingMode: openEtaGroup.groupingMode || null,
      activeGroupCodeRuns: openEtaGroup.trips.map(trip => trip.codeRun),
      closedGroupIds: closedGroupIds.filter(id => id !== openEtaGroup.id),
      isInsideSite: isPointInsidePolygon(input.latitude, input.longitude),
      detectedGeofenceId: detectedGeofenceId || null,
      status: 'ACTIVE_GROUP_RECOVERED_FROM_OPEN_ETA',
    });
    console.warn(JSON.stringify({
      logType: 'ELIVE_GPS_SITE_GROUP',
      event: 'ACTIVE_GROUP_RECOVERED_FROM_OPEN_ETA',
      licensePlate: input.licensePlate,
      operationDate: dateText,
      previousActiveGroupId,
      activeGroupId: openEtaGroup.id,
      activeGroupCode: openEtaGroup.groupCode || null,
      activeGroupCodeRuns: openEtaGroup.trips.map(trip => trip.codeRun),
    }));
  }
  const activeGroupMatchesDetectedGeofence = groupHasEligibleTripForGeofence(
    activeGroup,
    detectedGeofenceId,
    nowMinutes
  );
  if (
    isInside &&
    detectedGeofenceId &&
    !activeGroup &&
    !siteGroupState?.activeGroupId &&
    isPointInsidePolygon(input.latitude, input.longitude) &&
    (!siteGroupState?.lastVisitGpsExitAt || input.gpsTime.getTime() > Date.parse(siteGroupState.lastVisitGpsExitAt)) &&
    !activeGroupMatchesDetectedGeofence &&
    !groupHasOpenEtaTrip(activeGroup)
  ) {
    const replacementGroup = selectGpsSiteGroup(
      groups,
      detectedGeofenceId,
      closedGroupIds,
      nowMinutes
    );
    if (replacementGroup && replacementGroup.id !== activeGroup?.id) {
      const previousActiveGroupId = activeGroup?.id || siteGroupState?.activeGroupId || null;
      activeGroup = replacementGroup;
      siteGroupState = await writeGpsSiteGroupState(input.licensePlate, dateText, {
        ...(siteGroupState || {}),
        operationDate: dateText,
        licensePlate: input.licensePlate,
        normalizedLicensePlate: normalizeLicensePlate(input.licensePlate),
        activeGroupId: replacementGroup.id,
        activeGroupStartMinutes: replacementGroup.startMinutes,
        activeGroupEndMinutes: replacementGroup.endMinutes,
        activeGroupCode: replacementGroup.groupCode || null,
        activeGroupGroupingMode: replacementGroup.groupingMode || null,
        activeGroupCodeRuns: replacementGroup.trips.map(trip => trip.codeRun),
        closedGroupIds,
        isInsideSite: true,
        detectedGeofenceId,
        outsideStartedAt: null,
        exitedSiteAt: null,
        status: 'ACTIVE_GROUP_RECOVERED_BY_GEOFENCE',
      });
      console.log(JSON.stringify({
        logType: 'ELIVE_GPS_SITE_GROUP',
        event: 'ACTIVE_GROUP_SWITCHED_TO_MATCHING_GEOFENCE',
        licensePlate: input.licensePlate,
        operationDate: dateText,
        detectedGeofenceId,
        previousActiveGroupId,
        activeGroupId: replacementGroup.id,
        activeGroupCode: replacementGroup.groupCode || null,
        activeGroupCodeRuns: replacementGroup.trips.map(trip => trip.codeRun),
      }));
    }
  }
  const selectableTrips = activeGroup ? activeGroup.trips : [];
  let selected = selectTripForVehicle(selectableTrips, nowMinutes, previousCycle, detectedGeofenceId);
  const completedTrips = trips.filter(trip => trip.completed).sort(compareTripsByPlanTime);
  const latestCompletedTrip = completedTrips.length
    ? completedTrips[completedTrips.length - 1]
    : null;
  let waitingForExit = Boolean(
    previousCycle?.date === dateText && previousCycle?.waitingForExit
  );
  let exitConfirmedAt = previousCycle?.date === dateText
    ? previousCycle?.exitConfirmedAt || null
    : null;
  const completedCodeRunChanged = Boolean(
    latestCompletedTrip &&
    previousCycle?.date === dateText &&
    previousCycle?.lastCompletedCodeRun !== latestCompletedTrip.codeRun
  );
  const completedTripGeofenceId = latestCompletedTrip
    ? getGeofenceIdForDropPoint(latestCompletedTrip.dropPoint)
    : previousCycle?.completedTripGeofenceId || null;
  let exitConfirmationMode = previousCycle?.date === dateText
    ? previousCycle?.exitConfirmationMode || null
    : null;

  if (completedCodeRunChanged && isInside) {
    waitingForExit = true;
    exitConfirmedAt = null;
    exitConfirmationMode = null;
  }

  const movedToDifferentGeofence = Boolean(
    waitingForExit &&
    detectedGeofenceId &&
    completedTripGeofenceId &&
    detectedGeofenceId !== completedTripGeofenceId
  );

  if (waitingForExit && (!isInside || movedToDifferentGeofence)) {
    waitingForExit = false;
    exitConfirmedAt = input.gpsTime.toISOString();
    exitConfirmationMode = movedToDifferentGeofence
      ? 'GEOFENCE_TRANSITION'
      : 'OUTSIDE_ALL_DETECTED_GEOFENCES';
    console.log(JSON.stringify({
      logType: 'ELIVE_GPS_VEHICLE_CYCLE',
      event: 'WAITING_FOR_EXIT_RELEASED',
      licensePlate: input.licensePlate,
      completedCodeRun: latestCompletedTrip?.codeRun || previousCycle?.lastCompletedCodeRun || null,
      completedTripGeofenceId,
      detectedGeofenceId: detectedGeofenceId || null,
      exitConfirmationMode,
      exitConfirmedAt,
    }));
    if (movedToDifferentGeofence) {
      const transitionSelection = selectTripForVehicle(selectableTrips, nowMinutes, null, detectedGeofenceId);
      if (transitionSelection.activeTrip) {
        selected = { ...transitionSelection, selectionReason: 'GEOFENCE_TRANSITION_TO_NEXT_ELIGIBLE_TRIP' };
        console.log(JSON.stringify({ logType: 'ELIVE_GPS_VEHICLE_CYCLE', event: 'NEXT_TRIP_SELECTED_AFTER_GEOFENCE_TRANSITION', licensePlate: input.licensePlate, completedCodeRun: latestCompletedTrip?.codeRun || previousCycle?.lastCompletedCodeRun || null, completedTripGeofenceId, detectedGeofenceId, activeCodeRun: transitionSelection.activeTrip.codeRun, activePlanEta: transitionSelection.activeTrip.planEta, activeDropPoint: transitionSelection.activeTrip.dropPoint, gpsTime: input.gpsTime.toISOString() }));
      } else {
        console.warn(JSON.stringify({ logType: 'ELIVE_GPS_VEHICLE_CYCLE', event: 'NO_ELIGIBLE_TRIP_AFTER_GEOFENCE_TRANSITION', licensePlate: input.licensePlate, completedCodeRun: latestCompletedTrip?.codeRun || previousCycle?.lastCompletedCodeRun || null, completedTripGeofenceId, detectedGeofenceId, gpsTime: input.gpsTime.toISOString() }));
      }
    }
  }
  const activeTrip = waitingForExit ? null : selected.activeTrip;
  const nextPendingTrip = trips
    .filter(trip => !trip.stampEta && !trip.stampEtd && !trip.noWorkAction)
    .sort(compareTripsByPlanTime)[0] || null;
  const state = {
    licensePlate: input.licensePlate,
    normalizedLicensePlate: normalizeLicensePlate(input.licensePlate),
    date: dateText,
    activeCodeRun: activeTrip?.codeRun || null,
    activePlanDate: activeTrip?.planDate || null,
    activePlanEta: activeTrip?.planEta || null,
    activeTripSequence: activeTrip?.tripSequence || null,
    planEtaDifferenceMinutes: selected.planEtaDifferenceMinutes,
    gpsMinuteOfDay: nowMinutes,
    detectedGeofenceId: detectedGeofenceId || null,
    isInsideTpcapSite: isPointInsidePolygon(input.latitude, input.longitude),
    activeSiteGroupId: siteGroupState?.activeGroupId || null,
    activeSiteGroupCodeRuns: siteGroupState?.activeGroupCodeRuns || [],
    siteGroupStatus: siteGroupState?.status || null,
    nextCodeRun: nextPendingTrip?.codeRun || null,
    nextPlanEta: nextPendingTrip?.planEta || null,
    requestedCodeRun: input.codeRun,
    lastCompletedCodeRun: latestCompletedTrip?.codeRun || previousCycle?.lastCompletedCodeRun || null,
    waitingForExit,
    exitConfirmedAt,
    exitConfirmationMode,
    completedTripGeofenceId,
    movedToDifferentGeofence,
    selectionReason: waitingForExit
      ? 'WAITING_FOR_EXIT_AFTER_ETD'
      : selected.selectionReason,
    tripCount: trips.length,
    tripOrdering: 'ONE_EARLIEST_ELIGIBLE_TRIP_PER_GPS_CYCLE',
    updatedAt: new Date().toISOString(),
  };
  await writeVehicleCycleState(input.licensePlate, state);
  return { state, activeTrip, trips, nowMinutes, activeGroupTrips: activeGroup?.trips || [] };
}
function getGpsDwellKey(codeRun, geofenceId = null) {
  const normalizedCodeRun = normalizeCodeRun(codeRun);
  const normalizedGeofenceId = cleanText(geofenceId).toUpperCase();
  return normalizedGeofenceId
    ? `${GPS_DWELL_KEY_PREFIX}${normalizedCodeRun}:${normalizedGeofenceId}`
    : `${GPS_DWELL_KEY_PREFIX}${normalizedCodeRun}`;
}
function getGpsLastProcessedKey(licensePlate) {
  const normalizedPlate = normalizeLicensePlate(licensePlate);
  if (!normalizedPlate) throw new Error('licensePlate is required for GPS processing state.');
  return `${GPS_LAST_PROCESSED_KEY_PREFIX}${createHash('sha256').update(normalizedPlate).digest('hex')}`;
}
async function readGpsLastProcessedState(licensePlate) {
  const client = requireRedisClient();
  const raw = await client.get(getGpsLastProcessedKey(licensePlate));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch {
    await client.del(getGpsLastProcessedKey(licensePlate));
    return null;
  }
}
async function writeGpsLastProcessedState(input, classification = 'PROCESSED') {
  const gpsDate = input.gpsTime instanceof Date ? input.gpsTime : parseBangkokDateTime(input.gpsTime, 'gpsTime');
  const operationDate = getBangkokDateText(gpsDate);
  const state = {
    operationDate,
    licensePlate: input.licensePlate,
    normalizedLicensePlate: normalizeLicensePlate(input.licensePlate),
    gpsId: input.gpsId,
    gpsTime: input.gpsTime instanceof Date ? input.gpsTime.toISOString() : input.gpsTime,
    receivedAt: input.receivedAt instanceof Date ? input.receivedAt.toISOString() : input.receivedAt,
    latitude: input.latitude,
    longitude: input.longitude,
    speedKmh: input.speedKmh ?? input.speed,
    classification,
    processedAt: new Date().toISOString(),
  };
  await requireRedisClient().set(getGpsLastProcessedKey(input.licensePlate), JSON.stringify(state), {
    EX: Math.min(
      GPS_LAST_PROCESSED_TTL_SECONDS,
      getGpsOperationStateTtlSeconds(operationDate)
    ),
  });
  return state;
}
async function classifyGpsInput(input) {
  const previous = await readGpsLastProcessedState(input.licensePlate);
  const currentOperationDate = getBangkokDateText(
    input.gpsTime instanceof Date ? input.gpsTime : parseBangkokDateTime(input.gpsTime, 'gpsTime')
  );
  if (!previous?.gpsTime || previous.operationDate !== currentOperationDate) {
    return { classification: 'FRESH_NEW_OPERATION_DAY', previous };
  }
  const currentTime = input.gpsTime instanceof Date ? input.gpsTime.getTime() : Date.parse(input.gpsTime);
  const previousTime = Date.parse(previous.gpsTime);
  if (!Number.isFinite(currentTime) || !Number.isFinite(previousTime)) return { classification: 'FRESH', previous };
  if (currentTime < previousTime) return { classification: 'OUT_OF_ORDER', previous };
  if (currentTime === previousTime) return { classification: 'DUPLICATE', previous };
  return { classification: 'FRESH', previous };
}
function validateGpsDockPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('GPS dock evaluation payload is required.');
  }
  const codeRun = normalizeCodeRun(body.codeRun);
  const gpsId = cleanText(body.gpsId);
  const licensePlate = cleanText(body.licensePlate);
  const planLicensePlate = cleanText(body.planLicensePlate || body.licensePlate);
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  const speedKmh = Number(body.speedKmh ?? body.speed);
  const gpsStatus = cleanText(body.gpsStatus);
  const providerStationName = cleanText(
    body.providerStationName || body.stationName || body.gpsStationName
  );
  const gpsTime = parseBangkokDateTime(body.gpsTime, 'gpsTime');
  const receivedAt = parseBangkokDateTime(body.receivedAt, 'receivedAt');
  if (!gpsId) throw new Error('gpsId is required.');
  if (!licensePlate) throw new Error('licensePlate is required.');
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) throw new Error('latitude is invalid.');
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw new Error('longitude is invalid.');
  if (!Number.isFinite(speedKmh) || speedKmh < 0 || speedKmh > 300) throw new Error('speed is invalid.');
  return { codeRun, gpsId, licensePlate, planLicensePlate, latitude, longitude, speedKmh, gpsStatus, providerStationName, gpsTime, receivedAt };
}
function evaluateRawGpsCoordinatesAgainstEliveGeofences(latitude, longitude) {
  const evaluations = GPS_GEOFENCES
    .map(geofence => evaluateGpsGeofence(geofence, latitude, longitude))
    .sort((first, second) => {
      if (first.inside !== second.inside) return first.inside ? -1 : 1;
      return first.distanceMeters - second.distanceMeters;
    });
  return {
    evaluations,
    nearest: evaluations[0] || null,
    insideGeofences: evaluations.filter(item => item.inside),
  };
}

function findNearestGpsGeofence(latitude, longitude) {
  return evaluateRawGpsCoordinatesAgainstEliveGeofences(
    latitude,
    longitude
  ).nearest;
}

function findGpsGeofenceById(geofenceId, latitude, longitude) {
  const geofence = GPS_GEOFENCES.find(item => item.id === geofenceId);
  return geofence ? evaluateGpsGeofence(geofence, latitude, longitude) : null;
}

async function readGpsDwellState(codeRun, geofenceId = null) {
  const client = requireRedisClient();
  const rawState = await client.get(getGpsDwellKey(codeRun, geofenceId));
  if (!rawState) return null;
  try {
    return JSON.parse(rawState);
  } catch {
    await client.del(getGpsDwellKey(codeRun, geofenceId));
    return null;
  }
}
async function writeGpsDwellState(codeRun, state, geofenceId = state?.geofenceId) {
  const client = requireRedisClient();
  const operationDate = state?.operationDate ||
    (state?.gpsTime ? getBangkokDateText(parseBangkokDateTime(state.gpsTime, 'gpsTime')) : getBangkokDateText(new Date()));
  await client.set(getGpsDwellKey(codeRun, geofenceId), JSON.stringify({
    ...state,
    operationDate,
  }), {
    EX: Math.min(
      GPS_DWELL_STATE_TTL_SECONDS,
      getGpsOperationStateTtlSeconds(operationDate)
    ),
  });
  return state;
}
function createGpsDockResult(state) {
  const dwellSeconds = Math.max(0, Number(state.dwellSeconds || 0));
  return {
    ...state,
    dwellSeconds,
    dwellMinutes: Number((dwellSeconds / 60).toFixed(2)),
    requiredDwellSeconds: Math.floor(GPS_DWELL_THRESHOLD_MS / 1000),
    remainingDwellSeconds: Math.max(0, Math.floor(GPS_DWELL_THRESHOLD_MS / 1000) - dwellSeconds),
    parkingSpeedThresholdKmh: GPS_PARKING_SPEED_THRESHOLD_KMH,
    gpsStaleThresholdSeconds: Math.floor(GPS_STALE_THRESHOLD_MS / 1000),
  };
}
function normalizeStampType(value) {
  const stampType = cleanText(value).toUpperCase();
  if (stampType !== 'ETA' && stampType !== 'ETD') throw new Error('stampType must be ETA or ETD.');
  return stampType;
}
function findTripByCodeRun(data, codeRun) {
  const normalizedCodeRun = normalizeCodeRun(codeRun);
  const planRows = Array.isArray(data?.plan) ? data.plan : [];
  const actualRows = Array.isArray(data?.actual) ? data.actual : [];
  const planRow = planRows.slice(1).find(row => Array.isArray(row) && cleanText(row[0]).toUpperCase() === normalizedCodeRun);
  if (!planRow) throw new Error(`Plan ${normalizedCodeRun} was not found.`);
  if (cleanText(planRow[12]).toUpperCase() === 'CANCEL') throw new Error(`Plan ${normalizedCodeRun} is cancelled.`);
  const actualRow = actualRows.slice(1).find(row => Array.isArray(row) && cleanText(row[0]).toUpperCase() === normalizedCodeRun) || [];
  const actionProblem = cleanText(actualRow[6]);
  return {
    codeRun: normalizedCodeRun,
    planDate: parseSheetDateText(planRow[1]),
    planLicensePlate: cleanText(planRow[4]),
    dropPoint: cleanText(planRow[9]).toUpperCase(),
    planEta: cleanText(planRow[10]),
    planEtaMinutes: parsePlanMinutes(planRow[10]),
    groupCode: normalizeGroupCode(planRow[15]),
    stampEta: cleanText(actualRow[4]),
    stampEtd: cleanText(actualRow[5]),
    actionStatus: cleanText(actualRow[1]),
    performanceStatus: cleanText(actualRow[2]),
    actionProblem,
    noWorkAction: isNoWorkActualState(actualRow[1], actualRow[2], actionProblem),
  };
}
function getEtaWindowDecision(planDate, planEta, eventTime) {
  const planEtaMinutes = parsePlanMinutes(planEta);
  if (!planDate || planEtaMinutes === null) {
    return { allowed: false, reason: 'PLAN_ETA_UNAVAILABLE' };
  }
  const eventDate = parseBangkokDateTime(eventTime, 'stampTime');
  const eventDateText = getBangkokDateText(eventDate);
  const eventMinutes = getBangkokMinuteOfDay(eventDate);
  if (eventDateText !== planDate) {
    return { allowed: false, reason: 'STAMP_DATE_DOES_NOT_MATCH_PLAN_DATE' };
  }
  const earliestAllowedMinutes = planEtaMinutes - GPS_NEXT_TRIP_EARLY_WINDOW_MINUTES;
  return {
    allowed: eventMinutes >= earliestAllowedMinutes,
    reason: eventMinutes >= earliestAllowedMinutes ? null : 'ETA_BEFORE_PLAN_WINDOW',
    planDate,
    planEta,
    eventMinutes,
    earliestAllowedMinutes,
    earlyWindowMinutes: GPS_NEXT_TRIP_EARLY_WINDOW_MINUTES,
  };
}

function comparePendingStampRecords(first, second) {
  const firstPriority = first?.stampType === 'ETD' ? 0 : 1;
  const secondPriority = second?.stampType === 'ETD' ? 0 : 1;
  if (firstPriority !== secondPriority) return firstPriority - secondPriority;
  const firstGpsTime = Date.parse(first?.gpsTime || '') || Number.MAX_SAFE_INTEGER;
  const secondGpsTime = Date.parse(second?.gpsTime || '') || Number.MAX_SAFE_INTEGER;
  if (firstGpsTime !== secondGpsTime) return firstGpsTime - secondGpsTime;
  const firstCreatedAt = Date.parse(first?.createdAt || '') || Number.MAX_SAFE_INTEGER;
  const secondCreatedAt = Date.parse(second?.createdAt || '') || Number.MAX_SAFE_INTEGER;
  if (firstCreatedAt !== secondCreatedAt) return firstCreatedAt - secondCreatedAt;
  return cleanText(first?.codeRun).localeCompare(cleanText(second?.codeRun), undefined, { numeric: true });
}

async function stampActualData(payload) {
  const result = await requestAppsScriptPost('stampActualData', payload);
  clearTruckCache();
  return result;
}
function isLspFamilyDropPoint(dropPoint) {
  return /^(?:L1|L2|L3|M1)(?:-|\b)/.test(cleanText(dropPoint).toUpperCase());
}
function getLspSharedVisitId(trip, licensePlate) {
  const groupCode = normalizeGroupCode(trip?.groupCode);
  if (!groupCode || !isLspFamilyDropPoint(trip?.dropPoint)) return null;
  if (getGeofenceIdForDropPoint(trip.dropPoint) !== 'TPCAP-LSP') return null;
  const planDate = cleanText(trip?.planDate);
  const normalizedPlate = normalizeLicensePlate(licensePlate || trip?.planLicensePlate);
  if (!planDate || !normalizedPlate) return null;
  return `${planDate}|${normalizedPlate}|${groupCode}|TPCAP-LSP`;
}
function getLspSharedVisitTrips(trips, sourceTrip) {
  const visitId = getLspSharedVisitId(sourceTrip, sourceTrip?.planLicensePlate);
  if (!visitId) return [];
  return (Array.isArray(trips) ? trips : [])
    .filter(trip =>
      getLspSharedVisitId(trip, trip?.planLicensePlate) === visitId &&
      !trip.noWorkAction &&
      !trip.stampEtd
    )
    .sort(compareTripsByPlanTime);
}
function buildGpsEventOwnership(state, codeRun) {
  const normalizedCodeRun = normalizeCodeRun(codeRun);
  const visitId = cleanText(state?.sharedVisitId);
  const allowedCodeRuns = [...new Set(
    (Array.isArray(state?.sharedAllowedCodeRuns) ? state.sharedAllowedCodeRuns : [normalizedCodeRun])
      .map(normalizeCodeRun)
  )];
  return {
    ownershipType: visitId ? 'LSP_SHARED_VISIT' : 'CODE_RUN',
    ownerId: visitId || normalizedCodeRun,
    visitId: visitId || null,
    allowedCodeRuns: visitId ? allowedCodeRuns : [normalizedCodeRun],
  };
}
function getGpsEventUsageIdentity(stampType, state) {
  const normalizedStampType = normalizeStampType(stampType);
  const gpsTime = parseBangkokDateTime(state?.gpsTime, 'gpsTime').toISOString();
  const operationDate = getBangkokDateText(new Date(gpsTime));
  const normalizedLicensePlate = normalizeLicensePlate(state?.licensePlate);
  const gpsId = cleanText(state?.gpsId).toUpperCase();
  const geofence = cleanText(
    state?.geofenceId ||
    state?.geofenceName ||
    state?.lastInsideGeofenceName ||
    state?.geofence
  ).toUpperCase();
  if (!normalizedLicensePlate) throw new Error('licensePlate is required for GPS Event usage.');
  const identity = [
    normalizedStampType,
    operationDate,
    normalizedLicensePlate,
    gpsId,
    gpsTime,
    geofence,
  ].join('|');
  return {
    identity,
    key: `${GPS_EVENT_USAGE_KEY_PREFIX}${createHash('sha256').update(identity).digest('hex')}`,
    stampType: normalizedStampType,
    operationDate,
    normalizedLicensePlate,
    gpsId,
    gpsTime,
    geofence,
  };
}
async function reserveGpsEventForCodeRun(stampType, state, codeRun) {
  const normalizedCodeRun = normalizeCodeRun(codeRun);
  const usage = getGpsEventUsageIdentity(stampType, state);
  const ownership = buildGpsEventOwnership(state, normalizedCodeRun);
  const client = requireRedisClient();
  const now = new Date().toISOString();
  const record = {
    schemaVersion: 2,
    ...usage,
    key: undefined,
    codeRun: normalizedCodeRun,
    ...ownership,
    status: 'RESERVED',
    reservedAt: now,
    updatedAt: now,
  };
  const ttlSeconds = Math.min(GPS_EVENT_USAGE_TTL_SECONDS, getGpsOperationStateTtlSeconds(usage.operationDate));
  const reserved = await client.set(usage.key, JSON.stringify(record), { NX: true, EX: ttlSeconds });
  if (reserved) return { allowed: true, usageKey: usage.key, record, newlyReserved: true };
  const existingRaw = await client.get(usage.key);
  let existing = null;
  try { existing = existingRaw ? JSON.parse(existingRaw) : null; } catch { existing = null; }
  const sameSharedVisit = Boolean(
    ownership.ownershipType === 'LSP_SHARED_VISIT' &&
    existing?.ownershipType === 'LSP_SHARED_VISIT' &&
    existing?.ownerId === ownership.ownerId &&
    Array.isArray(existing?.allowedCodeRuns) &&
    existing.allowedCodeRuns.includes(normalizedCodeRun)
  );
  if (existing?.codeRun === normalizedCodeRun || sameSharedVisit) {
    if (sameSharedVisit && existing?.codeRun !== normalizedCodeRun) {
      console.log(JSON.stringify({ logType:'ELIVE_GPS_STAMP', event:'GPS_EVENT_SHARED_WITHIN_VISIT_GROUP', stampType:usage.stampType, gpsTime:usage.gpsTime, visitId:ownership.visitId, requestedCodeRun:normalizedCodeRun, ownerCodeRun:existing.codeRun }));
    }
    return { allowed: true, usageKey: usage.key, record: existing, newlyReserved: false };
  }
  console.warn(JSON.stringify({ logType:'ELIVE_GPS_STAMP', event:'GPS_EVENT_ALREADY_USED_BY_OTHER_CODE_RUN', stampType:usage.stampType, gpsTime:usage.gpsTime, gpsId:usage.gpsId||null, geofence:usage.geofence||null, requestedCodeRun:normalizedCodeRun, ownerCodeRun:existing?.codeRun||null, ownerStatus:existing?.status||null, requestedOwnerId:ownership.ownerId, existingOwnerId:existing?.ownerId||null }));
  return { allowed:false, usageKey:usage.key, record:existing, newlyReserved:false };
}

async function assertGpsEventReservedForPending(record) {
  if (!record?.gpsEventUsageKey) throw new Error('GPS_EVENT_USAGE_RESERVATION_MISSING');
  const raw = await requireRedisClient().get(record.gpsEventUsageKey);
  if (!raw) throw new Error('GPS_EVENT_USAGE_RESERVATION_EXPIRED');
  let usage;
  try { usage = JSON.parse(raw); } catch { throw new Error('GPS_EVENT_USAGE_RESERVATION_INVALID'); }
  const sameCodeRun = usage.codeRun === record.codeRun;
  const sameSharedVisit = Boolean(
    record.sharedVisitId &&
    usage.ownershipType === 'LSP_SHARED_VISIT' &&
    usage.ownerId === record.sharedVisitId &&
    Array.isArray(usage.allowedCodeRuns) &&
    usage.allowedCodeRuns.includes(record.codeRun)
  );
  if ((!sameCodeRun && !sameSharedVisit) || usage.stampType !== record.stampType) {
    const error = new Error('GPS_EVENT_ALREADY_USED_BY_OTHER_CODE_RUN');
    error.ownerCodeRun = usage.codeRun || null;
    throw error;
  }
  return usage;
}

async function markGpsEventUsageStamped(record, stampResult) {
  if (!record?.gpsEventUsageKey) return null;
  const usage = await assertGpsEventReservedForPending(record);
  const completed = {
    ...usage,
    status: 'STAMPED',
    written: stampResult?.written !== false,
    stampedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await requireRedisClient().set(record.gpsEventUsageKey, JSON.stringify(completed), {
    EX: Math.min(
      GPS_EVENT_USAGE_TTL_SECONDS,
      getGpsOperationStateTtlSeconds(record.operationDate)
    ),
  });
  return completed;
}
function getPendingStampId(stampType, codeRun) {
  return `${normalizeStampType(stampType)}:${normalizeCodeRun(codeRun)}`;
}
function getPendingStampKey(pendingId) {
  return `${GPS_PENDING_STAMP_KEY_PREFIX}${pendingId}`;
}
function getPendingStampLockKey(pendingId) {
  return `${GPS_PENDING_STAMP_LOCK_PREFIX}${pendingId}`;
}
function calculatePendingStampRetryDelayMs(attemptCount) {
  const exponent = Math.max(0, Math.min(10, Number(attemptCount || 1) - 1));
  return Math.min(GPS_PENDING_STAMP_MAX_RETRY_MS, GPS_PENDING_STAMP_BASE_RETRY_MS * (2 ** exponent));
}
function isAppsScriptLockBusyError(error) {
  const message = getErrorMessage(error).toLowerCase();
  return message.includes('stamp_write_lock_busy') || message.includes('lock timeout') || message.includes('holding the lock for too long');
}
function getTerminalPendingStampErrorReason(error) {
  const message = getErrorMessage(error).toUpperCase();
  const terminalReasons = [
    'IS CANCELLED',
    'CANNOT STAMP ETA BECAUSE THIS TRIP ALREADY HAS STAMP ETD',
    'GPS_EVENT_ALREADY_USED_BY_OTHER_CODE_RUN',
    'GPS_EVENT_USAGE_RESERVATION_',
  ];
  return terminalReasons.find(reason => message.includes(reason)) || null;
}
function calculateLockBusyRetryDelayMs(attemptCount) {
  const exponent = Math.max(0, Math.min(4, Number(attemptCount || 1) - 1));
  return Math.min(GPS_PENDING_STAMP_LOCK_BUSY_MAX_RETRY_MS, GPS_PENDING_STAMP_LOCK_BUSY_BASE_RETRY_MS * (2 ** exponent));
}
async function readPendingStamp(pendingId) {
  const raw = await requireRedisClient().get(getPendingStampKey(pendingId));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    await requireRedisClient().multi().del(getPendingStampKey(pendingId)).zRem(GPS_PENDING_STAMP_SCHEDULE_KEY, pendingId).exec();
    return null;
  }
}
function isActivePendingStamp(record) {
  return Boolean(record && ['PENDING', 'PROCESSING', 'RETRY_WAIT'].includes(record.status));
}
async function writePendingStamp(record, scheduleAtMs = null) {
  const client = requireRedisClient();
  const transaction = client.multi().set(getPendingStampKey(record.pendingId), JSON.stringify(record), { EX: GPS_PENDING_STAMP_TTL_SECONDS });
  if (Number.isFinite(scheduleAtMs)) transaction.zAdd(GPS_PENDING_STAMP_SCHEDULE_KEY, [{ score: scheduleAtMs, value: record.pendingId }]);
  else transaction.zRem(GPS_PENDING_STAMP_SCHEDULE_KEY, record.pendingId);
  await transaction.exec();
  return record;
}
function getPendingStampScheduleScore(record, nowMs = Date.now()) {
  if (record?.status === 'RETRY_WAIT') {
    const retryAtMs = Date.parse(record.nextRetryAt || '');
    return Number.isFinite(retryAtMs) ? retryAtMs : nowMs;
  }
  return nowMs;
}

async function repairPendingStampRecord(record, reason = 'ACTIVE_RECORD_REPAIR') {
  if (!isActivePendingStamp(record) || !record?.pendingId) return { repaired: false, record };
  const client = requireRedisClient();
  const nowMs = Date.now();

  if (record.status === 'PROCESSING') {
    const lockExists = Boolean(await client.exists(getPendingStampLockKey(record.pendingId)));
    if (!lockExists) {
      const now = new Date(nowMs).toISOString();
      const pendingRecord = {
        ...record,
        status: 'PENDING',
        retryReason: null,
        nextRetryAt: now,
        updatedAt: now,
      };
      await writePendingStamp(pendingRecord, nowMs);
      console.warn(JSON.stringify({
        logType: 'ELIVE_GPS_STAMP',
        event: 'PENDING_STAMP_PROCESSING_RETURNED_TO_PENDING',
        pendingId: pendingRecord.pendingId,
        codeRun: pendingRecord.codeRun,
        stampType: pendingRecord.stampType,
        reason,
      }));
      return { repaired: true, returnedToPending: true, record: pendingRecord };
    }
    return { repaired: false, record };
  }

  const expectedScore = getPendingStampScheduleScore(record, nowMs);
  const scoreRaw = await client.zScore(GPS_PENDING_STAMP_SCHEDULE_KEY, record.pendingId);
  const score = scoreRaw === null || scoreRaw === undefined ? null : Number(scoreRaw);
  const scoreMissing = score === null || !Number.isFinite(score);
  const scoreIncorrect = record.status === 'RETRY_WAIT'
    ? scoreMissing || Math.abs(score - expectedScore) > 1000
    : scoreMissing;
  if (!scoreIncorrect) return { repaired: false, record };
  await client.zAdd(
    GPS_PENDING_STAMP_SCHEDULE_KEY,
    [{ score: expectedScore, value: record.pendingId }]
  );
  console.warn(JSON.stringify({
    logType: 'ELIVE_GPS_STAMP',
    event: 'PENDING_STAMP_SCHEDULE_REPAIRED',
    pendingId: record.pendingId,
    codeRun: record.codeRun,
    stampType: record.stampType,
    pendingStatus: record.status,
    reason,
  }));
  return { repaired: true, record };
}

async function maintainPendingStampSchedule(force = false) {
  const nowMs = Date.now();
  if (!force && nowMs - lastPendingStampMaintenanceAtMs < GPS_PENDING_STAMP_MAINTENANCE_INTERVAL_MS) {
    return { skipped: true, inspected: 0, repaired: 0, removed: 0 };
  }
  lastPendingStampMaintenanceAtMs = nowMs;
  const client = requireRedisClient();
  const pendingIds = await client.zRange(GPS_PENDING_STAMP_SCHEDULE_KEY, 0, -1);
  let inspected = 0;
  let repaired = 0;
  let removed = 0;
  for (const pendingId of pendingIds) {
    inspected += 1;
    const record = await readPendingStamp(pendingId);
    if (!record || !isActivePendingStamp(record)) {
      await client.zRem(GPS_PENDING_STAMP_SCHEDULE_KEY, pendingId);
      removed += 1;
      continue;
    }
    const result = await repairPendingStampRecord(record, 'SCHEDULE_MAINTENANCE');
    if (result.repaired) repaired += 1;
  }
  const summary = { skipped: false, inspected, repaired, removed };
  if (repaired || removed) {
    console.warn(JSON.stringify({
      logType: 'ELIVE_GPS_STAMP',
      event: 'PENDING_QUEUE_MAINTAINED',
      ...summary,
    }));
  }
  return summary;
}

async function createPendingGpsStamp(stampType, state) {
  const operation = getGpsOperationDecision(new Date());
  const gpsOperationDate = getBangkokDateText(parseBangkokDateTime(state.gpsTime, 'gpsTime'));
  if (!operation.open || gpsOperationDate !== operation.operationDate) {
    console.warn(JSON.stringify({
      logType: 'ELIVE_GPS_STAMP',
      event: 'AUTO_STAMP_SUPPRESSED_OPERATION_CLOSED',
      stampType,
      codeRun: state.activeCodeRun || state.codeRun || null,
      gpsOperationDate,
      currentOperationDate: operation.operationDate,
      cutoffAt: operation.cutoffAt,
    }));
    return {
      status: 'SUPERSEDED',
      queued: false,
      lastError: 'GPS_OPERATION_DAY_CLOSED',
    };
  }
  const normalizedStampType = normalizeStampType(stampType);
  const codeRun = normalizeCodeRun(state.activeCodeRun || state.codeRun);
  const pendingId = getPendingStampId(normalizedStampType, codeRun);
  const gpsEventReservation = await reserveGpsEventForCodeRun(
    normalizedStampType,
    state,
    codeRun
  );
  if (!gpsEventReservation.allowed) {
    return {
      pendingId,
      codeRun,
      stampType: normalizedStampType,
      status: 'SUPERSEDED',
      queued: false,
      lastError: 'GPS_EVENT_ALREADY_USED_BY_OTHER_CODE_RUN',
      ownerCodeRun: gpsEventReservation.record?.codeRun || null,
      gpsEventUsageKeyHash: hashAuditValue(gpsEventReservation.usageKey),
    };
  }
  const now = new Date().toISOString();
  const payload = normalizedStampType === 'ETA'
    ? {
        codeRun,
        stampType: 'ETA',
        stampSource: 'GPS_GEOFENCE_ENTRY',
        stampTime: state.gpsTime,
        stampedBy: 'GPS SYSTEM',
        geofence: state.geofenceName,
        gpsSnapshot: { gpsId: state.gpsId, gpsTime: state.gpsTime, latitude: state.latitude, longitude: state.longitude, speed: state.speedKmh, geofence: state.geofenceName },
      }
    : {
        codeRun,
        stampType: 'ETD',
        stampSource: 'GPS_EXIT',
        stampTime: state.gpsTime,
        stampedBy: 'GPS SYSTEM',
        geofence: state.lastInsideGeofenceName || state.geofenceName,
        exitDetectedAt: state.gpsTime,
        gpsSnapshot: { gpsId: state.gpsId, gpsTime: state.gpsTime, latitude: state.latitude, longitude: state.longitude, speed: state.speedKmh, geofence: state.lastInsideGeofenceName || state.geofenceName },
      };
  const initial = {
    pendingSchemaVersion: 52,
    operationDate: operation.operationDate,
    cutoffAt: operation.cutoffAt,
    pendingId, stampType: normalizedStampType, codeRun,
    licensePlate: state.licensePlate, normalizedLicensePlate: normalizeLicensePlate(state.licensePlate),
    gpsId: state.gpsId,
    gpsTime: state.gpsTime,
    gpsEventUsageKey: gpsEventReservation.usageKey,
    gpsEventUsageKeyHash: hashAuditValue(gpsEventReservation.usageKey),
    gpsEventReservationNew: gpsEventReservation.newlyReserved,
    sharedVisitId: cleanText(state.sharedVisitId) || null,
    sharedAllowedCodeRuns: Array.isArray(state.sharedAllowedCodeRuns) ? state.sharedAllowedCodeRuns : [codeRun],
    selectedPlanEta: state.activePlanEta || null,
    selectedPlanEtaMinutes: parsePlanMinutes(state.activePlanEta),
    geofence: payload.geofence || null,
    payload,
    status: 'PENDING', attemptCount: 0, lastAttemptAt: null, lastError: null,
    nextRetryAt: now, createdAt: now, updatedAt: now, completedAt: null,
  };
  const client = requireRedisClient();
  const pendingKey = getPendingStampKey(pendingId);
  const pendingTtlSeconds = Math.min(
    GPS_PENDING_STAMP_TTL_SECONDS,
    getGpsOperationStateTtlSeconds(operation.operationDate)
  );
  const existing = await readPendingStamp(pendingId);
  if (isActivePendingStamp(existing)) {
    const repair = await repairPendingStampRecord(existing, 'GPS_DETECTION_REOBSERVED');
    if (repair.repaired || repair.returnedToPending) {
      console.warn(JSON.stringify({
        logType: 'ELIVE_GPS_STAMP',
        event: 'PENDING_STAMP_REPAIRED_ON_REOBSERVATION',
        pendingId,
        codeRun,
        stampType: normalizedStampType,
        pendingStatus: repair.record?.status || existing.status,
        scheduleRepaired: repair.repaired === true,
        returnedToPending: repair.returnedToPending === true,
      }));
    }
    return repair.record || existing;
  }
  const recreated = Boolean(existing);
  await client.set(pendingKey, JSON.stringify(initial), { EX: pendingTtlSeconds });
  await client.zAdd(
    GPS_PENDING_STAMP_SCHEDULE_KEY,
    [{ score: Date.now(), value: pendingId }]
  );
  console.log(JSON.stringify({
    logType: 'ELIVE_GPS_STAMP',
    event: recreated ? 'PENDING_STAMP_RECREATED' : 'PENDING_STAMP_CREATED',
    pendingId,
    codeRun,
    stampType: normalizedStampType,
    licensePlate: state.licensePlate,
    gpsTime: state.gpsTime,
    previousStatus: existing?.status || null,
    previousError: existing?.lastError || null,
  }));
  return initial;
}
async function closePendingStamp(record, status, details = {}) {
  const now = new Date().toISOString();
  const completed = { ...record, ...details, status, nextRetryAt: null, updatedAt: now, completedAt: now };
  await writePendingStamp(completed, null);
  return completed;
}
async function processPendingGpsStamp(pendingId) {
  const client = requireRedisClient();
  const lockKey = getPendingStampLockKey(pendingId);
  const lockToken = randomUUID();
  const acquired = await client.set(lockKey, lockToken, { NX: true, EX: GPS_PENDING_STAMP_LOCK_SECONDS });
  if (!acquired) return { status: 'PROCESSING', pendingId };
  try {
    let record = await readPendingStamp(pendingId);
    if (!record) return { status: 'MISSING', pendingId };
    if (['STAMPED', 'ALREADY_STAMPED', 'BLOCKED_NO_WORK', 'SUPERSEDED'].includes(record.status)) return record;
    const operation = getGpsOperationDecision(new Date());
    const pendingOperationDate = record.operationDate || getBangkokDateText(
      parseBangkokDateTime(record.gpsTime, 'gpsTime')
    );
    if (!operation.open || pendingOperationDate !== operation.operationDate) {
      console.warn(JSON.stringify({
        logType: 'ELIVE_GPS_STAMP',
        event: 'PENDING_STAMP_EXPIRED_AT_DAY_BOUNDARY',
        pendingId,
        codeRun: record.codeRun,
        stampType: record.stampType,
        pendingOperationDate,
        currentOperationDate: operation.operationDate,
        cutoffAt: operation.cutoffAt,
      }));
      return await closePendingStamp(record, 'SUPERSEDED', {
        lastError: 'GPS_OPERATION_DAY_CLOSED',
        terminalReason: 'DAY_BOUNDARY_CLEANUP',
      });
    }
    const attemptCount = Number(record.attemptCount || 0) + 1;
    const lastAttemptAt = new Date().toISOString();
    const processingRecoveryAtMs = Date.now() + GPS_PENDING_STAMP_PROCESSING_RECOVERY_MS;
    record = {
      ...record,
      status: 'PROCESSING',
      attemptCount,
      lastAttemptAt,
      lastError: null,
      nextRetryAt: new Date(processingRecoveryAtMs).toISOString(),
      updatedAt: lastAttemptAt,
    };
    await writePendingStamp(record, processingRecoveryAtMs);
    console.log(JSON.stringify({ logType: 'ELIVE_GPS_STAMP', event: 'PENDING_STAMP_CLAIMED', pendingId, attemptCount }));

    const pendingDate = getBangkokDateText(parseBangkokDateTime(record.gpsTime, 'gpsTime'));
    const latestResult = GPS_WORKER_ACTUAL_CACHE_ENABLED
      ? {data:{plan:(await getGpsWorkerDailyPlan(pendingDate,true)).plan,actual:(await synchronizeGpsWorkerRealtime({requireFresh:true})).realtime.actual}}
      : await getGpsWorkerCycleData(pendingDate);
    const latestData = latestResult.data;
    const trip = findTripByCodeRun(latestData, record.codeRun);
    if (trip.noWorkAction) {
      console.log(JSON.stringify({ logType: 'ELIVE_GPS_STAMP', event: 'STAMP_BLOCKED_NO_WORK', pendingId, codeRun: record.codeRun }));
      return await closePendingStamp(record, 'BLOCKED_NO_WORK', { lastError: 'NO_WORK_ACTION' });
    }
    const alreadyStamped = record.stampType === 'ETA' ? Boolean(trip.stampEta) : Boolean(trip.stampEtd);
    if (alreadyStamped) {
      console.log(JSON.stringify({ logType: 'ELIVE_GPS_STAMP', event: 'STAMP_ALREADY_EXISTS', pendingId, codeRun: record.codeRun }));
      return await closePendingStamp(record, 'ALREADY_STAMPED');
    }
    if (record.stampType === 'ETD' && !trip.stampEta) {
      throw new Error('STAMP_ETA_REQUIRED_BEFORE_ETD');
    }
    if (record.stampType === 'ETA') {
      const currentTrips = buildTripsForPlate(latestData, record.licensePlate, pendingDate);
      const currentTrip = currentTrips.find(item => item.codeRun === record.codeRun) || null;
      if (!currentTrip || currentTrip.stampEta || currentTrip.stampEtd || currentTrip.noWorkAction) {
        return await closePendingStamp(record, 'SUPERSEDED', { lastError: currentTrip?.stampEta ? 'DATABASE_ETA_ALREADY_EXISTS' : 'DATABASE_TRIP_NOT_ELIGIBLE' });
      }
      const currentBangkokMinutes = getBangkokMinuteOfDay(parseBangkokDateTime(record.gpsTime, 'gpsTime'));
      const etaValidationTime = record.gpsTime;
      const etaEventWindow = getEtaWindowDecision(
        currentTrip.planDate,
        currentTrip.planEta,
        etaValidationTime
      );
      if (!etaEventWindow.allowed) {
        console.warn(JSON.stringify({
          logType: 'ELIVE_GPS_STAMP',
          event: 'PENDING_ETA_SUPERSEDED_GPS_EVENT_OUTSIDE_PLAN_WINDOW',
          pendingId,
          codeRun: record.codeRun,
          gpsTime: record.gpsTime,
          etaValidationTime,
          planDate: currentTrip.planDate,
          planEta: currentTrip.planEta,
          reason: etaEventWindow.reason,
          earlyWindowMinutes: etaEventWindow.earlyWindowMinutes ?? GPS_NEXT_TRIP_EARLY_WINDOW_MINUTES,
        }));
        return await closePendingStamp(record, 'SUPERSEDED', {
          lastError: etaEventWindow.reason || 'GPS_EVENT_OUTSIDE_PLAN_WINDOW',
          terminalReason: 'GPS_EVENT_TIME_REVALIDATION_FAILED',
        });
      }
      const pendingGeofenceId = GPS_GEOFENCES.find(g => g.name === record.geofence || g.id === record.geofence)?.id || null;
      if (!pendingGeofenceId || getGeofenceIdForDropPoint(currentTrip.dropPoint) !== pendingGeofenceId) {
        return await closePendingStamp(record, 'SUPERSEDED', { lastError: 'PLAN_GEOFENCE_DOES_NOT_MATCH_DETECTED_GEOFENCE' });
      }
      const eligibleTrips = record.sharedVisitId
        ? getLspSharedVisitTrips(currentTrips, currentTrip).filter(item =>
            !item.stampEta && !item.stampEtd && !item.noWorkAction
          )
        : getEligibleEtaTripsForVehicle(
            currentTrips,
            pendingGeofenceId,
            currentBangkokMinutes
          );
      let siteGroupState = await readGpsSiteGroupState(
        record.licensePlate,
        pendingDate
      );
      let activeGroupCodeRuns = Array.isArray(siteGroupState?.activeGroupCodeRuns)
        ? siteGroupState.activeGroupCodeRuns
        : [];
      let eligibleActiveGroupCodeRuns = eligibleTrips
        .filter(item => activeGroupCodeRuns.includes(item.codeRun))
        .map(item => item.codeRun);
      let pendingBelongsToActiveGroup =
        activeGroupCodeRuns.includes(currentTrip.codeRun) &&
        eligibleActiveGroupCodeRuns.includes(currentTrip.codeRun);
      const pendingGroup = buildGpsPlanGroups(currentTrips).find(group => group.trips.some(item => item.codeRun === currentTrip.codeRun));
      pendingBelongsToActiveGroup = pendingBelongsToActiveGroup && gpsGroupEventAllowed(pendingGroup, siteGroupState, record.gpsTime);
      if (!pendingBelongsToActiveGroup) {
        console.warn(JSON.stringify({
          logType: 'ELIVE_GPS_STAMP',
          event: 'PENDING_ETA_SUPERSEDED_OUTSIDE_ACTIVE_GROUP',
          pendingId,
          codeRun: record.codeRun,
          activeGroupId: siteGroupState?.activeGroupId || null,
          activeGroupCodeRuns,
          eligibleActiveGroupCodeRuns,
          queuedPlanEta: currentTrip.planEta,
        }));
        return await closePendingStamp(record, 'SUPERSEDED', {
          lastError: 'NOT_ELIGIBLE_IN_ACTIVE_SITE_GROUP',
          terminalReason: 'SITE_GROUP_REVALIDATION_FAILED',
        });
      }
    }
    if (record.stampType === 'ETA') {
      const finalTrip = findTripByCodeRun(latestData, record.codeRun);
      if (!isPlanAllowedForGpsEtaOperation(finalTrip.planEtaMinutes)) {
        return await closePendingStamp(record, 'SUPERSEDED', {
          lastError: 'PLAN_OUTSIDE_OPERATION_DAY',
          terminalReason: 'FINAL_PRE_SEND_OPERATION_GUARD',
        });
      }
    }
    try {
      await assertGpsEventReservedForPending(record);
    } catch (usageError) {
      console.warn(JSON.stringify({
        logType: 'ELIVE_GPS_STAMP',
        event: 'GPS_EVENT_FINAL_GUARD_BLOCKED',
        pendingId,
        codeRun: record.codeRun,
        stampType: record.stampType,
        gpsTime: record.gpsTime,
        ownerCodeRun: usageError?.ownerCodeRun || null,
        reason: getErrorMessage(usageError),
      }));
      return await closePendingStamp(record, 'SUPERSEDED', {
        lastError: getErrorMessage(usageError),
        terminalReason: 'GPS_EVENT_CROSS_CODE_RUN_GUARD',
      });
    }
    console.log(JSON.stringify({ logType: 'ELIVE_GPS_STAMP', event: 'STAMP_REQUEST_SENT', pendingId, codeRun: record.codeRun, stampType: record.stampType, attemptCount }));
    const response = await stampActualData(record.payload);
    const stampResult = response?.result || response;
    await markGpsEventUsageStamped(record, stampResult);
    const status = stampResult?.written === false ? 'ALREADY_STAMPED' : 'STAMPED';
    console.log(JSON.stringify({ logType: 'ELIVE_GPS_STAMP', event: status === 'STAMPED' ? 'STAMP_CONFIRMED' : 'STAMP_ALREADY_EXISTS', pendingId, codeRun: record.codeRun }));
    return await closePendingStamp(record, status, { result: stampResult });
  } catch (error) {
    const existing = await readPendingStamp(pendingId);
    if (!existing) throw error;
    const terminalReason = getTerminalPendingStampErrorReason(error);
    if (terminalReason) {
      const lastError = getErrorMessage(error);
      console.warn(JSON.stringify({
        logType: 'ELIVE_GPS_STAMP',
        event: 'PENDING_STAMP_SUPERSEDED_TERMINAL_ERROR',
        pendingId,
        codeRun: existing.codeRun,
        stampType: existing.stampType,
        terminalReason,
        lastError,
      }));
      return await closePendingStamp(existing, 'SUPERSEDED', {
        lastError,
        retryReason: 'TERMINAL_VALIDATION_ERROR',
        terminalReason,
      });
    }
    const lockBusy = isAppsScriptLockBusyError(error);
    const delayMs = lockBusy ? calculateLockBusyRetryDelayMs(existing.attemptCount) : calculatePendingStampRetryDelayMs(existing.attemptCount);
    const nextRetryMs = Date.now() + delayMs;
    const retryRecord = { ...existing, status: 'RETRY_WAIT', lastError: getErrorMessage(error), retryReason: lockBusy ? 'APPS_SCRIPT_LOCK_BUSY' : 'TRANSIENT_ERROR', nextRetryAt: new Date(nextRetryMs).toISOString(), updatedAt: new Date().toISOString() };
    await writePendingStamp(retryRecord, nextRetryMs);
    if (lockBusy) {
      await requireRedisClient().set(GPS_PENDING_STAMP_LOCK_COOLDOWN_KEY, JSON.stringify({ pendingId, startedAt: new Date().toISOString() }), { EX: GPS_PENDING_STAMP_LOCK_COOLDOWN_SECONDS });
    }
    console.error(JSON.stringify({ logType: 'ELIVE_GPS_STAMP', event: lockBusy ? 'STAMP_LOCK_BUSY_COOLDOWN' : 'STAMP_RETRY_SCHEDULED', pendingId, attemptCount: retryRecord.attemptCount, lastError: retryRecord.lastError, nextRetryAt: retryRecord.nextRetryAt }));
    return retryRecord;
  } finally {
    await client.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end", { keys: [lockKey], arguments: [lockToken] }).catch(() => {});
  }
}
async function processDuePendingGpsStamps() {
  const client = requireRedisClient();
  const maintenance = await maintainPendingStampSchedule();
  if (await client.exists(GPS_PENDING_STAMP_LOCK_COOLDOWN_KEY)) {
    return { due: 0, processed: 0, stamped: 0, alreadyStamped: 0, blockedNoWork: 0, superseded: 0, retryWait: 0, skipped: true, reason: 'APPS_SCRIPT_LOCK_COOLDOWN', maintenance };
  }
  const candidateLimit = Math.max(GPS_PENDING_STAMP_BATCH_SIZE * 20, 20);
  const candidateIds = await client.zRangeByScore(
    GPS_PENDING_STAMP_SCHEDULE_KEY,
    0,
    Date.now(),
    { LIMIT: { offset: 0, count: candidateLimit } }
  );
  const records = (await Promise.all(candidateIds.map(readPendingStamp)))
    .filter(Boolean)
    .sort(comparePendingStampRecords);
  const selectedRecords = records.slice(0, GPS_PENDING_STAMP_BATCH_SIZE);
  const pendingIds = selectedRecords.map(record => record.pendingId);
  const dueEtd = records.filter(record => record.stampType === 'ETD').length;
  const dueEta = records.length - dueEtd;
  const selectedEtd = selectedRecords.filter(record => record.stampType === 'ETD').length;
  const selectedEta = selectedRecords.length - selectedEtd;
  if (records.length > 0) {
    console.log(JSON.stringify({
      logType: 'ELIVE_GPS_STAMP',
      event: 'PENDING_QUEUE_SORTED',
      candidateCount: records.length,
      dueEtd,
      dueEta,
      selectedEtd,
      selectedEta,
      selectedPendingIds: pendingIds,
      order: 'ETD_FIRST_THEN_GPS_TIME_THEN_CREATED_AT_THEN_CODE_RUN',
    }));
  }
  const summary = { due: records.length, dueEtd, dueEta, selected: pendingIds.length, selectedEtd, selectedEta, processed: 0, stamped: 0, stampedEtd: 0, stampedEta: 0, alreadyStamped: 0, blockedNoWork: 0, superseded: 0, retryWait: 0, stoppedOnLockBusy: false, maintenance };
  for (let index = 0; index < pendingIds.length; index += 1) {
    if (gpsWorkerStopping) break;
    const result = await processPendingGpsStamp(pendingIds[index]);
    summary.processed += 1;
    if (result?.status === 'STAMPED') {
      summary.stamped += 1;
      if (selectedRecords[index]?.stampType === 'ETD') summary.stampedEtd += 1;
      else summary.stampedEta += 1;
    }
    if (result?.status === 'ALREADY_STAMPED') summary.alreadyStamped += 1;
    if (result?.status === 'BLOCKED_NO_WORK') summary.blockedNoWork += 1;
    if (result?.status === 'SUPERSEDED') summary.superseded += 1;
    if (result?.status === 'RETRY_WAIT') summary.retryWait += 1;
    if (result?.retryReason === 'APPS_SCRIPT_LOCK_BUSY') { summary.stoppedOnLockBusy = true; break; }
    if (index < pendingIds.length - 1) await wait(GPS_PENDING_STAMP_SPACING_MS);
  }
  return summary;
}

async function executeGpsAutoStampEta(state) {
  if (state?.noWorkAction) return { status: 'BLOCKED_NO_WORK', reason: 'NO_WORK_ACTION' };
  if (!GPS_AUTO_STAMP_ETA_ENABLED || !state?.readyForGpsStampEta || !state?.isInside) return null;
  if (state.waitingForExit || !state.activeCodeRun || state.activeCodeRun !== state.codeRun) return null;
  const pending = await createPendingGpsStamp('ETA', state);
  return { ...pending, queued: isActivePendingStamp(pending) };
}
async function executeGpsAutoStampEtaBatch(state, trips) {
  if (!GPS_AUTO_STAMP_ETA_ENABLED || !state?.isInside || state.waitingForExit) return [];
  const selectedTrips = [...trips].sort(compareTripsByPlanTime);
  if (!selectedTrips.length) return [];
  const sharedVisitId = selectedTrips.length > 1
    ? getLspSharedVisitId(selectedTrips[0], selectedTrips[0].planLicensePlate)
    : null;
  const sharedAllowedCodeRuns = selectedTrips.map(trip => trip.codeRun);
  if (sharedVisitId) {
    console.log(JSON.stringify({ logType:'ELIVE_GPS_STAMP', event:'LSP_SHARED_ETA_BATCH_QUEUED', visitId:sharedVisitId, codeRuns:sharedAllowedCodeRuns, gpsTime:state.gpsTime, geofenceId:state.geofenceId }));
  }
  const results = [];
  for (const trip of selectedTrips) {
    const tripState = { ...state, codeRun:trip.codeRun, activeCodeRun:trip.codeRun, activePlanDate:trip.planDate, activePlanEta:trip.planEta, activeTripSequence:trip.tripSequence, planLicensePlate:trip.planLicensePlate, noWorkAction:trip.noWorkAction===true, etaActualMissing:!trip.stampEta, readyForGpsStampEta:!trip.stampEta, sharedVisitId, sharedAllowedCodeRuns };
    const result = await executeGpsAutoStampEta(tripState);
    results.push({ codeRun:trip.codeRun, dropPoint:trip.dropPoint, geofenceId:state.geofenceId, sharedVisitId, result });
  }
  return results;
}

async function executeGpsAutoStampEtd(state, activeTrip) {
  if (state?.noWorkAction || activeTrip?.noWorkAction) return { status:'BLOCKED_NO_WORK', reason:'NO_WORK_ACTION' };
  const recovery = state?.etdDetectionMode === 'ETA_OPEN_TRIP_OUTSIDE_RECONCILIATION';
  if (!(GPS_AUTO_STAMP_ETD_ENABLED || (GPS_ETD_RECONCILIATION_ENABLED && recovery)) || !state?.readyForGpsStampEtd) return null;
  if (!activeTrip?.stampEta || activeTrip?.stampEtd || state.isInside) return null;
  if (!state.isCurrentGpsOperationDate) return null;
  if (!state.wasInsideBeforeExit && !recovery) return null;
  if (!state.activeCodeRun || state.activeCodeRun !== state.codeRun) return null;
  console.log(JSON.stringify({logType:'ELIVE_GPS_STAMP',event:recovery?'ETD_RECONCILIATION_OUTSIDE_DETECTED':'ETD_EXIT_DETECTED',codeRun:state.activeCodeRun,licensePlate:state.licensePlate,gpsTime:state.gpsTime,targetGeofenceId:state.targetGeofenceId,distanceMeters:state.distanceMeters,radiusMeters:state.radiusMeters,detectionMode:state.etdDetectionMode}));
  const pending=await createPendingGpsStamp('ETD',state);
  return { ...pending, queued: isActivePendingStamp(pending), detectionMode: state.etdDetectionMode };
}

async function executeGpsAutoStampEtdBatch(state, activeTrip, trips) {
  if (!state?.readyForGpsStampEtd || !activeTrip) return [];
  const sharedTrips = getLspSharedVisitTrips(trips, activeTrip).filter(trip => trip.stampEta && !trip.stampEtd && !trip.noWorkAction);
  const selectedTrips = sharedTrips.length > 1 ? sharedTrips : [activeTrip];
  const sharedVisitId = selectedTrips.length > 1 ? getLspSharedVisitId(activeTrip, activeTrip.planLicensePlate) : null;
  const sharedAllowedCodeRuns = selectedTrips.map(trip => trip.codeRun);
  if (sharedVisitId) console.log(JSON.stringify({ logType:'ELIVE_GPS_STAMP', event:'LSP_SHARED_ETD_BATCH_QUEUED', visitId:sharedVisitId, codeRuns:sharedAllowedCodeRuns, gpsTime:state.gpsTime }));
  const results=[];
  for (const trip of selectedTrips) {
    const tripState={...state,codeRun:trip.codeRun,activeCodeRun:trip.codeRun,activePlanDate:trip.planDate,activePlanEta:trip.planEta,activeTripSequence:trip.tripSequence,planLicensePlate:trip.planLicensePlate,noWorkAction:trip.noWorkAction===true,sharedVisitId,sharedAllowedCodeRuns};
    results.push({codeRun:trip.codeRun,dropPoint:trip.dropPoint,sharedVisitId,result:await executeGpsAutoStampEtd(tripState,trip)});
  }
  return results;
}
function isLspDropPoint(dropPoint) {
  return /^(?:L1|L2|L3|M1)(?:-|\b)/.test(cleanText(dropPoint).toUpperCase());
}
function isRDockDropPoint(dropPoint) {
  return /^(?:R1|R2)(?:-|\b)/.test(cleanText(dropPoint).toUpperCase());
}
function updateLocalNoWorkActual(data, codeRun, actionProblem) {
  const row = (Array.isArray(data?.actual) ? data.actual : [])
    .slice(1)
    .find(item => Array.isArray(item) && cleanText(item[0]).toUpperCase() === codeRun);
  if (row) row[6] = actionProblem;
}
async function reconcileSkippedRDockAfterLsp(input, data, noWorkCollector = null) {
  if (!GPS_R_DOCK_NO_WORK_ENABLED) return [];
  const operationDate = getBangkokDateText(input.gpsTime);
  const trips = buildTripsForPlate(data, input.licensePlate, operationDate).sort(compareTripsByPlanTime);
  const groups = buildGpsPlanGroups(trips);
  const detected = findNearestGpsGeofence(input.latitude, input.longitude);
  const detectedGeofenceId = detected.inside ? detected.id : null;
  const isInsideSite = isPointInsidePolygon(input.latitude, input.longitude);
  const nowIso = new Date().toISOString();
  const currentTimeMs = Date.now();
  const previousState = await readGpsSiteGroupState(input.licensePlate, operationDate);
  const closedGroupIds = Array.isArray(previousState?.closedGroupIds) ? previousState.closedGroupIds : [];
  let activeGroup = groups.find(group => group.id === previousState?.activeGroupId) || null;
  let state = {
    operationDate,
    licensePlate: input.licensePlate,
    normalizedLicensePlate: normalizeLicensePlate(input.licensePlate),
    activeGroupId: activeGroup?.id || null,
    activeGroupStartMinutes: activeGroup?.startMinutes ?? null,
    activeGroupEndMinutes: activeGroup?.endMinutes ?? null,
    activeGroupCodeRuns: activeGroup?.trips.map(trip => trip.codeRun) || [],
    closedGroupIds,
    isInsideSite,
    enteredSiteAt: previousState?.enteredSiteAt || null,
    visitGpsEnteredAt: previousState?.visitGpsEnteredAt || null,
    lastVisitGpsExitAt: previousState?.lastVisitGpsExitAt || null,
    outsideStartedAt: previousState?.outsideStartedAt || null,
    exitedSiteAt: previousState?.exitedSiteAt || null,
    status: previousState?.status || 'WAITING_FOR_SITE_ENTRY',
    detectedGeofenceId,
  };

  if(!isInsideSite&&!activeGroup){activeGroup=selectRecoverableOutsideSiteGroup(groups);if(activeGroup){state={...state,activeGroupId:activeGroup.id,activeGroupStartMinutes:activeGroup.startMinutes,activeGroupEndMinutes:activeGroup.endMinutes,activeGroupCodeRuns:activeGroup.trips.map(t=>t.codeRun),status:'RECOVERED_OUTSIDE_SITE_GROUP'};console.warn(JSON.stringify({logType:'ELIVE_GPS_SITE_GROUP',event:'TPCAP_SITE_GROUP_RECOVERED_FROM_ACTUAL_WHILE_OUTSIDE',licensePlate:input.licensePlate,operationDate,groupId:activeGroup.id,groupCode:activeGroup.groupCode||null,groupCodeRuns:activeGroup.trips.map(t=>t.codeRun)}));}}
  if (isInsideSite) {
    if (!activeGroup && state.lastVisitGpsExitAt && input.gpsTime.getTime() <= Date.parse(state.lastVisitGpsExitAt)) return [];
    if (!activeGroup || closedGroupIds.includes(activeGroup.id)) {
      activeGroup = selectGpsSiteGroup(
        groups,
        detectedGeofenceId,
        closedGroupIds,
        getBangkokMinuteOfDay(input.gpsTime)
      );
    }
    state = {
      ...state,
      activeGroupId: activeGroup?.id || null,
      activeGroupStartMinutes: activeGroup?.startMinutes ?? null,
      activeGroupEndMinutes: activeGroup?.endMinutes ?? null,
      activeGroupCodeRuns: activeGroup?.trips.map(trip => trip.codeRun) || [],
      enteredSiteAt: previousState?.enteredSiteAt || nowIso,
      visitGpsEnteredAt: previousState?.activeGroupId ? (previousState.visitGpsEnteredAt || null) : input.gpsTime.toISOString(),
      outsideStartedAt: null,
      exitedSiteAt: null,
      status: activeGroup ? 'ACTIVE_INSIDE_SITE' : 'INSIDE_SITE_NO_OPEN_GROUP',
      isInsideSite: true,
      detectedGeofenceId,
    };
    await writeGpsSiteGroupState(input.licensePlate, operationDate, state);
    return [];
  }

  if (!activeGroup || previousState?.status === 'GROUP_CLOSED') {
    state = { ...state, isInsideSite: false, status: 'OUTSIDE_SITE', detectedGeofenceId: null };
    await writeGpsSiteGroupState(input.licensePlate, operationDate, state);
    return [];
  }

  const latestCompletedEtdMs=Math.max(0,...activeGroup.trips.map(t=>Number(t.stampEtdTimeMs||0)));
  const outsideStartedAt=previousState?.outsideStartedAt||new Date(latestCompletedEtdMs||currentTimeMs).toISOString();
  const outsideDurationMs=Math.max(0,currentTimeMs-Date.parse(outsideStartedAt));
  if (outsideDurationMs < GPS_SITE_EXIT_CONFIRM_MS) {
    state = {
      ...state,
      isInsideSite: false,
      outsideStartedAt,
      status: 'SITE_EXIT_CONFIRMING',
      detectedGeofenceId: null,
      outsideConfirmRemainingSeconds: Math.ceil((GPS_SITE_EXIT_CONFIRM_MS - outsideDurationMs) / 1000),
    };
    await writeGpsSiteGroupState(input.licensePlate, operationDate, state);
    return [];
  }

  const groupHasStartedWork = activeGroup.trips.some(
    trip => Boolean(trip.stampEta || trip.stampEtd)
  );
  const groupAllFinal = activeGroup.trips.every(
    trip => Boolean(trip.stampEtd || trip.noWorkAction)
  );

  if (!groupHasStartedWork) {
    state = {
      ...state,
      isInsideSite: false,
      status: 'WAITING_FOR_GROUP_STAMP_CONFIRMATION',
      outsideStartedAt,
      exitedSiteAt: null,
      groupHasStartedWork: false,
      detectedGeofenceId: null,
    };
    await writeGpsSiteGroupState(input.licensePlate, operationDate, state);
    console.warn(JSON.stringify({
      logType: 'ELIVE_GPS_SITE_GROUP',
      event: 'TPCAP_SITE_GROUP_WAITING_FOR_STAMP_CONFIRMATION',
      licensePlate: input.licensePlate,
      operationDate,
      groupId: activeGroup.id,
      groupCodeRuns: activeGroup.trips.map(trip => trip.codeRun),
      outsideDurationMs,
    }));
    return [];
  }

  if (groupAllFinal) {
    const nextClosedGroupIds = [...new Set([...closedGroupIds, activeGroup.id])];
    state = {
      ...state,
      isInsideSite: false,
      status: 'GROUP_CLOSED',
      lastVisitGpsExitAt: input.gpsTime.toISOString(),
      visitGpsEnteredAt: null,
      exitedSiteAt: nowIso,
      outsideStartedAt,
      activeGroupId: null,
      activeGroupCodeRuns: [],
      closedGroupIds: nextClosedGroupIds,
      noWorkCodeRuns: activeGroup.trips
        .filter(trip => trip.noWorkAction)
        .map(trip => trip.codeRun),
      groupHasStartedWork: true,
      detectedGeofenceId: null,
    };
    await writeGpsSiteGroupState(input.licensePlate, operationDate, state);
    console.log(JSON.stringify({
      logType: 'ELIVE_GPS_SITE_GROUP',
      event: 'TPCAP_SITE_GROUP_CLOSED',
      licensePlate: input.licensePlate,
      operationDate,
      groupId: activeGroup.id,
      groupCodeRuns: activeGroup.trips.map(trip => trip.codeRun),
      noWorkCodeRuns: state.noWorkCodeRuns,
      groupHasStartedWork: true,
      outsideDurationMs,
    }));
    return [];
  }

  const results = [];
  for (const trip of activeGroup.trips) {
    if (trip.stampEta || trip.stampEtd || trip.noWorkAction) continue;
    const tripGeofenceId = getGeofenceIdForDropPoint(trip.dropPoint);
    const blockedEntry = await readGpsBlockedEntry(
      operationDate,
      input.licensePlate,
      tripGeofenceId
    );
    if (blockedEntry?.candidateCodeRun === trip.codeRun) {
      console.warn(JSON.stringify({
        logType: 'ELIVE_GPS_SITE_GROUP',
        event: 'TPCAP_SITE_GROUP_NO_WORK_DEFERRED_BLOCKED_GPS_ENTRY',
        licensePlate: input.licensePlate,
        operationDate,
        groupId: activeGroup.id,
        codeRun: trip.codeRun,
        geofenceId: tripGeofenceId,
        gpsTime: blockedEntry.gpsTime,
        blockedReason: blockedEntry.blockedReason,
      }));
      continue;
    }
    const pendingEta = await readPendingStamp(getPendingStampId('ETA', trip.codeRun));
    if (isActivePendingStamp(pendingEta)) {
      await closePendingStamp(pendingEta, 'BLOCKED_NO_WORK', {
        lastError: 'SITE_GROUP_EXIT_NO_ETA',
        terminalReason: 'SITE_GROUP_EXIT_NO_WORK',
        closedBy: 'GPS SITE GROUP',
        siteGroupId: activeGroup.id,
      });
      console.log(JSON.stringify({
        logType: 'ELIVE_GPS_SITE_GROUP',
        event: 'PENDING_ETA_BLOCKED_NO_WORK_ON_SITE_EXIT',
        licensePlate: input.licensePlate,
        operationDate,
        groupId: activeGroup.id,
        codeRun: trip.codeRun,
        pendingId: pendingEta.pendingId || getPendingStampId('ETA', trip.codeRun),
      }));
    }
    const item = {
      codeRun: trip.codeRun,
      licensePlate: trip.planLicensePlate,
      sourceCodeRun: activeGroup.trips.find(item => item.stampEta || item.stampEtd)?.codeRun || '',
      targetDropPoint: trip.dropPoint,
      targetGeofenceId: getGeofenceIdForDropPoint(trip.dropPoint),
      planEta: trip.planEta,
      planDate: trip.planDate,
      mode: 'SITE_GROUP_EXIT',
      gpsTime: input.gpsTime.toISOString(),
      stampedBy: 'GPS SITE GROUP',
    };
    if (noWorkCollector instanceof Map && !noWorkCollector.has(item.codeRun)) {
      noWorkCollector.set(item.codeRun, item);
      updateLocalNoWorkActual(
        data,
        item.codeRun,
        'ไม่มีงานลง (GPS AUTO: รถออกจากพื้นที่ TPCAP หลังจบรอบงานเดียวกัน)'
      );
    }
    results.push({ ...item, queued: noWorkCollector instanceof Map, written: false });
  }

  state = {
    ...state,
    isInsideSite: false,
    status: 'WAITING_FOR_NO_WORK_CONFIRMATION',
    exitedSiteAt: null,
    outsideStartedAt,
    activeGroupId: activeGroup.id,
    activeGroupCodeRuns: activeGroup.trips.map(trip => trip.codeRun),
    noWorkCodeRuns: results.map(item => item.codeRun),
    groupHasStartedWork: true,
    detectedGeofenceId: null,
  };
  await writeGpsSiteGroupState(input.licensePlate, operationDate, state);
  console.log(JSON.stringify({
    logType: 'ELIVE_GPS_SITE_GROUP',
    event: 'TPCAP_SITE_GROUP_NO_WORK_QUEUED',
    licensePlate: input.licensePlate,
    operationDate,
    groupId: activeGroup.id,
    groupCodeRuns: activeGroup.trips.map(trip => trip.codeRun),
    noWorkCodeRuns: results.map(item => item.codeRun),
    outsideDurationMs,
  }));
  return results;
}

async function flushGpsNoWorkBatch(noWorkCollector, data) {
  const items = [...noWorkCollector.values()];
  if (!items.length) return { requested: 0, processed: 0, written: 0, alreadyFinal: 0, failed: 0, batches: 0 };
  const summary = { requested: items.length, processed: 0, written: 0, alreadyFinal: 0, failed: 0, batches: 0 };
  for (let offset = 0; offset < items.length; offset += GPS_R_DOCK_NO_WORK_BATCH_SIZE) {
    const batchItems = items.slice(offset, offset + GPS_R_DOCK_NO_WORK_BATCH_SIZE);
    const response = await requestAppsScriptPost('setGpsNoWorkBatch', { items: batchItems });
    const result = response?.result || response;
    const records = Array.isArray(result?.results) ? result.results : [];
    summary.batches += 1;
    summary.processed += records.length;
    summary.written += Number(result?.writtenCount || 0);
    summary.alreadyFinal += Number(result?.alreadyFinalCount || 0);
    summary.failed += Number(result?.failedCount || 0);
    for (const record of records) {
      if (record?.written === true || record?.alreadyFinal === true) {
        updateLocalNoWorkActual(
          data,
          cleanText(record.codeRun).toUpperCase(),
          record.actionProblem || 'ไม่มีงานลง (GPS AUTO)'
        );
      }
    }
    const failedCount = Number(result?.failedCount || 0);
    const responseCountMismatch = records.length !== batchItems.length;
    if (failedCount > 0 || responseCountMismatch) {
      const requestedItems = batchItems.map(item => ({
        codeRun: cleanText(item?.codeRun).toUpperCase(),
        sourceCodeRun: cleanText(item?.sourceCodeRun).toUpperCase(),
        planDate: cleanText(item?.planDate),
        planEta: cleanText(item?.planEta),
        targetDropPoint: cleanText(item?.targetDropPoint).toUpperCase(),
        targetGeofenceId: cleanText(item?.targetGeofenceId).toUpperCase(),
        mode: cleanText(item?.mode).toUpperCase(),
        gpsTime: cleanText(item?.gpsTime),
      }));
      const failedRecords = records
        .filter(record => record?.written !== true && record?.alreadyFinal !== true)
        .map(record => ({
          codeRun: cleanText(record?.codeRun).toUpperCase(),
          reason: cleanText(record?.reason),
          error: cleanText(record?.error),
          status: cleanText(record?.status),
          mode: cleanText(record?.mode),
          planDate: cleanText(record?.planDate),
          targetDropPoint: cleanText(record?.targetDropPoint).toUpperCase(),
        }));
      console.error(JSON.stringify({
        logType: 'ELIVE_GPS_NO_WORK',
        event: 'R_DOCK_AUTO_NO_WORK_BATCH_FAILURE_DETAILS',
        batchNumber: summary.batches,
        requestedCount: batchItems.length,
        responseRecordCount: records.length,
        responseCountMismatch,
        requestedItems,
        writtenCount: Number(result?.writtenCount || 0),
        alreadyFinalCount: Number(result?.alreadyFinalCount || 0),
        failedCount,
        failedRecords,
        responseMessage: cleanText(result?.message),
        responseStatus: cleanText(result?.status),
      }));
    } else if (Number(result?.writtenCount || 0) > 0) {
      console.log(JSON.stringify({
        logType: 'ELIVE_GPS_NO_WORK',
        event: 'R_DOCK_AUTO_NO_WORK_BATCH_WRITTEN',
        batchNumber: summary.batches,
        requestedCount: batchItems.length,
        writtenCount: Number(result?.writtenCount || 0),
        alreadyFinalCount: Number(result?.alreadyFinalCount || 0),
      }));
    }
  }
  return summary;
}

function getGpsDailyCloseoutKey(operationDate) {
  return `${GPS_DAILY_CLOSEOUT_KEY_PREFIX}${operationDate}`;
}
function buildGpsDailyCloseoutCandidates(data, operationDate) {
  const planRows = Array.isArray(data?.plan) ? data.plan : [];
  const actualRows = Array.isArray(data?.actual) ? data.actual : [];
  const actualByCodeRun = new Map();
  for (const row of actualRows.slice(1)) {
    if (!Array.isArray(row)) continue;
    const codeRun = cleanText(row[0]).toUpperCase();
    if (codeRun) actualByCodeRun.set(codeRun, row);
  }
  const candidates = [];
  for (const row of planRows.slice(1)) {
    if (!Array.isArray(row)) continue;
    const codeRun = cleanText(row[0]).toUpperCase();
    if (!/^A\d+$/.test(codeRun)) continue;
    if (parseSheetDateText(row[1]) !== operationDate) continue;
    if (cleanText(row[8]).toUpperCase() !== 'INBOUND') continue;
    if (cleanText(row[12]).toUpperCase() === 'CANCEL') continue;
    const actual = actualByCodeRun.get(codeRun) || [];
    if (cleanText(actual[4]) || cleanText(actual[5])) continue;
    const actionProblem = cleanText(actual[6]);
    const currentStatus = cleanText(actual[1]).toUpperCase();
    if (currentStatus === 'NO_WORK' || actionProblem.includes('ไม่มีงาน')) continue;
    candidates.push({
      codeRun,
      sourceCodeRun: '',
      targetDropPoint: cleanText(row[9]).toUpperCase(),
      planEta: cleanText(row[10]),
      planDate: operationDate,
      mode: 'DAILY_CLOSEOUT',
      stampedBy: 'GPS DAILY CLOSEOUT',
    });
  }
  return candidates;
}
async function runGpsDailyCloseout(data, operationDate, minuteOfDay) {
  const empty = {
    enabled: GPS_DAILY_CLOSEOUT_ENABLED,
    operationDate,
    eligible: 0,
    cancelledPendingEta: 0,
    pendingEtaCancelFailed: 0,
    requested: 0,
    written: 0,
    alreadyFinal: 0,
    failed: 0,
    batches: 0,
    completed: false,
    snapshotRefreshed: false,
    realtimeSource: null,
  };
  if (!GPS_DAILY_CLOSEOUT_ENABLED || minuteOfDay < GPS_DAILY_CLOSEOUT_START_MINUTES) return empty;
  const client = requireRedisClient();
  const completionKey = getGpsDailyCloseoutKey(operationDate);
  if (await client.exists(completionKey)) return { ...empty, completed: true, alreadyCompleted: true };

  const candidates = buildGpsDailyCloseoutCandidates(data, operationDate);
  const selected = [];
  let cancelledPendingEta = 0;
  let pendingEtaCancelFailed = 0;

  for (const item of candidates) {
    const pendingEta = await readPendingStamp(getPendingStampId('ETA', item.codeRun));
    if (isActivePendingStamp(pendingEta)) {
      try {
        await closePendingStamp(pendingEta, 'BLOCKED_NO_WORK', {
          lastError: 'DAILY_CLOSEOUT_18_00',
          terminalReason: 'DAILY_CLOSEOUT_NO_ETA_AT_18_00',
          closedBy: 'GPS DAILY CLOSEOUT',
          closeoutOperationDate: operationDate,
        });
        cancelledPendingEta += 1;
        console.log(JSON.stringify({
          logType: 'ELIVE_GPS_DAILY_CLOSEOUT',
          event: 'PENDING_ETA_BLOCKED_NO_WORK',
          operationDate,
          codeRun: item.codeRun,
          pendingId: pendingEta.pendingId || getPendingStampId('ETA', item.codeRun),
        }));
      } catch (error) {
        pendingEtaCancelFailed += 1;
        console.error(JSON.stringify({
          logType: 'ELIVE_GPS_DAILY_CLOSEOUT',
          event: 'PENDING_ETA_BLOCK_NO_WORK_FAILED',
          operationDate,
          codeRun: item.codeRun,
          error: getErrorMessage(error),
        }));
        continue;
      }
    }
    selected.push(item);
  }

  const summary = {
    ...empty,
    eligible: candidates.length,
    cancelledPendingEta,
    pendingEtaCancelFailed,
    requested: selected.length,
  };
  for (let offset = 0; offset < selected.length; offset += GPS_R_DOCK_NO_WORK_BATCH_SIZE) {
    const items = selected.slice(offset, offset + GPS_R_DOCK_NO_WORK_BATCH_SIZE);
    const response = await requestAppsScriptPost('setGpsNoWorkBatch', { items });
    const result = response?.result || response;
    summary.batches += 1;
    summary.written += Number(result?.writtenCount || 0);
    summary.alreadyFinal += Number(result?.alreadyFinalCount || 0);
    summary.failed += Number(result?.failedCount || 0);
  }
  summary.failed += pendingEtaCancelFailed;

  if (summary.written > 0 || summary.alreadyFinal > 0) {
    const refresh = await refreshRealtimeAfterMutation();
    summary.snapshotRefreshed = refresh.snapshotRefreshed === true;
    summary.realtimeSource = refresh.realtimeSource || null;
    summary.refreshedAt = refresh.refreshedAt || null;
  }
  if (summary.failed === 0) {
    summary.completed = true;
    await client.set(completionKey, JSON.stringify({ ...summary, completedAt: new Date().toISOString() }), { EX: GPS_DAILY_CLOSEOUT_TTL_SECONDS });
  }
  console.log(JSON.stringify({
    logType: 'ELIVE_GPS_DAILY_CLOSEOUT',
    event: summary.completed ? 'GPS_DAILY_CLOSEOUT_COMPLETED' : 'GPS_DAILY_CLOSEOUT_FAILED',
    ...summary,
  }));
  return summary;
}

async function evaluateGpsDock(payload, dataOverride = null, noWorkCollector = null) {
  const input = validateGpsDockPayload(payload);
  const nowMs = Date.now();
  const gpsTimeMs = input.gpsTime.getTime();
  const receivedAtMs = input.receivedAt.getTime();
  const eventTimeMs = Math.min(receivedAtMs, nowMs);
  const gpsAgeMs = Math.max(0, nowMs - gpsTimeMs);
  const currentOperationDate = getBangkokDateText(new Date(nowMs));
  const gpsOperationDate = getBangkokDateText(input.gpsTime);
  const isCurrentGpsOperationDate = gpsOperationDate === currentOperationDate;
  const rawGeofenceEvaluation = evaluateRawGpsCoordinatesAgainstEliveGeofences(
    input.latitude,
    input.longitude
  );
  const nearestGeofence = rawGeofenceEvaluation.nearest;
  if (!nearestGeofence) throw new Error('ELIVE_GEOFENCE_CONFIGURATION_EMPTY');
  const nearestIsInside = nearestGeofence.inside === true;
  const detectedGeofenceId = nearestIsInside ? nearestGeofence.id : null;
  const isParked = input.speedKmh === GPS_PARKING_SPEED_THRESHOLD_KMH;
  const autoNoWorkResults = dataOverride
    ? await reconcileSkippedRDockAfterLsp(input, dataOverride, noWorkCollector)
    : [];
  const tripResolution = await resolveVehicleTrip(input, nearestIsInside, dataOverride, detectedGeofenceId);
  const vehicleCycle = tripResolution.state;
  const activeTrip = tripResolution.activeTrip;
  const targetGeofenceId = activeTrip ? getGeofenceIdForDropPoint(activeTrip.dropPoint) : detectedGeofenceId;
  const evaluatedGeofence = targetGeofenceId ? findGpsGeofenceById(targetGeofenceId, input.latitude, input.longitude) : nearestGeofence;
  console.log(JSON.stringify({
    logType: 'ELIVE_GPS_GEOFENCE',
    event: 'RAW_COORDINATE_GEOFENCE_EVALUATED',
    geofenceDecisionSource: 'ELIVE_RAW_LATITUDE_LONGITUDE_ONLY',
    providerStationName: input.providerStationName || null,
    providerStationUsedForDecision: false,
    licensePlate: input.licensePlate,
    codeRun: activeTrip?.codeRun || input.codeRun || null,
    gpsId: input.gpsId,
    gpsTime: input.gpsTime.toISOString(),
    latitude: input.latitude,
    longitude: input.longitude,
    targetDropPoint: activeTrip?.dropPoint || null,
    targetGeofenceId: targetGeofenceId || null,
    detectedGeofenceId: detectedGeofenceId || null,
    nearestGeofenceId: nearestGeofence.id,
    nearestDistanceMeters: Number(nearestGeofence.distanceMeters.toFixed(2)),
    configuredGeofences: rawGeofenceEvaluation.evaluations.map(item => ({
      geofenceId: item.id,
      distanceMeters: Number(item.distanceMeters.toFixed(2)),
      detectionMode: item.decisionShape,
      radiusMeters: item.decisionShape === 'CIRCLE' ? item.radiusMeters : null,
      polygonPointCount: item.decisionShape === 'POLYGON' ? item.polygon.length : 0,
      centerDistanceMeters: Number(item.centerDistanceMeters.toFixed(2)),
      boundaryDistanceMeters: Number(item.boundaryDistanceMeters.toFixed(2)),
      inside: item.inside,
      marginMeters: Number(item.marginMeters.toFixed(2)),
    })),
  }));
  const isInside = Boolean(detectedGeofenceId && evaluatedGeofence && evaluatedGeofence.id === detectedGeofenceId && evaluatedGeofence.inside === true);
  if (!evaluatedGeofence) {
    throw new Error('TARGET_GEOFENCE_NOT_FOUND');
  }

  const gpsEventMinutes = getBangkokMinuteOfDay(input.gpsTime);
  const eligibleEtaTrips = selectGpsEtaArrivalGroup(
    tripResolution.activeGroupTrips, activeTrip, detectedGeofenceId, gpsEventMinutes
  );
  if (nearestIsInside && detectedGeofenceId && eligibleEtaTrips.length === 0) {
    const sameGeofenceBlocked = findBlockedEtaCandidate(
      tripResolution.activeGroupTrips,
      detectedGeofenceId,
      gpsEventMinutes
    );
    const transitionBlocked = findGeofenceTransitionEtaCandidate(
      tripResolution.activeGroupTrips,
      activeTrip,
      detectedGeofenceId,
      gpsEventMinutes
    );
    const blocked = sameGeofenceBlocked || transitionBlocked;
    if (blocked) {
      await storeGpsBlockedEntry(
        input,
        nearestGeofence,
        blocked.candidate,
        blocked.blocker,
        transitionBlocked === blocked
          ? 'ACTIVE_TRIP_LOCK_GEOFENCE_TRANSITION'
          : 'PREVIOUS_SAME_GEOFENCE_TRIP_UNFINISHED'
      );
    }
  }
  const effectiveCodeRun = activeTrip?.codeRun || input.codeRun;
  const platesMatch = activeTrip
    ? normalizeLicensePlate(input.licensePlate) === normalizeLicensePlate(activeTrip.planLicensePlate)
    : normalizeLicensePlate(input.licensePlate) === normalizeLicensePlate(input.planLicensePlate);
  const previous = await readGpsDwellState(effectiveCodeRun, evaluatedGeofence.id);
  const operationDate = getBangkokDateText(input.gpsTime);
  const previousMatchesTarget = Boolean(
    previous &&
    previous.operationDate === operationDate &&
    previous.codeRun === effectiveCodeRun &&
    previous.geofenceId === evaluatedGeofence.id
  );
  const wasInsideBeforeExit = Boolean(
    previousMatchesTarget &&
    (previous.isInside === true || previous.hasBeenInside === true)
  );
  const hasBeenInside = isInside || wasInsideBeforeExit;
  const lastInsideGeofenceName = isInside
    ? evaluatedGeofence.name
    : wasInsideBeforeExit
      ? previous?.lastInsideGeofenceName || evaluatedGeofence.name
      : null;
  let parkingStartedAtMs = Number(previousMatchesTarget ? previous?.parkingStartedAtMs || 0 : 0);
  let movingStartedAtMs = Number(previousMatchesTarget ? previous?.movingStartedAtMs || 0 : 0);
  let status = 'OUTSIDE_GEOFENCE';
  if (vehicleCycle.waitingForExit) {
    status = 'WAITING_FOR_EXIT_AFTER_ETD';
    parkingStartedAtMs = 0;
    movingStartedAtMs = 0;
  } else if (!activeTrip) {
    status = 'NO_ACTIVE_TRIP';
    parkingStartedAtMs = 0;
    movingStartedAtMs = 0;
  } else if (!targetGeofenceId) {
    status = 'TARGET_GEOFENCE_UNAVAILABLE';
    parkingStartedAtMs = 0;
    movingStartedAtMs = 0;
  } else if (!platesMatch) {
    status = 'GPS_PLATE_MISMATCH';
    parkingStartedAtMs = 0;
    movingStartedAtMs = 0;
  } else if (!isInside) {
    status = 'OUTSIDE_GEOFENCE';
    parkingStartedAtMs = 0;
    movingStartedAtMs = 0;
  } else {
    status = 'DOCK_IN_CONFIRMED';
    movingStartedAtMs = 0;
    if (!parkingStartedAtMs || !previousMatchesTarget) {
      parkingStartedAtMs = eventTimeMs;
    }
  }
  const dwellSeconds = parkingStartedAtMs && isInside && isParked && !vehicleCycle.waitingForExit && activeTrip
    ? Math.max(0, Math.floor((eventTimeMs - parkingStartedAtMs) / 1000)) : 0;
  const isOpenEtaTrip = Boolean(activeTrip?.stampEta) && !activeTrip?.stampEtd;
  const etdDetectionMode = isOpenEtaTrip && !isInside ? (wasInsideBeforeExit ? 'NORMAL_EXIT_AFTER_INSIDE' : 'ETA_OPEN_TRIP_OUTSIDE_RECONCILIATION') : null;
  const state = {
    operationDate,
    codeRun: effectiveCodeRun,
    requestedCodeRun: input.codeRun,
    activeCodeRun: vehicleCycle.activeCodeRun,
    nextCodeRun: vehicleCycle.nextCodeRun,
    lastCompletedCodeRun: vehicleCycle.lastCompletedCodeRun,
    waitingForExit: vehicleCycle.waitingForExit,
    exitConfirmedAt: vehicleCycle.exitConfirmedAt,
    tripSelectionReason: vehicleCycle.selectionReason,
    tripCountForVehicleToday: vehicleCycle.tripCount,
    activePlanDate: vehicleCycle.activePlanDate,
    activePlanEta: vehicleCycle.activePlanEta,
    activeTripSequence: vehicleCycle.activeTripSequence,
    planEtaDifferenceMinutes: vehicleCycle.planEtaDifferenceMinutes,
    gpsMinuteOfDay: vehicleCycle.gpsMinuteOfDay,
    nextPlanEta: vehicleCycle.nextPlanEta,
    tripOrdering: vehicleCycle.tripOrdering,
    noWorkAction: activeTrip?.noWorkAction === true,
    targetDropPoint: activeTrip?.dropPoint || null,
    targetGeofenceId,
    geofenceSelectionMode: activeTrip ? 'DETECTED_GEOFENCE_MATCHED_TO_ACTIVE_TRIP' : 'DETECTED_GEOFENCE_ONLY',
    detectedGeofenceId,
    nearestGeofenceId: nearestGeofence.id,
    nearestGeofenceDistanceMeters: Number(nearestGeofence.distanceMeters.toFixed(2)),
    eligibleEtaCodeRuns: eligibleEtaTrips.map(trip => trip.codeRun),
    autoNoWorkResults,
    eligibleEtaTripCount: eligibleEtaTrips.length,
    gpsId: input.gpsId,
    latitude: input.latitude,
    longitude: input.longitude,
    licensePlate: input.licensePlate,
    planLicensePlate: activeTrip?.planLicensePlate || input.planLicensePlate,
    geofenceId: evaluatedGeofence.id,
    geofenceName: evaluatedGeofence.name,
    geofenceLatitude: evaluatedGeofence.latitude,
    geofenceLongitude: evaluatedGeofence.longitude,
    geofenceDetectionMode: evaluatedGeofence.decisionShape,
    radiusMeters: evaluatedGeofence.decisionShape === 'CIRCLE' ? evaluatedGeofence.radiusMeters : null,
    polygonPointCount: evaluatedGeofence.decisionShape === 'POLYGON' ? evaluatedGeofence.polygon.length : 0,
    centerDistanceMeters: Number(evaluatedGeofence.centerDistanceMeters.toFixed(2)),
    boundaryDistanceMeters: Number(evaluatedGeofence.boundaryDistanceMeters.toFixed(2)),
    distanceMeters: Number(evaluatedGeofence.distanceMeters.toFixed(2)),
    isInside,
    wasInsideBeforeExit,
    hasBeenInside,
    lastInsideGeofenceName,
    isParked,
    speedKmh: input.speedKmh,
    gpsStatus: input.gpsStatus,
    providerStationName: input.providerStationName || null,
    providerStationUsedForDecision: false,
    geofenceDecisionSource: 'ELIVE_RAW_LATITUDE_LONGITUDE_ONLY',
    gpsTime: input.gpsTime.toISOString(),
    receivedAt: input.receivedAt.toISOString(),
    evaluatedAt: new Date(nowMs).toISOString(),
    gpsAgeSeconds: Math.floor(gpsAgeMs / 1000),
    currentOperationDate,
    gpsOperationDate,
    isCurrentGpsOperationDate,
    status,
    parkingStartedAtMs,
    parkingStartedAt: parkingStartedAtMs ? new Date(parkingStartedAtMs).toISOString() : null,
    movingStartedAtMs,
    dwellSeconds,
    confirmedAt: status === 'DOCK_IN_CONFIRMED'
      ? previousMatchesTarget
        ? previous?.confirmedAt || new Date(eventTimeMs).toISOString()
        : new Date(eventTimeMs).toISOString()
      : null,
    readyForGpsStampEta: isInside && !vehicleCycle.waitingForExit && eligibleEtaTrips.length > 0,
    etdDetectionMode,
    etdReconciliationEnabled: GPS_ETD_RECONCILIATION_ENABLED,
    readyForGpsStampEtd:
      getGpsOperationDecision(new Date()).open &&
      isCurrentGpsOperationDate &&
      !isInside &&
      isOpenEtaTrip &&
      !activeTrip?.noWorkAction &&
      (
        (GPS_AUTO_STAMP_ETD_ENABLED && wasInsideBeforeExit) ||
        (
          GPS_ETD_RECONCILIATION_ENABLED &&
          etdDetectionMode === 'ETA_OPEN_TRIP_OUTSIDE_RECONCILIATION'
        )
      ),
    autoStampExecuted: false,
    autoStampEtaResult: null,
    autoStampEtaResults: [],
    autoStampEtdResult: null,
    autoStampEtdResults: [],
  };
  await writeGpsDwellState(effectiveCodeRun, state);
  if (state.readyForGpsStampEta) {
    if (gpsAgeMs > GPS_STALE_THRESHOLD_MS) {
      console.log(JSON.stringify({
        logType: 'ELIVE_GPS_STAMP',
        event: 'STALE_SAME_DAY_GPS_ACCEPTED_FOR_ETA',
        licensePlate: input.licensePlate,
        gpsTime: input.gpsTime.toISOString(),
        gpsAgeSeconds: Math.floor(gpsAgeMs / 1000),
        detectedGeofenceId,
        eligibleEtaCodeRuns: eligibleEtaTrips.map(trip => trip.codeRun),
      }));
    }
    state.autoStampEtaResults = await executeGpsAutoStampEtaBatch(state, eligibleEtaTrips);
    const etaResults = state.autoStampEtaResults
      .map(item => item.result)
      .filter(Boolean);
    state.autoStampEtaResult = etaResults.find(item => item.status === 'STAMPED')
      || etaResults.find(item => item.status === 'ALREADY_STAMPED')
      || etaResults[0]
      || null;
  }
  if (state.readyForGpsStampEtd) {
    state.autoStampEtdResults = await executeGpsAutoStampEtdBatch(state, activeTrip, tripResolution.trips);
    const etdResults = state.autoStampEtdResults.map(item => item.result).filter(Boolean);
    state.autoStampEtdResult = etdResults.find(item => item.status === 'STAMPED') || etdResults.find(item => item.status === 'ALREADY_STAMPED') || etdResults[0] || null;
  }
  state.autoStampResult = state.autoStampEtdResult || state.autoStampEtaResult;
  state.autoStampExecuted = state.autoStampEtaResults.some(item => ['STAMPED', 'ALREADY_STAMPED'].includes(item.result?.status)) || state.autoStampEtdResults.some(item => ['STAMPED', 'ALREADY_STAMPED'].includes(item.result?.status));
  await writeGpsDwellState(effectiveCodeRun, state);
  return createGpsDockResult(state);
}

function normalizeGpsHeader(value) {
  return cleanText(value).toLowerCase().replace(/\s/g, '');
}
function findGpsHeaderIndex(headers, names) {
  return headers.findIndex(header => names.some(name => header.includes(normalizeGpsHeader(name))));
}
function parseGpsNumber(value) {
  return Number(cleanText(value).replace(/\s/g, '').replace(',', '.'));
}
function buildBackgroundGpsInputs(data) {
  const planRows = Array.isArray(data?.plan) ? data.plan : [];
  const gpsRows = Array.isArray(data?.gps) ? data.gps : [];
  if (gpsRows.length <= 1 || planRows.length <= 1) return [];
  const today = getBangkokDateText(new Date());
  const seedTrips = [];
  for (const row of planRows.slice(1)) {
    if (!Array.isArray(row)) continue;
    const codeRun = cleanText(row[0]).toUpperCase();
    const planDate = parseSheetDateText(row[1]);
    const plate = cleanText(row[4]);
    const remark = cleanText(row[12]).toUpperCase();
    if (!/^A\d+$/.test(codeRun) || !plate || remark === 'CANCEL' || planDate !== today) continue;
    seedTrips.push({
      codeRun,
      planDate,
      planEta: cleanText(row[10]),
      planEtaMinutes: parsePlanMinutes(row[10]),
      planLicensePlate: plate,
      normalizedPlate: normalizeLicensePlate(plate),
    });
  }
  seedTrips.sort(compareTripsByPlanTime);
  const seedTripByPlate = new Map();
  for (const trip of seedTrips) {
    if (!seedTripByPlate.has(trip.normalizedPlate)) {
      seedTripByPlate.set(trip.normalizedPlate, trip);
    }
  }
  const headers = gpsRows[0].map(normalizeGpsHeader);
  const gpsIdIndex = findGpsHeaderIndex(headers, ['GPS ID', 'GPSID', 'รหัส GPS']);
  const plateIndex = findGpsHeaderIndex(headers, ['ทะเบียนรถ', 'License Plate', 'Truck Name', 'Plate']);
  const latIndex = findGpsHeaderIndex(headers, ['ละติจูด', 'Latitude', 'Lat']);
  const lngIndex = findGpsHeaderIndex(headers, ['ลองจิจูด', 'Longitude', 'Lng', 'Lon']);
  const speedIndex = findGpsHeaderIndex(headers, ['ความเร็ว', 'Speed']);
  const statusIndex = findGpsHeaderIndex(headers, ['สถานะ', 'Status']);
  const gpsTimeIndex = findGpsHeaderIndex(headers, ['เวลา GPS', 'GPS Time', 'GPS Datetime']);
  const receivedIndex = findGpsHeaderIndex(headers, ['เวลาที่ระบบดึงข้อมูล', 'เวลารับข้อมูล', 'Received At', 'Update Time']);
  if (plateIndex < 0 || latIndex < 0 || lngIndex < 0 || gpsTimeIndex < 0 || receivedIndex < 0) {
    throw new Error('GPS_WORKER_REQUIRED_COLUMNS_MISSING');
  }
  const latestByPlate = new Map();
  for (const row of gpsRows.slice(1)) {
    if (!Array.isArray(row)) continue;
    const licensePlate = cleanText(row[plateIndex]);
    const normalizedPlate = normalizeLicensePlate(licensePlate);
    const seedTrip = seedTripByPlate.get(normalizedPlate);
    if (!seedTrip) continue;
    const latitude = parseGpsNumber(row[latIndex]);
    const longitude = parseGpsNumber(row[lngIndex]);
    const speed = speedIndex >= 0 ? parseGpsNumber(row[speedIndex]) : 0;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || !Number.isFinite(speed)) continue;
    const gpsTimeText = cleanText(row[gpsTimeIndex]);
    const receivedAtText = cleanText(row[receivedIndex]);
    try {
      const gpsTime = parseBangkokDateTime(gpsTimeText, 'gpsTime');
      const receivedAt = parseBangkokDateTime(receivedAtText, 'receivedAt');
      const candidate = {
        codeRun: seedTrip.codeRun,
        gpsId: gpsIdIndex >= 0 ? cleanText(row[gpsIdIndex]) || normalizedPlate : normalizedPlate,
        licensePlate,
        planLicensePlate: seedTrip.planLicensePlate,
        latitude,
        longitude,
        speed,
        gpsStatus: statusIndex >= 0 ? cleanText(row[statusIndex]) : '',
        gpsTime: gpsTime.toISOString(),
        receivedAt: receivedAt.toISOString(),
        sortTime: Math.max(gpsTime.getTime(), receivedAt.getTime()),
      };
      const previous = latestByPlate.get(normalizedPlate);
      if (!previous || candidate.sortTime > previous.sortTime) latestByPlate.set(normalizedPlate, candidate);
    } catch {
      continue;
    }
  }
  return [...latestByPlate.values()].map(({ sortTime, ...input }) => input);
}
async function releaseGpsWorkerLock(client, token) {
  await client.eval(
    "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
    { keys: [GPS_WORKER_LOCK_KEY], arguments: [token] }
  );
}
async function writeGpsWorkerStatus(status) {
  const client = requireRedisClient();
  await client.set(GPS_WORKER_STATUS_KEY, JSON.stringify(status), { EX: GPS_WORKER_STATUS_TTL_SECONDS });
}
async function runGpsBackgroundCycle() {
  if (!GPS_BACKGROUND_WORKER_ENABLED || gpsWorkerCycleRunning || gpsWorkerStopping) return null;
  const preLockOperation = getGpsOperationDecision(new Date());
  if (preLockOperation.mode === 'CLOSED') {
    return {
      enabled: true, running: false, skipped: true,
      reason: preLockOperation.reason || 'GPS_OPERATION_CLOSED',
      mode: preLockOperation.mode,
      operationDate: preLockOperation.operationDate,
      weekday: preLockOperation.weekday,
      nextCheckDelayMs: GPS_BACKGROUND_WORKER_CLOSED_INTERVAL_MS,
      appsScriptCalled: false,
      gpsSynchronizationCalled: false,
      timestamp: new Date().toISOString(),
    };
  }
  gpsWorkerCycleRunning = true;
  let client;
  const lockToken = randomUUID();
  let lockAcquired;
  try {
    client = requireRedisClient();
    lockAcquired = await client.set(GPS_WORKER_LOCK_KEY, lockToken, { NX: true, EX: GPS_WORKER_LOCK_SECONDS });
  } catch (error) {
    gpsWorkerCycleRunning = false;
    throw error;
  }
  if (!lockAcquired) {
    gpsWorkerCycleRunning = false;
    return { skipped: true, reason: 'LEADER_LOCK_NOT_ACQUIRED' };
  }
  const startedAt = Date.now();
  const summary = {
    cycleInputMode: 'FRESH_APPS_SCRIPT_RESPONSE',
    dashboardSnapshotRole: 'DISPLAY_ONLY',
    processed: 0, confirmed: 0, etaStamped: 0, etdStamped: 0, stamped: 0, alreadyStamped: 0,
    freshGpsCount: 0, duplicateGpsCount: 0, outOfOrderGpsCount: 0, staleGpsCount: 0,
    historicalGpsCount: 0,
    skippedGpsCount: 0, minimumGpsAgeSeconds: null, maximumGpsAgeSeconds: null,
    failed: 0, failures: [],
  };
  try {
    const operation = getGpsOperationDecision(new Date());
    if (operation.mode === 'CLOSED') {
      const status = {
        enabled: true, running: false, skipped: true,
        reason: operation.reason || 'GPS_OPERATION_CLOSED',
        mode: operation.mode, operationDate: operation.operationDate,
        weekday: operation.weekday, appsScriptCalled: false,
        gpsSynchronizationCalled: false,
        lastCycleStartedAt: new Date(startedAt).toISOString(),
        lastCycleCompletedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt, ...summary,
      };
      return status;
    }
    if (await client.exists(APPS_SCRIPT_MUTATION_LOCK_KEY)) {
      const status = { enabled: true, running: true, skipped: true, reason: 'APPS_SCRIPT_MUTATION_IN_PROGRESS', lastCycleStartedAt: new Date(startedAt).toISOString(), lastCycleCompletedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, ...summary };
      await writeGpsWorkerStatus(status);
      return status;
    }
    if (GPS_PUSH_WORKER_ENABLED && operation.mode === 'ACTIVE') {
      if (!await ensureGpsPlanBootstrap(operation.operationDate)) throw new Error('GPS_PLAN_BOOTSTRAP_PENDING');
    }
    let realtimeSynchronization = await getVerifiedWorkerRealtime(operation.operationDate, operation.mode === 'ACTIVE');
    if (realtimeSynchronization.fallbackUsed || (realtimeSynchronization.source !== 'redis-worker-verified-actual' && (!realtimeSynchronization.synchronized || realtimeSynchronization.source !== 'google-apps-script-synchronizer'))) {
      throw new Error('GPS_FRESH_RESPONSE_UNAVAILABLE');
    }
    if (GPS_PUSH_WORKER_ENABLED && operation.mode === 'ACTIVE') realtimeSynchronization = await overlayPushedGps(realtimeSynchronization, true);
    summary.gpsSource = realtimeSynchronization.gpsSource || 'legacy';
    const workerDate = getBangkokDateText(new Date());
    const dailyPlanResult = await getVerifiedWorkerPlan(workerDate, operation.mode === 'ACTIVE');
    if (await client.exists(APPS_SCRIPT_MUTATION_LOCK_KEY)) throw new Error('APPS_SCRIPT_MUTATION_IN_PROGRESS');
    await assertVerifiedActualCurrent(realtimeSynchronization, client);
    const realtime = realtimeSynchronization.realtime;
    const workerData = {
      plan: dailyPlanResult.plan,
      actual: Array.isArray(realtime?.actual) ? realtime.actual : [],
      gps: Array.isArray(realtime?.gps) ? realtime.gps : [],
    };
    const noWorkCollector = new Map();
    if (operation.mode === 'CLOSEOUT') {
      summary.dailyPlanSource = dailyPlanResult.source;
      summary.realtimeSource = realtimeSynchronization.source;
      summary.dailyCloseout = await runGpsDailyCloseout(workerData, workerDate, operation.minuteOfDay);
      const status = {
        enabled: true, running: true, skipped: false,
        mode: 'CLOSEOUT', operationDate: operation.operationDate,
        weekday: operation.weekday,
        lastCycleStartedAt: new Date(startedAt).toISOString(),
        lastCycleCompletedAt: new Date().toISOString(),
        durationMs: Date.now() - startedAt, ...summary,
      };
      await writeGpsWorkerStatus(status);
      console.log(JSON.stringify({ logType: 'ELIVE_GPS_WORKER', ...status }));
      return status;
    }
    summary.dailyPlanSource = dailyPlanResult.source;
    summary.realtimeSource = realtimeSynchronization.source;
    summary.realtimeFallbackUsed = false;
    summary.realtimeSynchronized = realtimeSynchronization.synchronized;
    if (realtimeSynchronization.source === 'redis-worker-verified-actual') summary.cycleInputMode = 'VERIFIED_REDIS_ACTUAL';
    summary.sourceFetchedAt = realtime.cachedAt || new Date().toISOString();
    summary.snapshotWrittenAt = realtime.cachedAt || null;
    const pendingRetrySummary = await processDuePendingGpsStamps();
    summary.pendingRetry = pendingRetrySummary;
    // Pending writes may change the group state; do not evaluate with pre-write Actual.
    if (GPS_WORKER_ACTUAL_CACHE_ENABLED && realtimeSynchronization.verifiedRevision !== undefined) {
      if (await getActualRevision(client) !== realtimeSynchronization.verifiedRevision) {
        realtimeSynchronization = await getVerifiedWorkerRealtime(workerDate,true);
        workerData.actual = realtimeSynchronization.realtime.actual;
        summary.postPendingActualSource = realtimeSynchronization.source;
      }
      await assertVerifiedActualCurrent(realtimeSynchronization,client);
    }
    const closeoutMinuteOfDay = getBangkokMinuteOfDay(new Date());
    summary.dailyCloseout = await runGpsDailyCloseout(workerData, workerDate, closeoutMinuteOfDay);
    if (summary.dailyCloseout.written > 0 || summary.dailyCloseout.alreadyFinal > 0) {
      const closeoutRealtime = await synchronizeGpsWorkerRealtime();
      summary.postCloseoutRealtimeSource = closeoutRealtime.source;
      summary.postCloseoutRealtimeSynchronized = closeoutRealtime.synchronized;
      if (closeoutRealtime.synchronized && closeoutRealtime.realtime) {
        workerData.actual = Array.isArray(closeoutRealtime.realtime.actual) ? closeoutRealtime.realtime.actual : workerData.actual;
      }
    }
    const inputs = buildBackgroundGpsInputs(workerData);
    for (const input of inputs) {
      if (gpsWorkerStopping) break;
      try {
        await assertVerifiedActualCurrent(realtimeSynchronization,client);
        const parsedGpsTime = parseBangkokDateTime(input.gpsTime, 'gpsTime');
        const parsedInput = { ...input, gpsTime: parsedGpsTime, receivedAt: parseBangkokDateTime(input.receivedAt, 'receivedAt'), speedKmh: Number(input.speedKmh ?? input.speed) };
        const gpsAgeSeconds = Math.max(0, Math.floor((Date.now() - parsedGpsTime.getTime()) / 1000));
        summary.minimumGpsAgeSeconds = summary.minimumGpsAgeSeconds === null ? gpsAgeSeconds : Math.min(summary.minimumGpsAgeSeconds, gpsAgeSeconds);
        summary.maximumGpsAgeSeconds = summary.maximumGpsAgeSeconds === null ? gpsAgeSeconds : Math.max(summary.maximumGpsAgeSeconds, gpsAgeSeconds);
        const gpsOperationDate = getBangkokDateText(parsedGpsTime);
        if (gpsOperationDate !== workerDate) {
          summary.historicalGpsCount += 1;
          summary.skippedGpsCount += 1;
          console.log(JSON.stringify({
            logType: 'ELIVE_GPS_WORKER',
            event: 'GPS_HISTORICAL_DATE_SKIPPED',
            gpsIdHash: hashAuditValue(input.gpsId),
            licensePlateHash: hashAuditValue(input.licensePlate),
            gpsOperationDate,
            workerDate,
            gpsTime: parsedGpsTime.toISOString(),
          }));
          await writeGpsLastProcessedState(parsedInput, 'HISTORICAL_DATE_SKIPPED');
          continue;
        }
        const classified = await classifyGpsInput(parsedInput);
        if (classified.classification === 'DUPLICATE') summary.duplicateGpsCount += 1;
        if (classified.classification === 'OUT_OF_ORDER') { summary.outOfOrderGpsCount += 1; summary.skippedGpsCount += 1; continue; }
        if (gpsAgeSeconds > Math.floor(GPS_STALE_THRESHOLD_MS / 1000)) summary.staleGpsCount += 1;
        else summary.freshGpsCount += 1;
        const result = await evaluateGpsDock(input, workerData, noWorkCollector);
        await writeGpsLastProcessedState(parsedInput, 'PROCESSED');
        summary.processed += 1;
        if (result.status === 'DOCK_IN_CONFIRMED') summary.confirmed += 1;
        const etaBatchResults = Array.isArray(result.autoStampEtaResults) ? result.autoStampEtaResults.map(item => item.result).filter(Boolean) : result.autoStampEtaResult ? [result.autoStampEtaResult] : [];
        const etaStampedCount = etaBatchResults.filter(item => item.status === 'STAMPED').length;
        const etaAlreadyStampedCount = etaBatchResults.filter(item => item.status === 'ALREADY_STAMPED').length;
        summary.etaStamped += etaStampedCount;
        const etdBatchResults = Array.isArray(result.autoStampEtdResults) ? result.autoStampEtdResults.map(item => item.result).filter(Boolean) : result.autoStampEtdResult ? [result.autoStampEtdResult] : [];
        const etdStampedCount = etdBatchResults.filter(item => item.status === 'STAMPED').length;
        const etdAlreadyStampedCount = etdBatchResults.filter(item => item.status === 'ALREADY_STAMPED').length;
        summary.etdStamped += etdStampedCount;
        summary.stamped += etaStampedCount + etdStampedCount;
        summary.alreadyStamped += etaAlreadyStampedCount + etdAlreadyStampedCount;
      } catch (error) {
        summary.failed += 1;
        summary.failures.push({ gpsIdHash: hashAuditValue(input.gpsId), error: getErrorMessage(error) });
      }
    }
    await assertVerifiedActualCurrent(realtimeSynchronization,client);
    const autoNoWorkBatch = await flushGpsNoWorkBatch(noWorkCollector, workerData);
    summary.autoNoWorkBatch = autoNoWorkBatch;
    if (autoNoWorkBatch.written > 0 || autoNoWorkBatch.alreadyFinal > 0) {
      const refreshedRealtime = await synchronizeGpsWorkerRealtime();
      summary.postNoWorkRealtimeSource = refreshedRealtime.source;
      summary.postNoWorkRealtimeSynchronized = refreshedRealtime.synchronized;
      if (refreshedRealtime.synchronized && refreshedRealtime.realtime) {
        workerData.actual = Array.isArray(refreshedRealtime.realtime.actual) ? refreshedRealtime.realtime.actual : workerData.actual;
        if (!GPS_PUSH_WORKER_ENABLED) workerData.gps = Array.isArray(refreshedRealtime.realtime.gps) ? refreshedRealtime.realtime.gps : workerData.gps;
      }
    }
    if (GPS_WORKER_ACTUAL_CACHE_ENABLED && realtimeSynchronization.verifiedRevision !== undefined && await getActualRevision(client) !== realtimeSynchronization.verifiedRevision) {
      realtimeSynchronization = await getVerifiedWorkerRealtime(workerDate,true);
      workerData.actual = realtimeSynchronization.realtime.actual;
    }
    await assertVerifiedActualCurrent(realtimeSynchronization,client);
    summary.blockedEntryRecovery = await recoverGpsBlockedEntries(workerData, workerDate);
    const postEvaluationPendingRetry = await processDuePendingGpsStamps();
    summary.postEvaluationPendingRetry = postEvaluationPendingRetry;
    const status = { enabled: true, running: true, lastCycleStartedAt: new Date(startedAt).toISOString(), lastCycleCompletedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, ...summary };
    await writeGpsWorkerStatus(status);
    console.log(JSON.stringify({ logType: 'ELIVE_GPS_WORKER', ...status }));
    return status;
  } catch (error) {
    const status = { enabled: true, running: true, lastCycleStartedAt: new Date(startedAt).toISOString(), lastCycleCompletedAt: new Date().toISOString(), durationMs: Date.now() - startedAt, error: getErrorMessage(error), autoStampSuppressed: true, ...summary };
    await writeGpsWorkerStatus(status).catch(() => {});
    console.error(JSON.stringify({ logType: 'ELIVE_GPS_WORKER', event: 'CYCLE_SUPPRESSED', ...status }));
    return status;
  } finally {
    await releaseGpsWorkerLock(client, lockToken).catch(error => console.error('Unable to release GPS Worker lock:', getErrorMessage(error)));
    gpsWorkerCycleRunning = false;
  }
}

async function runDailyPlanRetentionCycle() {
  const decision = getDailyPlanRetentionDecision(new Date());
  const empty = {
    ...decision,
    skipped: true,
    reason: null,
    planDeletedCount: 0,
    actualDeletedCount: 0,
    redisKeysDeleted: 0,
    durationMs: 0,
  };
  if (!decision.enabled) return { ...empty, reason: 'RETENTION_DISABLED' };
  if (!decision.eligibleToRun) return { ...empty, reason: 'BEFORE_20_00_BANGKOK' };
  if (dailyPlanRetentionCycleRunning) return { ...empty, reason: 'LOCAL_CYCLE_ALREADY_RUNNING' };
  const client = requireRedisClient();
  const completionKey = getDailyPlanRetentionCompletionKey(decision.operationDate);
  if (await client.exists(completionKey)) return { ...empty, reason: 'ALREADY_COMPLETED_TODAY' };
  const lockToken = randomUUID();
  const acquired = await client.set(
    DAILY_PLAN_RETENTION_LOCK_KEY,
    lockToken,
    { NX: true, EX: DAILY_PLAN_RETENTION_LOCK_SECONDS }
  );
  if (!acquired) return { ...empty, reason: 'LEADER_LOCK_NOT_ACQUIRED' };
  dailyPlanRetentionCycleRunning = true;
  const startedAt = Date.now();
  console.log(JSON.stringify({
    logType: 'ELIVE_AUTO_DELETE_RETENTION',
    event: 'AUTO_DELETE_RETENTION_STARTED',
    operationDate: decision.operationDate,
    cutoffDate: decision.cutoffDate,
    retentionDays: decision.retentionDays,
    maximumRows: DAILY_PLAN_RETENTION_MAX_ROWS,
  }));
  try {
    await waitForExistingAppsScriptReads();
    const response = await requestAppsScriptPost(
      'deleteExpiredDailyPlans',
      {
        cutoffDate: decision.cutoffDate,
        retentionDays: decision.retentionDays,
        maximumRows: DAILY_PLAN_RETENTION_MAX_ROWS,
        deletePlan: true,
        deleteActual: true,
      },
      DAILY_PLAN_RETENTION_TIMEOUT_MS
    );
    const result = response?.result || response || {};
    const failedCount = Number(result.failedCount || 0);
    if (failedCount > 0 || result.success === false) {
      throw new Error(result.message || `Retention deletion failed ${failedCount} rows.`);
    }
    clearTruckCache();
    const deletedDailyPlanCacheCount = await clearGpsWorkerDailyPlanCache();
    const deletedRealtimeCacheCount = await client.del(GPS_REALTIME_CACHE_KEY);
    const deletedCodeRuns = Array.isArray(result.deletedCodeRuns)
      ? result.deletedCodeRuns.map(normalizeCodeRun)
      : [];
    let redisKeysDeleted = 0;
    for (const codeRun of deletedCodeRuns) {
      redisKeysDeleted += await client.del([
        getGpsDwellKey(codeRun),
        getPendingStampKey(getPendingStampId('ETA', codeRun)),
        getPendingStampKey(getPendingStampId('ETD', codeRun)),
      ]);
      await client.zRem(GPS_PENDING_STAMP_SCHEDULE_KEY, [
        getPendingStampId('ETA', codeRun),
        getPendingStampId('ETD', codeRun),
      ]);
    }
    const summary = {
      ...decision,
      skipped: false,
      reason: null,
      requestedPlanCount: Number(result.requestedPlanCount || result.planRequestedCount || 0),
      requestedActualCount: Number(result.requestedActualCount || result.actualRequestedCount || 0),
      planDeletedCount: Number(result.planDeletedCount || result.deletedPlanCount || 0),
      actualDeletedCount: Number(result.actualDeletedCount || result.deletedActualCount || 0),
      failedCount,
      deletedDailyPlanCacheCount,
      deletedRealtimeCacheCount,
      redisKeysDeleted,
      durationMs: Date.now() - startedAt,
      completedAt: new Date().toISOString(),
    };
    await client.set(completionKey, JSON.stringify(summary), {
      EX: DAILY_PLAN_RETENTION_COMPLETION_TTL_SECONDS,
    });
    writeAuditLog({
      requestId: randomUUID(),
      timestamp: summary.completedAt,
      actorUsername: 'SYSTEM',
      actorRole: 'SYSTEM',
      method: 'SYSTEM',
      path: 'daily-plan-retention',
      action: 'AUTO_DELETE_RETENTION_COMPLETED',
      targetType: 'PLAN_AND_ACTUAL_RETENTION',
      targetIdHash: hashAuditValue(decision.cutoffDate),
      cutoffDate: decision.cutoffDate,
      retentionDays: decision.retentionDays,
      planDeletedCount: summary.planDeletedCount,
      actualDeletedCount: summary.actualDeletedCount,
      result: 'SUCCESS',
      statusCode: 200,
      durationMs: summary.durationMs,
      ipHash: null,
      userAgentHash: null,
    });
    console.log(JSON.stringify({
      logType: 'ELIVE_AUTO_DELETE_RETENTION',
      event: 'AUTO_DELETE_RETENTION_COMPLETED',
      ...summary,
    }));
    return summary;
  } catch (error) {
    const summary = {
      ...decision,
      skipped: false,
      reason: 'RETENTION_DELETE_FAILED',
      error: getErrorMessage(error),
      durationMs: Date.now() - startedAt,
    };
    console.error(JSON.stringify({
      logType: 'ELIVE_AUTO_DELETE_RETENTION',
      event: 'AUTO_DELETE_RETENTION_FAILED',
      ...summary,
    }));
    return summary;
  } finally {
    dailyPlanRetentionCycleRunning = false;
    await releaseRedisLock(client, DAILY_PLAN_RETENTION_LOCK_KEY, lockToken).catch(() => {});
  }
}
function scheduleNextDailyPlanRetentionCheck(delayMs = DAILY_PLAN_RETENTION_CHECK_INTERVAL_MS) {
  if (dailyPlanRetentionStopping || !DAILY_PLAN_RETENTION_ENABLED) return;
  dailyPlanRetentionTimer = setTimeout(async () => {
    try {
      await runDailyPlanRetentionCycle();
    } catch (error) {
      console.error(JSON.stringify({logType:'ELIVE_AUTO_DELETE_RETENTION',event:'CYCLE_START_FAILED',error:getErrorMessage(error)}));
    } finally {
      scheduleNextDailyPlanRetentionCheck();
    }
  }, delayMs);
  dailyPlanRetentionTimer.unref?.();
}
function startDailyPlanRetentionScheduler() {
  if (!DAILY_PLAN_RETENTION_ENABLED) {
    console.log('Daily Plan retention scheduler is disabled.');
    return;
  }
  console.log(`Daily Plan retention scheduler enabled: ${DAILY_PLAN_RETENTION_DAYS} days, 20:00 Asia/Bangkok.`);
  scheduleNextDailyPlanRetentionCheck(15000);
}
async function stopDailyPlanRetentionScheduler() {
  dailyPlanRetentionStopping = true;
  if (dailyPlanRetentionTimer) clearTimeout(dailyPlanRetentionTimer);
  const deadline = Date.now() + 15000;
  while (dailyPlanRetentionCycleRunning && Date.now() < deadline) await wait(250);
}
function getNextGpsWorkerDelay(date = new Date()) {
  const operation = getGpsOperationDecision(date);
  if (operation.mode === 'ACTIVE') return GPS_BACKGROUND_WORKER_INTERVAL_MS;
  if (operation.mode === 'CLOSEOUT') return GPS_BACKGROUND_WORKER_CLOSEOUT_INTERVAL_MS;
  return GPS_BACKGROUND_WORKER_CLOSED_INTERVAL_MS;
}
function scheduleNextGpsWorkerCycle(delayMs) {
  if (gpsWorkerStopping || !GPS_BACKGROUND_WORKER_ENABLED) return;
  gpsWorkerTimer = setTimeout(async () => {
    try {
      await runGpsBackgroundCycle();
    } catch (error) {
      console.error(JSON.stringify({logType:'ELIVE_GPS_WORKER',event:'CYCLE_START_FAILED',error:getErrorMessage(error),autoStampSuppressed:true}));
    } finally {
      scheduleNextGpsWorkerCycle(getNextGpsWorkerDelay());
    }
  }, delayMs);
  gpsWorkerTimer.unref?.();
}
function startGpsBackgroundWorker() {
  if (!GPS_BACKGROUND_WORKER_ENABLED) {
    console.log('GPS Background Worker is disabled.');
    return;
  }
  const operation = getGpsOperationDecision(new Date());
  console.log(`GPS Background Worker enabled: ACTIVE 05:50-18:00, CLOSEOUT 18:00-18:20, Sunday CLOSED, current mode ${operation.mode}.`);
  scheduleNextGpsWorkerCycle(operation.mode === 'CLOSED' ? getNextGpsWorkerDelay() : 2000);
}
async function stopGpsBackgroundWorker() {
  gpsWorkerStopping = true;
  if (gpsWorkerTimer) clearTimeout(gpsWorkerTimer);
  const deadline = Date.now() + 15000;
  while (gpsWorkerCycleRunning && Date.now() < deadline) await wait(250);
}
function waitForLoginFailure() { return wait(LOGIN_FAILURE_DELAY_MS + Math.floor(Math.random() * 250)); }
function normalizeLoginUsername(value) { const username=cleanText(value).toLowerCase(); if(!username||username.length>MAX_LOGIN_USERNAME_LENGTH) throw new Error('LOGIN_PAYLOAD_INVALID'); return username; }
function normalizeLoginPassword(value) { if(typeof value!=='string'||!value||value.length>MAX_LOGIN_PASSWORD_LENGTH) throw new Error('LOGIN_PAYLOAD_INVALID'); return value; }
function getAuthUserOverrideKey(username) {
  const normalizedUsername = cleanText(username).toLowerCase();
  return `${AUTH_USER_OVERRIDE_KEY_PREFIX}${createHash('sha256').update(normalizedUsername).digest('hex')}`;
}
async function readAuthUserOverride(username) {
  const raw = await requireRedisClient().get(getAuthUserOverrideKey(username));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    await requireRedisClient().del(getAuthUserOverrideKey(username));
    return null;
  }
}
async function getEffectiveAuthUser(username) {
  const normalizedUsername = cleanText(username).toLowerCase();
  const configuredUser = getConfiguredAuthUsers().find(item => item.username === normalizedUsername);
  if (!configuredUser) return null;
  const override = await readAuthUserOverride(normalizedUsername);
  if (!override) return { ...configuredUser, credentialVersion: 0, passwordChangedAt: null };
  return {
    ...configuredUser,
    passwordHash: cleanText(override.passwordHash).toLowerCase(),
    salt: cleanText(override.salt).toLowerCase(),
    iterations: Number(override.iterations),
    credentialVersion: Number(override.credentialVersion || 0),
    passwordChangedAt: override.passwordChangedAt || null,
  };
}
async function writeAuthUserOverride(user, passwordHash, salt) {
  const now = new Date().toISOString();
  const previous = await readAuthUserOverride(user.username);
  const record = {
    username: user.username,
    passwordHash,
    salt,
    iterations: PASSWORD_HASH_ITERATIONS,
    credentialVersion: Number(previous?.credentialVersion || user.credentialVersion || 0) + 1,
    passwordChangedAt: now,
    updatedAt: now,
  };
  await requireRedisClient().set(getAuthUserOverrideKey(user.username), JSON.stringify(record));
  return record;
}
function validateNewPassword(username, currentPassword, newPassword, confirmNewPassword) {
  if (typeof currentPassword !== 'string' || !currentPassword) throw new Error('CURRENT_PASSWORD_REQUIRED');
  if (typeof newPassword !== 'string' || typeof confirmNewPassword !== 'string') throw new Error('NEW_PASSWORD_REQUIRED');
  if (newPassword !== confirmNewPassword) throw new Error('PASSWORD_CONFIRMATION_MISMATCH');
  if (newPassword.length < PASSWORD_MIN_LENGTH || newPassword.length > PASSWORD_MAX_LENGTH) throw new Error('PASSWORD_POLICY_INVALID');
  if (newPassword === currentPassword) throw new Error('PASSWORD_UNCHANGED');
  return newPassword;
}
async function hashNewPassword(password) {
  const salt = randomBytes(32).toString('hex');
  const hash = await pbkdf2Async(password, Buffer.from(salt, 'hex'), PASSWORD_HASH_ITERATIONS, PBKDF2_KEY_LENGTH, PBKDF2_DIGEST);
  return { salt, passwordHash: hash.toString('hex') };
}
function getPasswordChangeRateLimitKey(req, username) {
  return `${PASSWORD_CHANGE_RATE_LIMIT_KEY_PREFIX}${getRateLimitKey(req, username)}`;
}
async function enforcePasswordChangeRateLimit(req, username) {
  const client = requireRedisClient();
  const key = getPasswordChangeRateLimitKey(req, username);
  const state = await getRateLimitState(client, key, PASSWORD_CHANGE_RATE_LIMIT_MAX_FAILURES);
  if (state.blocked) {
    const error = new Error('PASSWORD_CHANGE_RATE_LIMITED');
    error.retryAfterSeconds = state.retryAfterSeconds;
    throw error;
  }
  return key;
}
function getConfiguredAuthUsers() {
  const rawUsers=cleanText(process.env.ELIVE_AUTH_USERS); if(!rawUsers) throw new Error('AUTH_CONFIG_MISSING');
  let parsedUsers; try { parsedUsers=JSON.parse(rawUsers); } catch { throw new Error('AUTH_CONFIG_INVALID'); }
  if(!Array.isArray(parsedUsers)||!parsedUsers.length) throw new Error('AUTH_CONFIG_INVALID');
  const usernames=new Set(); return parsedUsers.map(user=>{ const username=cleanText(user?.username).toLowerCase(); const passwordHash=cleanText(user?.passwordHash).toLowerCase(); const salt=cleanText(user?.salt).toLowerCase(); const iterations=Number(user?.iterations); const role=cleanText(user?.role).toUpperCase(); const active=user?.active!==false; if(!username||username.length>MAX_LOGIN_USERNAME_LENGTH||!/^[a-f0-9]{64}$/.test(passwordHash)||!/^[a-f0-9]{64}$/.test(salt)||!Number.isInteger(iterations)||iterations<PBKDF2_MIN_ITERATIONS||iterations>PBKDF2_MAX_ITERATIONS||!['DEMO','TV_VIEWER','OPERATOR','PLANNER','SUPERVISOR','ADMIN'].includes(role)||usernames.has(username)) throw new Error('AUTH_CONFIG_INVALID'); usernames.add(username); return {username,passwordHash,salt,iterations,role,active}; });
}
async function verifyLoginPassword(password,user){ const calculatedHash=await pbkdf2Async(password,Buffer.from(user.salt,'hex'),user.iterations,PBKDF2_KEY_LENGTH,PBKDF2_DIGEST); const expectedHash=Buffer.from(user.passwordHash,'hex'); return expectedHash.length===calculatedHash.length&&timingSafeEqual(expectedHash,calculatedHash); }
function createLoginUserResponse(user){ return {username:user.username,role:user.role}; }

function hashSessionToken(token){ return createHash('sha256').update(token).digest('hex'); }
function parseCookies(cookieHeader){ const cookies={}; for(const part of String(cookieHeader||'').split(';')){ const i=part.indexOf('='); if(i<=0) continue; const name=part.slice(0,i).trim(); const value=part.slice(i+1).trim(); if(!name) continue; try{ cookies[name]=decodeURIComponent(value); }catch{ cookies[name]=value; } } return cookies; }
async function initializeRedis() {
  if (!REDIS_URL) throw new Error('REDIS_URL is not configured on Render.');
  redisClient = createClient({ url: REDIS_URL, socket: { connectTimeout: 10000, reconnectStrategy: retries => Math.min(250 * 2 ** retries, 5000) } });
  redisClient.on('error', error => { redisReady = false; lastRedisError = getErrorMessage(error); console.error('Redis client error:', lastRedisError); });
  redisClient.on('ready', () => { redisReady = true; lastRedisError = null; console.log('ELIVE session store is ready.'); });
  redisClient.on('end', () => { redisReady = false; console.warn('ELIVE session store connection ended.'); });
  await redisClient.connect();
  redisReady = redisClient.isReady;
}
function requireRedisClient() { if (!redisClient || !redisReady || !redisClient.isReady) throw new Error('SESSION_STORE_UNAVAILABLE'); return redisClient; }
function getSessionKey(tokenHash) { return `${SESSION_KEY_PREFIX}${tokenHash}`; }
function getSessionUserIndexKey(username) {
  return `${SESSION_USER_INDEX_PREFIX}${createHash('sha256')
    .update(cleanText(username).toLowerCase())
    .digest('hex')}`;
}

function isSessionIdleTimeoutExempt(role) {
  return SESSION_IDLE_TIMEOUT_EXEMPT_ROLES.includes(
    cleanText(role).toUpperCase()
  );
}
function getConcurrentSessionLimit(role) {
  return SESSION_LIMITS_BY_ROLE[cleanText(role).toUpperCase()] || 1;
}

function writeConcurrentSessionRevocationAudit(user, revokedCount) {
  if (!revokedCount) return;
  writeAuditLog({
    requestId: randomUUID(),
    timestamp: new Date().toISOString(),
    actorUsername: user.username,
    actorRole: user.role,
    method: 'SYSTEM',
    path: '/api/auth/login',
    action: 'SESSION_REVOKED',
    targetType: 'SESSION',
    targetIdHash: hashAuditValue(user.username),
    reason: 'CONCURRENT_SESSION_LIMIT',
    revokedCount,
    result: 'SUCCESS',
    statusCode: 200,
    durationMs: 0,
    ipHash: null,
    userAgentHash: null,
  });
}

async function enforceConcurrentSessionLimit(client, user) {
  const indexKey = getSessionUserIndexKey(user.username);
  const maximumSessions = getConcurrentSessionLimit(user.role);
  const indexedTokenHashes = await client.zRange(indexKey, 0, -1);
  const validSessions = [];

  for (const tokenHash of indexedTokenHashes) {
    const rawSession = await client.get(getSessionKey(tokenHash));
    if (!rawSession) {
      await client.zRem(indexKey, tokenHash);
      continue;
    }

    let session;
    try {
      session = JSON.parse(rawSession);
    } catch {
      await client.del(getSessionKey(tokenHash));
      await client.zRem(indexKey, tokenHash);
      continue;
    }

    if (Number(session.expiresAt || 0) <= Date.now()) {
      await client.del(getSessionKey(tokenHash));
      await client.zRem(indexKey, tokenHash);
      continue;
    }

    validSessions.push({
      tokenHash,
      createdAt: Number(session.createdAt || 0),
    });
  }

  validSessions.sort((first, second) => first.createdAt - second.createdAt);
  const sessionsToRevoke = validSessions.slice(
    0,
    Math.max(0, validSessions.length - maximumSessions)
  );

  if (sessionsToRevoke.length) {
    const transaction = client.multi();
    for (const session of sessionsToRevoke) {
      transaction.del(getSessionKey(session.tokenHash));
      transaction.zRem(indexKey, session.tokenHash);
    }
    await transaction.exec();
  }

  return sessionsToRevoke.length;
}

async function createSession(user) {
  const client = requireRedisClient();
  const token = randomBytes(48).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const session = {
    username: user.username,
    role: user.role,
    createdAt: now,
    expiresAt: now + SESSION_DURATION_MS,
    lastUserActivityAt: now,
    credentialVersion: Number(user.credentialVersion || 0),
  };
  const indexKey = getSessionUserIndexKey(user.username);

  await client
    .multi()
    .set(getSessionKey(tokenHash), JSON.stringify(session), {
      EX: SESSION_TTL_SECONDS,
    })
    .zAdd(indexKey, [{ score: now, value: tokenHash }])
    .expire(indexKey, SESSION_TTL_SECONDS)
    .exec();

  const revokedCount = await enforceConcurrentSessionLimit(client, user);
  writeConcurrentSessionRevocationAudit(user, revokedCount);

  return { token, session };
}

async function getIndexedUserSessions(client, username) {
  const indexKey = getSessionUserIndexKey(username);
  const tokenHashes = await client.zRange(indexKey, 0, -1);
  const sessions = [];

  for (const tokenHash of tokenHashes) {
    const rawSession = await client.get(getSessionKey(tokenHash));
    if (!rawSession) {
      await client.zRem(indexKey, tokenHash);
      continue;
    }

    let session;
    try {
      session = JSON.parse(rawSession);
    } catch {
      await client.del(getSessionKey(tokenHash));
      await client.zRem(indexKey, tokenHash);
      continue;
    }

    sessions.push({ tokenHash, session });
  }

  return { indexKey, sessions };
}

async function listActiveSessions() {
  const client = requireRedisClient();
  const configuredUsers = getConfiguredAuthUsers();
  const users = [];
  let activeSessionCount = 0;

  for (const user of configuredUsers) {
    const { sessions } = await getIndexedUserSessions(client, user.username);
    const activeSessions = sessions
      .map(item => ({
        createdAt: Number(item.session?.createdAt || 0),
        expiresAt: Number(item.session?.expiresAt || 0),
      }))
      .filter(item => item.expiresAt > Date.now())
      .sort((first, second) => first.createdAt - second.createdAt);

    if (!activeSessions.length) continue;
    activeSessionCount += activeSessions.length;
    users.push({
      username: user.username,
      role: user.role,
      accountActive: user.active,
      activeSessionCount: activeSessions.length,
      oldestSessionCreatedAt: new Date(
        activeSessions[0].createdAt
      ).toISOString(),
      newestSessionCreatedAt: new Date(
        activeSessions[activeSessions.length - 1].createdAt
      ).toISOString(),
      nearestExpiryAt: new Date(
        Math.min(...activeSessions.map(item => item.expiresAt))
      ).toISOString(),
    });
  }

  users.sort((first, second) => first.username.localeCompare(second.username));
  return {
    activeUserCount: users.length,
    activeSessionCount,
    users,
  };
}

async function revokeUserSessions(username, excludedTokenHash = null) {
  const client = requireRedisClient();
  const normalizedUsername = normalizeLoginUsername(username);
  const { indexKey, sessions } = await getIndexedUserSessions(
    client,
    normalizedUsername
  );
  const sessionsToRevoke = sessions.filter(
    item => item.tokenHash !== excludedTokenHash
  );

  if (!sessionsToRevoke.length) {
    return { username: normalizedUsername, revokedCount: 0 };
  }

  const transaction = client.multi();
  for (const item of sessionsToRevoke) {
    transaction.del(getSessionKey(item.tokenHash));
    transaction.zRem(indexKey, item.tokenHash);
  }
  await transaction.exec();

  return {
    username: normalizedUsername,
    revokedCount: sessionsToRevoke.length,
  };
}

async function revokeAllSessions(excludedTokenHash = null) {
  const client = requireRedisClient();
  let cursor = '0';
  let revokedCount = 0;

  do {
    const result = await client.scan(cursor, {
      MATCH: `${SESSION_USER_INDEX_PREFIX}*`,
      COUNT: 100,
    });
    cursor = String(result.cursor);

    for (const indexKey of result.keys) {
      const tokenHashes = await client.zRange(indexKey, 0, -1);
      const transaction = client.multi();
      let operationCount = 0;

      for (const tokenHash of tokenHashes) {
        if (tokenHash === excludedTokenHash) continue;
        transaction.del(getSessionKey(tokenHash));
        transaction.zRem(indexKey, tokenHash);
        revokedCount += 1;
        operationCount += 2;
      }

      if (operationCount > 0) await transaction.exec();
    }
  } while (cursor !== '0');

  return { revokedCount };
}

async function getCurrentSessionUser(session) {
  const username = cleanText(session?.username).toLowerCase();
  const sessionRole = cleanText(session?.role).toUpperCase();
  const user = await getEffectiveAuthUser(username);
  if (!user || !user.active) {
    return { valid: false, reason: 'ACCOUNT_INACTIVE_OR_REMOVED', user: null };
  }
  if (user.role !== sessionRole) {
    return { valid: false, reason: 'ACCOUNT_ROLE_CHANGED', user };
  }
  if (Number(session?.credentialVersion || 0) !== Number(user.credentialVersion || 0)) {
    return { valid: false, reason: 'CREDENTIAL_VERSION_CHANGED', user };
  }
  return { valid: true, reason: null, user };
}
async function getSessionFromRequest(req) {
  const token=parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME]; if(!token) return null;
  const client=requireRedisClient(); const tokenHash=hashSessionToken(token); const raw=await client.get(getSessionKey(tokenHash)); if(!raw) return null;
  let session; try { session=JSON.parse(raw); } catch { await client.del(getSessionKey(tokenHash)); return null; }
  if(!session?.username||!session?.role||!Number.isFinite(Number(session.expiresAt))||Number(session.expiresAt)<=Date.now()){ await client.del(getSessionKey(tokenHash)); return null; }

  const normalizedSession = {
    ...session,
    username: cleanText(session.username).toLowerCase(),
    role: cleanText(session.role).toUpperCase(),
    createdAt: Number(session.createdAt || 0),
    expiresAt: Number(session.expiresAt),
    lastUserActivityAt: Number(session.lastUserActivityAt || session.createdAt || 0),
    idleTimeoutExempt: isSessionIdleTimeoutExempt(session.role),
    credentialVersion: Number(session.credentialVersion || 0),
    lastReauthenticatedAt: Number(session.lastReauthenticatedAt || 0),
    passwordChangedAt: session.passwordChangedAt || null,
  };
  const idleDurationMs = Date.now() - normalizedSession.lastUserActivityAt;
  const idleTimeoutExempt = isSessionIdleTimeoutExempt(normalizedSession.role);
  if (!idleTimeoutExempt && idleDurationMs >= SESSION_IDLE_TIMEOUT_MS) {
    await client
      .multi()
      .del(getSessionKey(tokenHash))
      .zRem(getSessionUserIndexKey(normalizedSession.username), tokenHash)
      .exec();
    return {
      tokenHash,
      session: normalizedSession,
      invalidReason: 'IDLE_TIMEOUT',
    };
  }

  const accountValidation = await getCurrentSessionUser(normalizedSession);

  if (!accountValidation.valid) {
    await client
      .multi()
      .del(getSessionKey(tokenHash))
      .zRem(getSessionUserIndexKey(normalizedSession.username), tokenHash)
      .exec();
    return {
      tokenHash,
      session: normalizedSession,
      invalidReason: accountValidation.reason,
    };
  }

  return { tokenHash, session: normalizedSession, invalidReason: null };
}
async function recordSessionUserActivity(tokenHash, session) {
  const client = requireRedisClient();
  const sessionKey = getSessionKey(tokenHash);
  const rawCurrentSession = await client.get(sessionKey);
  if (!rawCurrentSession) throw new Error('SESSION_NOT_FOUND');
  let currentSession;
  try {
    currentSession = JSON.parse(rawCurrentSession);
  } catch {
    await client.del(sessionKey);
    throw new Error('SESSION_INVALID');
  }
  const now = Date.now();
  const expiresAt = Number(currentSession.expiresAt || session.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    await client.del(sessionKey);
    throw new Error('SESSION_EXPIRED');
  }
  const updatedSession = {
    ...currentSession,
    ...session,
    credentialVersion: Number(currentSession.credentialVersion ?? session.credentialVersion ?? 0),
    lastReauthenticatedAt: Number(currentSession.lastReauthenticatedAt ?? session.lastReauthenticatedAt ?? 0),
    passwordChangedAt: currentSession.passwordChangedAt ?? session.passwordChangedAt ?? null,
    lastUserActivityAt: now,
    expiresAt,
  };
  const remainingTtlSeconds = Math.max(1, Math.ceil((expiresAt - now) / 1000));
  await client.set(sessionKey, JSON.stringify(updatedSession), { EX: remainingTtlSeconds });
  return updatedSession;
}

function setSessionCookie(res,token){ res.cookie(SESSION_COOKIE_NAME,token,{httpOnly:true,secure:true,sameSite:'none',path:'/',maxAge:SESSION_DURATION_MS}); }
function clearSessionCookie(res){ res.clearCookie(SESSION_COOKIE_NAME,{httpOnly:true,secure:true,sameSite:'none',path:'/'}); }
function createSessionResponse(session){ return {username:session.username,role:session.role,expiresAt:new Date(session.expiresAt).toISOString()}; }
async function deleteSession(tokenHash, session = null) {
  const client = requireRedisClient();
  const transaction = client.multi().del(getSessionKey(tokenHash));
  if (session?.username) {
    transaction.zRem(getSessionUserIndexKey(session.username), tokenHash);
  }
  await transaction.exec();
}
async function requireAuthentication(req,res,next){
  try {
    const record=await getSessionFromRequest(req);
    if(!record || record.invalidReason){
      if (record?.invalidReason) writeSessionRevocationAudit(req, record);
      clearSessionCookie(res);
      return res.status(401).json({
        success:false,
        authenticated:false,
        error: record?.invalidReason === 'ACCOUNT_ROLE_CHANGED'
          ? 'Account permission changed. Please sign in again.'
          : record?.invalidReason === 'IDLE_TIMEOUT'
            ? 'Session expired due to inactivity. Please sign in again.'
            : 'Authentication required.'
      });
    }
    req.auth={...record.session,username:record.session.username,role:record.session.role,createdAt:record.session.createdAt,expiresAt:record.session.expiresAt,lastUserActivityAt:record.session.lastUserActivityAt,credentialVersion:Number(record.session.credentialVersion || 0),lastReauthenticatedAt:Number(record.session.lastReauthenticatedAt || 0),passwordChangedAt:record.session.passwordChangedAt || null}; req.authSessionTokenHash=record.tokenHash; return next();
  } catch(error){
    const errorCode=getErrorMessage(error);
    if(errorCode==='SESSION_STORE_UNAVAILABLE') return res.status(503).json({success:false,error:'Session service is temporarily unavailable.'});
    if(errorCode==='AUTH_CONFIG_MISSING'||errorCode==='AUTH_CONFIG_INVALID') return res.status(503).json({success:false,error:'Authentication service is not configured.'});
    return next(error);
  }
}
function normalizeRoleName(value) {
  const role = cleanText(value).toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(ROLE_LEVELS, role)) {
    throw new Error('ROLE_INVALID');
  }
  return role;
}

function requireMinimumRole(requiredRole) {
  const normalizedRequiredRole = normalizeRoleName(requiredRole);
  return (req, res, next) => {
    if (!req.auth) {
      return res.status(401).json({
        success: false,
        authenticated: false,
        error: 'Authentication required.',
      });
    }

    const currentRoleLevel = ROLE_LEVELS[req.auth.role] || 0;
    const requiredRoleLevel = ROLE_LEVELS[normalizedRequiredRole];
    if (currentRoleLevel < requiredRoleLevel) {
      return res.status(403).json({
        success: false,
        authenticated: true,
        authorized: false,
        error: 'Insufficient permission.',
        requiredRole: normalizedRequiredRole,
      });
    }

    req.authorization = {
      requiredRole: normalizedRequiredRole,
      currentRole: req.auth.role,
    };
    return next();
  };
}


function requirePermission(permission) {
  const normalizedPermission = cleanText(permission).toUpperCase();
  return (req, res, next) => {
    if (!req.auth) {
      return res.status(401).json({ success: false, authenticated: false, error: 'Authentication required.' });
    }
    if (!roleHasPermission(req.auth.role, normalizedPermission)) {
      return res.status(403).json({
        success: false,
        authenticated: true,
        authorized: false,
        error: 'Insufficient permission.',
        requiredPermission: normalizedPermission,
      });
    }
    req.authorization = { requiredPermission: normalizedPermission, currentRole: req.auth.role };
    return next();
  };
}
function validateAppsScriptUrl() {
  if (!APPS_SCRIPT_URL) {
    throw new Error('APPS_SCRIPT_URL is not configured on Render.');
  }

  if (!APPS_SCRIPT_URL.startsWith('https://script.google.com/macros/s/')) {
    throw new Error(
      'APPS_SCRIPT_URL must start with https://script.google.com/macros/s/'
    );
  }

  if (!APPS_SCRIPT_URL.endsWith('/exec')) {
    throw new Error('APPS_SCRIPT_URL must end with /exec');
  }

  if (APPS_SCRIPT_URL.includes('script.googleusercontent.com')) {
    throw new Error(
      'APPS_SCRIPT_URL must use the permanent script.google.com deployment URL.'
    );
  }
}

function getMaskedAppsScriptUrl() {
  if (!APPS_SCRIPT_URL) return 'NOT_CONFIGURED';
  if (APPS_SCRIPT_URL.length <= 45) return 'CONFIGURED';

  return APPS_SCRIPT_URL.slice(0, 34) + '...' + APPS_SCRIPT_URL.slice(-12);
}

function getTruckCacheAgeMs() {
  if (!truckDataCache || truckDataCacheTime <= 0) return null;
  return Date.now() - truckDataCacheTime;
}

function hasFreshTruckCache() {
  const age = getTruckCacheAgeMs();
  return age !== null && age <= FRESH_CACHE_DURATION_MS;
}

function hasUsableStaleTruckCache() {
  const age = getTruckCacheAgeMs();
  return age !== null && age <= STALE_CACHE_DURATION_MS;
}

function getMasterPlanCacheAgeMs() {
  if (!masterPlanCache || masterPlanCacheTime <= 0) return null;
  return Date.now() - masterPlanCacheTime;
}

function hasFreshMasterPlanCache() {
  const age = getMasterPlanCacheAgeMs();
  return age !== null && age <= MASTER_PLAN_CACHE_DURATION_MS;
}

function hasUsableStaleMasterPlanCache() {
  const age = getMasterPlanCacheAgeMs();
  return age !== null && age <= STALE_CACHE_DURATION_MS;
}

function clearTruckCache() {
  truckDataCache = null;
  truckDataCacheTime = 0;
}

function clearMasterPlanCache() {
  masterPlanCache = null;
  masterPlanCacheTime = 0;
}

function getResponsePreview(responseText) {
  return String(responseText || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function parseJsonText(responseText, errorMessage) {
  try {
    return JSON.parse(responseText);
  } catch {
    throw new Error(errorMessage);
  }
}

async function fetchWithTimeout(url, options, timeoutMilliseconds) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMilliseconds);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

function validateAppsScriptResponse(data, action) {
  if (!data || typeof data !== 'object') {
    throw new Error(`Google Apps Script ${action} returned no data.`);
  }

  if (data.error) {
    throw new Error(String(data.error));
  }

  if (data.success === false) {
    throw new Error(String(data.error || `${action} was not successful.`));
  }

  if (
    data.status &&
    data.status !== 'success' &&
    data.status !== 'validation_error'
  ) {
    throw new Error(
      String(data.error || `${action} did not return success status.`)
    );
  }
}

function recordAppsScriptSuccess() {
  lastAppsScriptSuccessTime = new Date().toISOString();
  lastAppsScriptErrorTime = null;
  lastAppsScriptError = null;
}

function recordAppsScriptError(error) {
  lastAppsScriptError = getErrorMessage(error);
  lastAppsScriptErrorTime = new Date().toISOString();
}

function isRetryableAppsScriptError(error) {
  const message = getErrorMessage(error).toLowerCase();
  return !NON_RETRYABLE_APPS_SCRIPT_ERROR_PATTERNS.some(pattern =>
    message.includes(pattern)
  );
}

function validateAppsScriptSharedSecret() {
  if (!APPS_SCRIPT_SHARED_SECRET || APPS_SCRIPT_SHARED_SECRET.length < 32) {
    throw new Error('APPS_SCRIPT_SHARED_SECRET must contain at least 32 characters.');
  }
}
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}
function createAppsScriptSignature(method, action, payload) {
  validateAppsScriptSharedSecret();
  const timestamp=String(Date.now());
  const nonce=randomBytes(24).toString('hex');
  const payloadHash=createHash('sha256').update(stableStringify(payload)).digest('hex');
  const canonicalText=[String(method).toUpperCase(),timestamp,nonce,String(action),payloadHash].join('\n');
  const signature=createHmac('sha256',APPS_SCRIPT_SHARED_SECRET).update(canonicalText).digest('hex');
  return {timestamp,nonce,signature};
}
async function releaseRedisLock(client, key, token) {
  await client.eval(
    "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
    { keys: [key], arguments: [token] }
  );
}
async function waitForAppsScriptMutationToFinish() {
  const client = requireRedisClient();
  const deadline = Date.now() + APPS_SCRIPT_MUTATION_WAIT_MS;
  while (await client.exists(APPS_SCRIPT_MUTATION_LOCK_KEY)) {
    if (Date.now() >= deadline) throw new Error('APPS_SCRIPT_MUTATION_WAIT_TIMEOUT');
    await wait(APPS_SCRIPT_MUTATION_POLL_MS);
  }
}
async function acquireAppsScriptMutationLock(action) {
  const client = requireRedisClient();
  const token = randomUUID();
  const deadline = Date.now() + APPS_SCRIPT_MUTATION_WAIT_MS;
  while (Date.now() < deadline) {
    const acquired = await client.set(
      APPS_SCRIPT_MUTATION_LOCK_KEY,
      JSON.stringify({ token, action, startedAt: new Date().toISOString() }),
      { NX: true, EX: APPS_SCRIPT_MUTATION_LOCK_SECONDS }
    );
    if (acquired) return { client, token, action };
    await wait(APPS_SCRIPT_MUTATION_POLL_MS);
  }
  throw new Error('APPS_SCRIPT_MUTATION_LOCK_TIMEOUT');
}
async function releaseAppsScriptMutationLock(lock) {
  if (!lock) return;
  const raw = await lock.client.get(APPS_SCRIPT_MUTATION_LOCK_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    if (parsed.token !== lock.token) return;
  } catch {
    return;
  }
  await releaseRedisLock(lock.client, APPS_SCRIPT_MUTATION_LOCK_KEY, raw);
}
async function waitForAppsScriptGetQueueToDrain() {
  const client = requireRedisClient();
  const deadline = Date.now() + APPS_SCRIPT_GET_WAIT_MS;
  while (await client.exists(APPS_SCRIPT_GET_LOCK_KEY)) {
    if (Date.now() >= deadline) {
      throw new Error('APPS_SCRIPT_GET_DRAIN_TIMEOUT');
    }
    await wait(APPS_SCRIPT_GET_POLL_MS);
  }
}
async function waitForExistingAppsScriptReads() {
  const pendingReads = [truckDataRequestPromise, masterPlanRequestPromise].filter(Boolean);
  if (!pendingReads.length) return;
  await Promise.allSettled(pendingReads);
}

function getAppsScriptGetCircuitKey(action) {
  return `${APPS_SCRIPT_GET_CIRCUIT_PREFIX}${cleanText(action)}`;
}
async function assertAppsScriptGetCircuitIsClosed(action) {
  const client = requireRedisClient();
  const key = getAppsScriptGetCircuitKey(action);
  const raw = await client.get(key);
  if (!raw) return;
  try {
    const state = JSON.parse(raw);
    const failureCount = Number(state.failureCount || 0);
    const retryAfterMs = Math.max(0, Number(state.openedUntilMs || 0) - Date.now());
    if (failureCount >= APPS_SCRIPT_GET_CIRCUIT_FAILURE_THRESHOLD && retryAfterMs > 0) {
      const error = new Error(`APPS_SCRIPT_GET_CIRCUIT_OPEN:${action}`);
      error.retryAfterMs = retryAfterMs;
      throw error;
    }
    if (retryAfterMs <= 0) await client.del(key);
  } catch (error) {
    if (getErrorMessage(error).startsWith('APPS_SCRIPT_GET_CIRCUIT_OPEN:')) throw error;
    await client.del(key);
  }
}
async function recordAppsScriptGetCircuitSuccess(action) {
  await requireRedisClient().del(getAppsScriptGetCircuitKey(action));
}
async function recordAppsScriptGetCircuitFailure(action) {
  const client = requireRedisClient();
  const key = getAppsScriptGetCircuitKey(action);
  const raw = await client.get(key);
  let failureCount = 0;
  if (raw) {
    try {
      failureCount = Number(JSON.parse(raw).failureCount || 0);
    } catch {
      failureCount = 0;
    }
  }
  failureCount += 1;
  const openedUntilMs = failureCount >= APPS_SCRIPT_GET_CIRCUIT_FAILURE_THRESHOLD
    ? Date.now() + APPS_SCRIPT_GET_CIRCUIT_COOLDOWN_SECONDS * 1000
    : 0;
  await client.set(
    key,
    JSON.stringify({ failureCount, openedUntilMs, updatedAt: new Date().toISOString() }),
    { EX: APPS_SCRIPT_GET_CIRCUIT_COOLDOWN_SECONDS }
  );
}
async function acquireAppsScriptGetLock(action) {
  const client = requireRedisClient();
  const token = randomUUID();
  const isGpsRealtime = action === 'getGpsWorkerRealtime' || action === 'getGpsWorkerActual';
  if (isGpsRealtime) {
    await client.set(
      APPS_SCRIPT_GPS_WAITING_KEY,
      JSON.stringify({ action, queuedAt: new Date().toISOString() }),
      { EX: APPS_SCRIPT_GPS_WAITING_TTL_SECONDS }
    );
  }
  const deadline = Date.now() + APPS_SCRIPT_GET_WAIT_MS;
  try {
    while (Date.now() < deadline) {
      if (
        !isGpsRealtime &&
        action === 'getTrucks' &&
        await client.exists(APPS_SCRIPT_GPS_WAITING_KEY)
      ) {
        await wait(APPS_SCRIPT_GET_POLL_MS);
        continue;
      }
      const lockValue = JSON.stringify({ token, action, startedAt: new Date().toISOString() });
      const acquired = await client.set(
        APPS_SCRIPT_GET_LOCK_KEY,
        lockValue,
        { NX: true, EX: APPS_SCRIPT_GET_LOCK_SECONDS }
      );
      if (acquired) {
        console.log(JSON.stringify({
          logType: 'ELIVE_APPS_SCRIPT_GET_QUEUE',
          event: 'LOCK_ACQUIRED',
          action,
        }));
        return { client, action, lockValue, isGpsRealtime };
      }
      await wait(APPS_SCRIPT_GET_POLL_MS);
    }
    throw new Error(`APPS_SCRIPT_GET_LOCK_TIMEOUT:${action}`);
  } catch (error) {
    if (isGpsRealtime) await client.del(APPS_SCRIPT_GPS_WAITING_KEY).catch(() => {});
    throw error;
  }
}
async function releaseAppsScriptGetLock(lock) {
  if (!lock) return;
  await releaseRedisLock(
    lock.client,
    APPS_SCRIPT_GET_LOCK_KEY,
    lock.lockValue
  ).catch(() => {});
  if (lock.isGpsRealtime) {
    await lock.client.del(APPS_SCRIPT_GPS_WAITING_KEY).catch(() => {});
  }
  console.log(JSON.stringify({
    logType: 'ELIVE_APPS_SCRIPT_GET_QUEUE',
    event: 'LOCK_RELEASED',
    action: lock.action,
  }));
}
async function requestAppsScriptGet(action, parameters = {}) {
  validateAppsScriptUrl();
  await waitForAppsScriptMutationToFinish();
  await assertAppsScriptGetCircuitIsClosed(action);
  const getLock = await acquireAppsScriptGetLock(action);
  try {
    const signedParameters = {};
    for (const [key, value] of Object.entries(parameters)) {
      if (value !== undefined && value !== null) signedParameters[key] = String(value);
    }
    const requestTimeoutMilliseconds = action === 'getTrucks'
      ? APPS_SCRIPT_GET_TRUCKS_TIMEOUT_MS
      : APPS_SCRIPT_TIMEOUT_MS;
    const maximumAttempts = action === 'getTrucks'
      ? APPS_SCRIPT_GET_TRUCKS_MAX_ATTEMPTS
      : APPS_SCRIPT_MAX_ATTEMPTS;
    let finalError = null;
    for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
      try {
        const auth = createAppsScriptSignature('GET', action, signedParameters);
        const queryData = {
          action,
          ...signedParameters,
          authTimestamp: auth.timestamp,
          authNonce: auth.nonce,
          authSignature: auth.signature,
          t: String(Date.now()),
        };
        const requestUrl = `${APPS_SCRIPT_URL}?${new URLSearchParams(queryData).toString()}`;
        console.log(`Calling Apps Script GET ${action}, attempt ${attempt}`);
        const response = await fetchWithTimeout(
          requestUrl,
          {
            method: 'GET',
            redirect: 'follow',
            headers: {
              Accept: 'application/json',
              'User-Agent': `ELIVE-API/${API_VERSION}.0`,
            },
            cache: 'no-store',
          },
          requestTimeoutMilliseconds
        );
        const responseText = await response.text();
        if (response.ok) {
          const data = parseJsonText(
            responseText,
            `Google Apps Script ${action} returned invalid JSON.`
          );
          validateAppsScriptResponse(data, action);
          recordAppsScriptSuccess();
          await recordAppsScriptGetCircuitSuccess(action);
          return data;
        }
        finalError = new Error(`Google Apps Script returned HTTP ${response.status}.`);
        console.error(`Apps Script GET ${action} failed:`, {
          attempt,
          status: response.status,
          responsePreview: getResponsePreview(responseText),
        });
        const contentType = cleanText(response.headers.get('content-type')).toLowerCase();
        const looksLikeHtml = contentType.includes('text/html') || /^\s*<!doctype html/i.test(responseText);
        const retryableTransient404 = response.status === 404 && looksLikeHtml;
        if (!RETRYABLE_STATUS_CODES.has(response.status) && !retryableTransient404) break;
      } catch (error) {
        finalError = error;
        console.error(`Apps Script GET ${action} connection error:`, {
          attempt,
          error: getErrorMessage(error),
        });
        if (!isRetryableAppsScriptError(error)) break;
      }
      if (attempt < maximumAttempts) {
        await wait(attempt === 1 ? 1000 : 2500);
      }
    }
    const error = finalError || new Error(`${action} request failed.`);
    await recordAppsScriptGetCircuitFailure(action);
    recordAppsScriptError(error);
    throw error;
  } finally {
    await releaseAppsScriptGetLock(getLock);
  }
}

/*
 * Mutation requests are sent once only. Do not retry automatically because
 * the first request may already have changed Google Sheets successfully.
 */
// V104: opt-in, Sheets remains authoritative. Never promote a cache to verified status.
const PLAN_REMARK_WRITE_THROUGH_ENABLED = process.env.PLAN_REMARK_WRITE_THROUGH_ENABLED === 'true';
const PLAN_REMARK_ACTIONS = new Set(['cancelPlan', 'restorePlan']);
function makePlanRemarkCachePatch(raw, date, codeRun, previousRemark, remark) {
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || !Array.isArray(rows[0])) return null;
  const c = getPlanColumnIndexes(rows);
  const matches = rows.slice(1).filter(row => Array.isArray(row) && cleanText(row[c.code]).toUpperCase() === codeRun);
  if (matches.length !== 1) return null;
  const row = matches[0];
  if (row.length <= c.remark || parseSheetDateText(row[c.date]) !== date || (cleanText(row[c.remark]).toUpperCase() || 'REGULAR') !== previousRemark) return null;
  row[c.remark] = remark;
  return JSON.stringify(rows);
}
async function applyConfirmedPlanRemark(lock, action, payload, data) {
  const codeRun = normalizeCodeRun(payload.codeRun);
  const date = validateDateText(data.planDate, 'planDate');
  const remark = cleanText(data.remark).toUpperCase();
  const previous = cleanText(data.previousRemark).toUpperCase();
  const expected = action === 'cancelPlan' ? 'CANCEL' : payload.restoreAs;
  if (data.success !== true || cleanText(data.codeRun).toUpperCase() !== codeRun || remark !== expected || !previous) return false;
  const key = getGpsDailyPlanCacheKey(date);
  const raw = await lock.client.get(key);
  if (!raw) return false;
  const next = makePlanRemarkCachePatch(raw, date, codeRun, previous, remark);
  if (!next) return false;
  const changed = await lock.client.eval(`
    local lock = redis.call('GET', KEYS[1]);
    if not lock or cjson.decode(lock).token ~= ARGV[1] then return 0 end;
    if redis.call('GET', KEYS[2]) ~= ARGV[2] then return 0 end;
    if redis.call('PTTL', KEYS[2]) <= 0 then return 0 end;
    redis.call('SET', KEYS[2], ARGV[3], 'KEEPTTL');
    return 1;
  `, { keys: [APPS_SCRIPT_MUTATION_LOCK_KEY, key], arguments: [lock.token, raw, next] });
  return Number(changed) === 1;
}
async function reconcilePlanRemarkCache(lock, action, payload, data) {
  let patched = false;
  try { if (data) patched = await applyConfirmedPlanRemark(lock, action, payload, data); }
  catch (error) { console.warn('Plan remark cache patch skipped:', getErrorMessage(error)); }
  clearTruckCache();
  if (!patched) await clearGpsWorkerDailyPlanCache();
  console.log(JSON.stringify({ logType:'ELIVE_PLAN_REMARK_CACHE', action, event:patched?'CACHE_PATCHED':'CACHE_INVALIDATED' }));
}
async function requestAppsScriptPost(action, payload = {}, timeoutMilliseconds = APPS_SCRIPT_TIMEOUT_MS) {
  validateAppsScriptUrl();
  let mutationLock = null;
  const patchRemark = PLAN_REMARK_WRITE_THROUGH_ENABLED && PLAN_REMARK_ACTIONS.has(action);
  let postDispatched = false;
  let confirmedResult = null;
  try {
    mutationLock = await acquireAppsScriptMutationLock(action);
    // Invalidate before sending any mutation, including uncertain/failed writes.
    await mutationLock.client.incr(GPS_WORKER_ACTUAL_REVISION_KEY);
    await mutationLock.client.del(GPS_WORKER_ACTUAL_KEY);
    if ((GPS_WORKER_PLAN_CACHE_ENABLED || PLAN_REMARK_WRITE_THROUGH_ENABLED) && GPS_WORKER_PLAN_MUTATIONS.has(action)) await mutationLock.client.incr(GPS_WORKER_PLAN_REVISION_KEY);
    await waitForAppsScriptGetQueueToDrain();
    await wait(APPS_SCRIPT_POST_SETTLE_MS);
    console.log(JSON.stringify({
      logType: 'ELIVE_APPS_SCRIPT_POST_QUEUE',
      event: 'POST_LOCK_ACQUIRED',
      action,
    }));
    console.log(`Calling Apps Script POST ${action}, single attempt`);
    const signedPayload = JSON.parse(JSON.stringify({ action, ...payload }));
    const auth = createAppsScriptSignature('POST', action, signedPayload);
    postDispatched = true;
    const response = await fetchWithTimeout(
      APPS_SCRIPT_URL,
      {
        method: 'POST',
        redirect: 'follow',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
          Accept: 'application/json',
          'User-Agent': `ELIVE-API/${API_VERSION}.0`,
        },
        body: JSON.stringify({ ...signedPayload, _auth: auth }),
        cache: 'no-store',
      },
      timeoutMilliseconds
    );
    const responseText = await response.text();
    if (!response.ok) {
      throw new Error(`Google Apps Script returned HTTP ${response.status}. Response: ${getResponsePreview(responseText)}`);
    }
    const data = parseJsonText(responseText, `Google Apps Script ${action} returned invalid JSON.`);
    validateAppsScriptResponse(data, action);
    confirmedResult = data;
    recordAppsScriptSuccess();
    return data;
  } catch (error) {
    console.error(`Apps Script POST ${action} failed without retry:`, { error: getErrorMessage(error) });
    recordAppsScriptError(error);
    throw error;
  } finally {
    if (mutationLock) {
      await wait(APPS_SCRIPT_POST_SETTLE_MS).catch(() => {});
      if ((GPS_WORKER_PLAN_CACHE_ENABLED || PLAN_REMARK_WRITE_THROUGH_ENABLED) && GPS_WORKER_PLAN_MUTATIONS.has(action)) {
        await mutationLock.client.incr(GPS_WORKER_PLAN_REVISION_KEY).catch(error => console.error('Worker plan revision invalidation failed:', getErrorMessage(error)));
      }
      try {
        if (patchRemark && postDispatched) await reconcilePlanRemarkCache(mutationLock, action, payload, confirmedResult);
      } finally {
      await releaseAppsScriptMutationLock(mutationLock).catch(error => {
        console.error('Unable to release Apps Script POST lock:', getErrorMessage(error));
      });
      console.log(JSON.stringify({
        logType: 'ELIVE_APPS_SCRIPT_POST_QUEUE',
        event: 'POST_LOCK_RELEASED',
        action,
      }));
      }
    }
  }
}

function validateDateText(value, fieldName) {
  const dateText = cleanText(value);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText)) {
    throw new Error(`${fieldName} must use yyyy-MM-dd format.`);
  }

  const [year, month, day] = dateText.split('-').map(Number);
  const date = new Date(year, month - 1, day);

  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    throw new Error(`${fieldName} is invalid.`);
  }

  return dateText;
}

function normalizeTimeText(value, fieldName) {
  const text = cleanText(value);
  const match = text.match(/^(\d{1,2}):(\d{2})$/);

  if (!match) {
    throw new Error(`${fieldName} must use HH:mm format.`);
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);

  if (
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    throw new Error(`${fieldName} is invalid.`);
  }

  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function normalizeWorkingDays(value) {
  const input = Array.isArray(value) ? value : [1, 2, 3, 4, 5, 6];

  return [...new Set(input.map(Number))]
    .filter(day => Number.isInteger(day) && day >= 1 && day <= 7)
    .sort((first, second) => first - second);
}

function normalizeTemplateRows(value) {
  if (!Array.isArray(value)) return [];

  if (value.length > MAX_UPLOAD_ROWS) {
    throw new Error(`Uploaded Plan cannot exceed ${MAX_UPLOAD_ROWS} rows.`);
  }

  return value
    .map(row => ({
      route: cleanText(row?.route),
      company: cleanText(row?.company),
      truckName: cleanText(row?.truckName),
      truckType: cleanText(row?.truckType),
      driverName: cleanText(row?.driverName),
      telDriver: cleanText(row?.telDriver),
      project: cleanText(row?.project),
      dropPoint: cleanText(row?.dropPoint),
      planEta: cleanText(row?.planEta),
      planEtd: cleanText(row?.planEtd),
    }))
    .filter(row => Object.values(row).some(item => item !== ''));
}

function validatePlanPeriodRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Request body is required.');
  }

  const startDate = validateDateText(body.startDate, 'startDate');
  const endDate = validateDateText(body.endDate, 'endDate');

  if (endDate < startDate) {
    throw new Error('endDate must not be earlier than startDate.');
  }

  const workingDays = normalizeWorkingDays(body.workingDays);
  if (!workingDays.length) {
    throw new Error('At least one working day is required.');
  }

  const source =
    body.source === 'uploaded-file' ? 'uploaded-file' : 'master-plan';

  const templateRows =
    source === 'uploaded-file'
      ? normalizeTemplateRows(body.templateRows)
      : undefined;

  if (source === 'uploaded-file' && !templateRows.length) {
    throw new Error('Uploaded file has no valid Plan rows.');
  }

  return {
    startDate,
    endDate,
    workingDays,
    source,
    templateRows,
    fileName: body.fileName ? cleanText(body.fileName) : undefined,
  };
}

function normalizeEditablePlan(body, options = {}) {
  const source =
    body?.plan && typeof body.plan === 'object' ? body.plan : body;

  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('Plan data is required.');
  }

  const plan = {
    date: validateDateText(source.date, 'date'),
    route: cleanText(source.route),
    company: cleanText(source.company),
    truckName: cleanText(source.truckName),
    truckType: cleanText(source.truckType),
    driverName: cleanText(source.driverName),
    telDriver: cleanText(source.telDriver),
    project: cleanText(source.project),
    dropPoint: cleanText(source.dropPoint),
    planEta: normalizeTimeText(source.planEta, 'Plan ETA'),
    planEtd: normalizeTimeText(source.planEtd, 'Plan ETD'),
    groupCode: cleanText(source.groupCode || source.GroupCode || source.group_code).toUpperCase(),
    remark:
      source.remark === undefined
        ? undefined
        : cleanText(source.remark).toUpperCase(),
    workDetail: cleanText(source.workDetail),
  };

  if (!plan.route) throw new Error('Route is required.');
  if (!options.allowEmptyCompany && !plan.company) throw new Error('Company is required.');
  if (!options.allowEmptyTruckName && !plan.truckName) throw new Error('Truck Name is required.');
  if (!plan.truckType) throw new Error('Truck Type is required.');
  if (!plan.project) throw new Error('Project is required.');
  if (!plan.dropPoint) throw new Error('Drop Point is required.');

  return plan;
}

function normalizeDailyPlans(value) {
  if (!Array.isArray(value) || !value.length) throw new Error('At least one Daily Plan is required.');
  if (value.length > DAILY_PLAN_CREATE_BATCH_MAX_ROWS) throw new Error(`เลือกได้สูงสุด ${DAILY_PLAN_CREATE_BATCH_MAX_ROWS} รายการต่อครั้ง`);
  const duplicateKeys = new Set();
  return value.map((plan,index) => {
    let normalized;
    try { normalized = normalizeEditablePlan(
      { ...plan, remark: plan?.remark === undefined ? 'REGULAR' : plan.remark },
      { allowEmptyCompany: true, allowEmptyTruckName: true }
    ); }
    catch (error) { throw new Error(`Daily Plan row ${index + 1}: ${getErrorMessage(error)}`); }
    const key=[normalized.date,normalized.route,normalized.truckName,normalized.dropPoint,normalized.planEta].join('|').toUpperCase();
    if (duplicateKeys.has(key)) throw new Error(`Daily Plan row ${index + 1}: duplicate item in request.`);
    duplicateKeys.add(key);
    return normalized;
  });
}

function normalizeCodeRun(value) {
  const codeRun = cleanText(value).toUpperCase();

  if (!/^A\d+$/.test(codeRun)) {
    throw new Error('codeRun format is invalid.');
  }

  return codeRun;
}

function normalizeSupplierLocation(body) {
  const source = body?.row && typeof body.row === 'object' ? body.row : body;
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Supplier data is required.');
  const row = {
    supplierCode: cleanText(source.supplierCode).toUpperCase(),
    supplierName: cleanText(source.supplierName),
    siteId: cleanText(source.siteId).toUpperCase(),
    latitude: Number(source.latitude),
    longitude: Number(source.longitude),
    radiusMeter: Number(source.radiusMeter),
    status: cleanText(source.status || 'ACTIVE').toUpperCase(),
    remark: cleanText(source.remark),
    updatedBy: cleanText(source.updatedBy || 'SYSTEM'),
  };
  if (!row.supplierCode || !row.supplierName || !row.siteId) throw new Error('Supplier Code, Supplier Name and Site ID are required.');
  if (!Number.isFinite(row.latitude) || row.latitude < -90 || row.latitude > 90) throw new Error('Latitude is invalid.');
  if (!Number.isFinite(row.longitude) || row.longitude < -180 || row.longitude > 180) throw new Error('Longitude is invalid.');
  if (!Number.isFinite(row.radiusMeter) || row.radiusMeter < 100 || row.radiusMeter > 2000) throw new Error('Radius Meter must be between 100 and 2000.');
  if (!['ACTIVE', 'INACTIVE'].includes(row.status)) throw new Error('Status must be ACTIVE or INACTIVE.');
  return row;
}
function normalizeSupplierImportRows(value) {
  if (!Array.isArray(value) || !value.length) throw new Error('At least one Supplier row is required.');
  if (value.length > 1000) throw new Error('Supplier import cannot exceed 1000 rows.');
  const keys = new Set();
  return value.map((item, index) => {
    let row;
    try { row = normalizeSupplierLocation(item); } catch (error) { throw new Error(`Supplier row ${index + 1}: ${getErrorMessage(error)}`); }
    const key = `${row.supplierCode}|${row.siteId}`;
    if (keys.has(key)) throw new Error(`Supplier row ${index + 1}: duplicate Supplier Code + Site ID.`);
    keys.add(key);
    return row;
  });
}
function normalizeMasterPlanRow(body) {
  const source =
    body?.row && typeof body.row === 'object' ? body.row : body;

  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('Master Plan data is required.');
  }

  const row = {
    route: cleanText(source.route),
    company: cleanText(source.company),
    truckName: cleanText(source.truckName),
    truckType: cleanText(source.truckType),
    driverName: cleanText(source.driverName),
    telDriver: cleanText(source.telDriver),
    project: cleanText(source.project),
    dropPoint: cleanText(source.dropPoint),
    planEta: normalizeTimeText(source.planEta, 'Plan ETA'),
    planEtd: normalizeTimeText(source.planEtd, 'Plan ETD'),
    groupCode: cleanText(source.groupCode || source.GroupCode || source.group_code).toUpperCase(),
  };

  if (!row.route) throw new Error('Route is required.');
  if (!row.company) throw new Error('Company is required.');
  if (!row.truckName) throw new Error('Truck Name is required.');
  if (!row.truckType) throw new Error('Truck Type is required.');
  if (!row.project) throw new Error('Project is required.');
  if (!row.dropPoint) throw new Error('Drop Point is required.');

  return row;
}

function normalizeMasterPlanRows(value) {
  if (!Array.isArray(value)) throw new Error('rows must be an array.');
  if (!value.length) throw new Error('At least one Master Plan row is required.');
  if (value.length > MASTER_PLAN_CREATE_BATCH_MAX_ROWS) throw new Error(`เลือกได้สูงสุด ${MASTER_PLAN_CREATE_BATCH_MAX_ROWS} รายการต่อครั้ง`);
  return value.map((row, index) => {
    try { return normalizeMasterPlanRow(row); }
    catch (error) { throw new Error(`Master Plan row ${index + 1}: ${getErrorMessage(error)}`); }
  });
}

function normalizeMasterPlanSheetRow(value) {
  const sheetRow = Number(value);

  if (!Number.isInteger(sheetRow) || sheetRow < 2) {
    throw new Error(
      'sheetRow must be an integer greater than or equal to 2.'
    );
  }

  return sheetRow;
}
function normalizeMasterPlanSheetRows(value) {
  if (!Array.isArray(value)) throw new Error('sheetRows must be an array.');
  const sheetRows = [...new Set(value.map(normalizeMasterPlanSheetRow))]
    .sort((first, second) => second - first);
  if (!sheetRows.length) throw new Error('At least one sheetRow is required.');
  if (sheetRows.length > MASTER_PLAN_DELETE_BATCH_MAX_ROWS) {
    throw new Error(`เลือกได้สูงสุด ${MASTER_PLAN_DELETE_BATCH_MAX_ROWS} รายการต่อครั้ง`);
  }
  return sheetRows;
}


async function getTruckDataWithCache(forceRefresh = false) {
  if (!forceRefresh && hasFreshTruckCache()) {
    return { data: truckDataCache, source: 'fresh-cache' };
  }

  if (truckDataRequestPromise) {
    try {
      return {
        data: await truckDataRequestPromise,
        source: 'shared-request',
      };
    } catch (error) {
      if (hasUsableStaleTruckCache()) {
        return { data: truckDataCache, source: 'stale-cache' };
      }
      throw error;
    }
  }

  truckDataRequestPromise = requestAppsScriptGet('getTrucks');

  try {
    const data = await truckDataRequestPromise;
    truckDataCache = data;
    truckDataCacheTime = Date.now();
    return { data, source: 'google-apps-script' };
  } catch (error) {
    if (hasUsableStaleTruckCache()) {
      return { data: truckDataCache, source: 'stale-cache' };
    }
    throw error;
  } finally {
    truckDataRequestPromise = null;
  }
}

async function getMasterPlanWithCache(forceRefresh = false) {
  if (!forceRefresh && hasFreshMasterPlanCache()) {
    return { data: masterPlanCache, source: 'fresh-cache' };
  }

  if (masterPlanRequestPromise) {
    try {
      return {
        data: await masterPlanRequestPromise,
        source: 'shared-request',
      };
    } catch (error) {
      if (hasUsableStaleMasterPlanCache()) {
        return { data: masterPlanCache, source: 'stale-cache' };
      }
      throw error;
    }
  }

  masterPlanRequestPromise = requestAppsScriptGet('getMasterPlan');

  try {
    const data = await masterPlanRequestPromise;
    masterPlanCache = data;
    masterPlanCacheTime = Date.now();
    return { data, source: 'google-apps-script' };
  } catch (error) {
    if (hasUsableStaleMasterPlanCache()) {
      return { data: masterPlanCache, source: 'stale-cache' };
    }
    throw error;
  } finally {
    masterPlanRequestPromise = null;
  }
}

function sendRouteError(res, error, fallbackMessage, statusCode = 400) {
  const message = getErrorMessage(error) || fallbackMessage;
  console.error(fallbackMessage, message);

  return res.status(statusCode).json({
    success: false,
    error: message,
    timestamp: new Date().toISOString(),
  });
}

app.post('/api/auth/login', loginRateLimit, async (req,res)=>{ try { const username=normalizeLoginUsername(req.body?.username); const password=normalizeLoginPassword(req.body?.password); const user=await getEffectiveAuthUser(username); if(!user||!user.active){ await waitForLoginFailure(); return res.status(401).json({success:false,error:'Username or password is incorrect.'}); } const passwordIsValid=await verifyLoginPassword(password,user); if(!passwordIsValid){ await waitForLoginFailure(); return res.status(401).json({success:false,error:'Username or password is incorrect.'}); } const {token,session}=await createSession(user); setSessionCookie(res,token); return res.status(200).json({success:true,user:createLoginUserResponse(user),session:createSessionResponse(session),compatibilityMode:true,timestamp:new Date().toISOString()}); } catch(error){ const errorCode=getErrorMessage(error); if(errorCode==='LOGIN_PAYLOAD_INVALID') return res.status(400).json({success:false,error:'A valid username and password are required.'}); if(errorCode==='AUTH_CONFIG_MISSING'||errorCode==='AUTH_CONFIG_INVALID'){ console.error('Authentication configuration error:',errorCode); return res.status(503).json({success:false,error:'Authentication service is not configured.'}); } console.error('Login endpoint error:',getErrorMessage(error)); return res.status(500).json({success:false,error:'Unable to process login.'}); } });

app.get('/api/auth/verify', requireAuthentication, (req, res) => {
  return res.status(200).json({
    success: true,
    authenticated: true,
    user: {
      username: req.auth.username,
      role: req.auth.role,
    },
    session: {
      expiresAt: new Date(req.auth.expiresAt).toISOString(),
    },
    compatibilityMode: false,
    timestamp: new Date().toISOString(),
  });
});

app.get(
  '/api/auth/role-test/:requiredRole',
  requireAuthentication,
  (req, res, next) => {
    let roleMiddleware;
    try {
      roleMiddleware = requireMinimumRole(req.params.requiredRole);
    } catch (error) {
      if (getErrorMessage(error) === 'ROLE_INVALID') {
        return res.status(400).json({
          success: false,
          error: 'Role is invalid.',
          allowedRoles: ROLE_NAMES,
        });
      }
      return next(error);
    }
    return roleMiddleware(req, res, next);
  },
  (req, res) => {
    return res.status(200).json({
      success: true,
      authenticated: true,
      authorized: true,
      user: {
        username: req.auth.username,
        role: req.auth.role,
      },
      requiredRole: req.authorization.requiredRole,
      compatibilityMode: false,
      timestamp: new Date().toISOString(),
    });
  }
);

app.get('/api/auth/session', async (req,res)=>{ try { const record=await getSessionFromRequest(req); if(!record||record.invalidReason){ if(record?.invalidReason) writeSessionRevocationAudit(req,record); clearSessionCookie(res); return res.status(401).json({success:false,authenticated:false,error:record?.invalidReason==='ACCOUNT_ROLE_CHANGED'?'Account permission changed. Please sign in again.':record?.invalidReason==='IDLE_TIMEOUT'?'Session expired due to inactivity. Please sign in again.':'Authentication required.'}); } return res.status(200).json({success:true,authenticated:true,user:{username:record.session.username,role:record.session.role},session:createSessionResponse(record.session),compatibilityMode:false,timestamp:new Date().toISOString()}); } catch(error){ const errorCode=getErrorMessage(error); if(errorCode==='SESSION_STORE_UNAVAILABLE') return res.status(503).json({success:false,error:'Session service is temporarily unavailable.'}); if(errorCode==='AUTH_CONFIG_MISSING'||errorCode==='AUTH_CONFIG_INVALID') return res.status(503).json({success:false,error:'Authentication service is not configured.'}); return sendRouteError(res,error,'Unable to read Session.',500); } });
app.post('/api/auth/activity', requireAuthentication, async (req, res) => {
  try {
    const updatedSession = await recordSessionUserActivity(
      req.authSessionTokenHash,
      req.auth
    );
    return res.status(200).json({
      success: true,
      lastUserActivityAt: new Date(updatedSession.lastUserActivityAt).toISOString(),
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    if (getErrorMessage(error) === 'SESSION_STORE_UNAVAILABLE') {
      return res.status(503).json({
        success: false,
        error: 'Session service is temporarily unavailable.',
      });
    }
    return sendRouteError(res, error, 'Unable to record user activity.', 500);
  }
});

app.post('/api/auth/logout', async (req,res)=>{ try { const record=await getSessionFromRequest(req); if(record){ req.auth={username:record.session.username,role:record.session.role,expiresAt:record.session.expiresAt}; await deleteSession(record.tokenHash, record.session); } clearSessionCookie(res); return res.status(200).json({success:true,message:'Logged out.',timestamp:new Date().toISOString()}); } catch(error){ const errorCode=getErrorMessage(error); if(errorCode==='SESSION_STORE_UNAVAILABLE') return res.status(503).json({success:false,error:'Session service is temporarily unavailable.'}); if(errorCode==='AUTH_CONFIG_MISSING'||errorCode==='AUTH_CONFIG_INVALID'){ clearSessionCookie(res); return res.status(200).json({success:true,message:'Logged out.',timestamp:new Date().toISOString()}); } return sendRouteError(res,error,'Unable to logout.',500); } });
app.post('/api/auth/change-password', requireAuthentication, async (req, res) => {
  const username = req.auth.username;
  let rateLimitKey = null;
  try {
    rateLimitKey = await enforcePasswordChangeRateLimit(req, username);
    const currentPassword = req.body?.currentPassword;
    const newPassword = validateNewPassword(username, currentPassword, req.body?.newPassword, req.body?.confirmNewPassword);
    const user = await getEffectiveAuthUser(username);
    if (!user || !user.active) return res.status(401).json({ success: false, error: 'Authentication required.' });
    const currentPasswordIsValid = await verifyLoginPassword(currentPassword, user);
    if (!currentPasswordIsValid) {
      await incrementRateLimitFailure(requireRedisClient(), rateLimitKey);
      req.auditDetails = { reason: 'CURRENT_PASSWORD_INVALID', otherSessionsRevoked: 0, currentSessionPreserved: true };
      return res.status(401).json({ success: false, error: 'รหัสผ่านปัจจุบันไม่ถูกต้อง' });
    }
    const { salt, passwordHash } = await hashNewPassword(newPassword);
    const credentialRecord = await writeAuthUserOverride(user, passwordHash, salt);
    const revoked = await revokeUserSessions(username, req.authSessionTokenHash);
    const currentSession = {
      ...req.auth,
      credentialVersion: credentialRecord.credentialVersion,
      lastReauthenticatedAt: Date.now(),
      passwordChangedAt: credentialRecord.passwordChangedAt,
    };
    const remainingTtlSeconds = Math.max(1, Math.ceil((Number(req.auth.expiresAt) - Date.now()) / 1000));
    await requireRedisClient().set(getSessionKey(req.authSessionTokenHash), JSON.stringify(currentSession), { EX: remainingTtlSeconds });
    await requireRedisClient().del(rateLimitKey);
    req.auditDetails = { reason: 'SELF_SERVICE', otherSessionsRevoked: revoked.revokedCount, currentSessionPreserved: true };
    return res.status(200).json({
      success: true,
      message: 'เปลี่ยนรหัสผ่านสำเร็จ',
      currentSessionPreserved: true,
      otherSessionsRevoked: revoked.revokedCount,
      passwordChangedAt: credentialRecord.passwordChangedAt,
      passwordPolicy: { minimumLength: PASSWORD_MIN_LENGTH, maximumLength: PASSWORD_MAX_LENGTH },
    });
  } catch (error) {
    const code = getErrorMessage(error);
    req.auditDetails = { reason: code, otherSessionsRevoked: 0, currentSessionPreserved: true };
    if (code === 'PASSWORD_CHANGE_RATE_LIMITED') {
      res.setHeader('Retry-After', String(error.retryAfterSeconds || 900));
      return res.status(429).json({ success: false, error: 'ลองเปลี่ยนรหัสผ่านผิดหลายครั้ง กรุณารอสักครู่แล้วลองใหม่' });
    }
    const validationMessages = {
      CURRENT_PASSWORD_REQUIRED: 'กรุณากรอกรหัสผ่านปัจจุบัน',
      NEW_PASSWORD_REQUIRED: 'กรุณากรอกรหัสผ่านใหม่และยืนยันรหัสผ่านใหม่',
      PASSWORD_CONFIRMATION_MISMATCH: 'รหัสผ่านใหม่และการยืนยันไม่ตรงกัน',
      PASSWORD_POLICY_INVALID: `รหัสผ่านใหม่ต้องมีความยาว ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} ตัวอักษร`,
      PASSWORD_UNCHANGED: 'รหัสผ่านใหม่ต้องไม่เหมือนรหัสผ่านปัจจุบัน',
    };
    if (validationMessages[code]) return res.status(400).json({ success: false, error: validationMessages[code] });
    return sendRouteError(res, error, 'Unable to change password.', 500);
  }
});

app.get('/', (req, res) => {
  return res.json({
    status: 'success',
    service: 'ELIVE API',
    version: API_VERSION,
    message: 'Backend proxy is running.',
    appsScriptUrl: getMaskedAppsScriptUrl(),
    timestamp: new Date().toISOString(),
  });
});

app.get(['/health', '/api/health'], (req, res) => {
  const truckCacheAgeMs = getTruckCacheAgeMs();
  const masterCacheAgeMs = getMasterPlanCacheAgeMs();

  return res.json({
    status: 'ok',
    version: API_VERSION,
    routes: [
      '/health',
      '/api/health',
      '/api/auth/login',
      '/api/auth/verify',
      '/api/auth/role-test/:requiredRole',
      '/api/auth/session',
      '/api/auth/logout',
      '/api/auth/activity',
      '/api/auth/change-password',
      '/api/admin/sessions',
      '/api/admin/sessions/revoke-user',
      '/api/admin/sessions/revoke-all',
      '/api/cache/daily-plan/clear',
      '/api/cache/clear',
      '/api/trucks',
      '/api/trucks/update',
      '/api/gps/geofences',
      '/api/gps/dock-status/:codeRun',
      '/api/gps/dock/evaluate',
      '/api/gps/vehicle-cycle',
      '/api/gps/worker-status',
      '/api/suppliers',
      '/api/suppliers/import',
      '/api/suppliers/:supplierCode/:siteId',
      '/api/master-plan',
      '/api/master-plan/rows',
      'DELETE /api/master-plan/rows',
      '/api/master-plan/rows/:sheetRow',
      '/api/plans/preview',
      '/api/plans/create',
      '/api/plans/daily',
      'POST /api/plans/daily/batch',
      '/api/plans/extra',
      '/api/plans/:codeRun',
      '/api/plans/:codeRun/stamp',
      'DELETE /api/plans/:codeRun',
      '/api/plans/:codeRun/cancel',
      '/api/plans/:codeRun/restore',
      '/api/plans/:codeRun/confirm-work-detail',
      '/api/route-preview',
      '/api/route-to-tpcap',
    ],
    sessionStore: { type: 'redis', configured: Boolean(REDIS_URL), ready: Boolean(redisReady && redisClient?.isReady), lastError: lastRedisError },
    dailyPlanRetention: {
      enabled: DAILY_PLAN_RETENTION_ENABLED,
      retentionDays: DAILY_PLAN_RETENTION_DAYS,
      scheduledTime: '20:00',
      timeZone: 'Asia/Bangkok',
      deleteScope: 'PLAN_AND_MATCHING_ACTUAL',
      maximumRowsPerRun: DAILY_PLAN_RETENTION_MAX_ROWS,
      permanentDelete: true,
      action: 'deleteExpiredDailyPlans',
      leaderLockKey: DAILY_PLAN_RETENTION_LOCK_KEY,
    },
    gpsDockMonitoring: {
      enabled: true,
      gpsActualOnlySyncEnabled: GPS_ACTUAL_ONLY_SYNC_ENABLED,
      gpsPushReadEnabled: GPS_PUSH_READ_ENABLED,
      gpsPushWorkerEnabled: GPS_PUSH_WORKER_ENABLED,
      gpsPushWorkerRequiresFreshMainSnapshot: true,
      gpsWorkerVerifiedActualCacheEnabled: GPS_WORKER_ACTUAL_CACHE_ENABLED,
      gpsWorkerVerifiedActualMaxAgeSeconds: GPS_WORKER_ACTUAL_MAX_AGE_MS / 1000,
      gpsWorkerVerifiedPlanCacheEnabled: GPS_WORKER_PLAN_CACHE_ENABLED,
      gpsWorkerVerifiedPlanMaxAgeSeconds: GPS_WORKER_VERIFIED_PLAN_MAX_AGE_MS / 1000,
      autoStampEnabled: GPS_AUTO_STAMP_ETA_ENABLED,
      autoStampEtaEnabled: GPS_AUTO_STAMP_ETA_ENABLED,
      autoStampEtdEnabled: GPS_AUTO_STAMP_ETD_ENABLED,
      etdReconciliationEnabled: GPS_ETD_RECONCILIATION_ENABLED,
      etdReconciliationPolicy: 'STAMP_OPEN_ETA_TRIP_ON_ANY_SAME_DAY_GPS_OUTSIDE_TARGET_GEOFENCE',
      etdGpsFreshnessRequired: false,
      etdSameDayGpsRequired: true,
      etdDuplicateGpsAllowed: false,
      etdOutOfOrderGpsAllowedWithinSameDay: false,
      backgroundWorkerEnabled: GPS_BACKGROUND_WORKER_ENABLED,
      backgroundWorkerIntervalMs: GPS_BACKGROUND_WORKER_INTERVAL_MS,
      workerTruckSnapshotCacheSeconds: Math.floor(FRESH_CACHE_DURATION_MS / 1000),
      dailyPlanRedisCacheEnabled: true,
      dailyPlanCacheTtlSeconds: GPS_DAILY_PLAN_CACHE_TTL_SECONDS,
      dailyPlanCacheRefreshPolicy: 'CACHE_MISS_OR_PLAN_MUTATION',
      hourlyDailyPlanRefreshEnabled: false,
      createPlanRefreshesCurrentDateImmediately: true,
      dailyPlanCacheKeyPrefix: GPS_DAILY_PLAN_CACHE_PREFIX,
      realtimeRefreshSeconds: Math.floor(GPS_BACKGROUND_WORKER_INTERVAL_MS / 1000),
      workerForcesFullTruckRefreshEveryCycle: false,
      appsScriptGetRetryPolicy: 'RETRY_TIMEOUT_408_425_429_5XX_AND_TRANSIENT_HTML_404',
      realtimeRedisFallbackEnabled: true,
      realtimeSynchronizerEnabled: true,
      realtimeSynchronizerPolicy: 'ONE_FETCH_WRITES_REDIS_WORKER_AND_ELIVE_SHARE',
      realtimeSynchronizerIntervalSeconds: Math.floor(GPS_BACKGROUND_WORKER_INTERVAL_MS / 1000),
      realtimeSynchronizerLockSeconds: GPS_REALTIME_SYNCHRONIZER_LOCK_SECONDS,
      realtimeSynchronizerLockRenewSeconds: Math.floor(GPS_REALTIME_SYNCHRONIZER_LOCK_RENEW_MS / 1000),
      realtimeStaleFallbackMaximumAgeSeconds: Math.floor(GPS_REALTIME_STALE_FALLBACK_MAX_AGE_MS / 1000),
      realtimeSnapshotPreservedDuringMutationRefresh: true,
      eliveReadsSharedRealtimeSnapshot: true,
      gpsWorkerReadsSharedRealtimeSnapshot: false,
      gpsWorkerInputMode: 'FRESH_APPS_SCRIPT_RESPONSE',
      dashboardSnapshotRole: 'DISPLAY_ONLY',
      fallbackAutoStampAllowed: false,
      duplicateGpsGuardEnabled: true,
      crossCodeRunGpsEventGuardEnabled: true,
      gpsEventUsageLedgerEnabled: true,
      gpsEventUsageLedgerKeyPrefix: GPS_EVENT_USAGE_KEY_PREFIX,
      gpsEventUsageLedgerTtlSeconds: GPS_EVENT_USAGE_TTL_SECONDS,
      gpsEventUsageIdentity: 'STAMP_TYPE_OPERATION_DATE_LICENSE_PLATE_GPS_ID_GPS_TIME_GEOFENCE',
      gpsEventFinalPreSendGuardEnabled: true,
      outOfOrderGpsGuardEnabled: true,
      autoStampFreshThresholdSeconds: null,
      lastProcessedGpsTtlSeconds: GPS_LAST_PROCESSED_TTL_SECONDS,
      directGetTrucksForDashboardEnabled: false,
      realtimeCacheTtlSeconds: GPS_REALTIME_CACHE_TTL_SECONDS,
      realtimeFallbackMaximumAgeSeconds: Math.floor(GPS_REALTIME_FALLBACK_MAX_AGE_MS / 1000),
      realtimeFallbackStillEnforcesGpsStaleGuard: false,
      etaGpsAgeGuardEnabled: false,
      etaLatestSameDayCoordinateAcceptedRegardlessOfAge: true,
      serviceMode: SERVICE_MODE,
      parkingSpeedThresholdKmh: GPS_PARKING_SPEED_THRESHOLD_KMH,
      dwellThresholdSeconds: Math.floor(GPS_DWELL_THRESHOLD_MS / 1000),
      gpsStaleThresholdSeconds: Math.floor(GPS_STALE_THRESHOLD_MS / 1000),
      gpsStaleStatusBlocksEta: false,
      movementGraceSeconds: Math.floor(GPS_MOVEMENT_GRACE_MS / 1000),
      multipleTripsPerVehiclePerDay: true,
      tripSelectionPolicy: 'OPEN_ETA_GROUP_LOCK_THEN_MATCHING_GEOFENCE_WITHIN_EARLY_WINDOW',
      activeTripLockEnabled: true,
      staleActiveGroupCanBeReplacedByMatchingGeofence: false,
      openEtaGroupLockEnabled: true,
      futureGroupSelectionRespectsEarlyWindow: true,
      pendingEtaCanRecoverMatchingActiveGroup: false,
      singleEtaCandidatePerVehicleCycle: false,
      lspSharedVisitMultipleEtaEnabled: true,
      lspSharedVisitEtaAndEtdEnabled: true,
      lspSharedVisitIdentity: 'PLAN_DATE_LICENSE_PLATE_GROUP_CODE_TPCAP_LSP',
      lspStampCopyToM1Enabled: false,
      lspStampCopyTargets: [],
      lspStampCopyMatchKeys: [],
      futureTripGuardEnabled: true,
      etaPermissiveModeEnabled: true,
      etaFiltersRemoved: ['GPS_FRESHNESS', 'DUPLICATE', 'OUT_OF_ORDER', 'ARRIVAL_GROUP_30_MINUTES'],
      etaShiftGuardEnabled: false,
      etaShiftSelectionUsesCurrentBangkokTime: false,
      pendingEtaShiftRevalidationEnabled: false,
      finalPreSendEtaShiftGuardEnabled: false,
      legacyPendingOutsideCurrentShiftBecomesSuperseded: false,
      gpsFreshnessPolicy: 'LATEST_SAME_DAY_COORDINATE_ACCEPTED_REGARDLESS_OF_AGE',
      historicalGpsPolicy: 'SKIP_WHEN_GPS_DATE_IS_NOT_CURRENT_BANGKOK_DATE',
      sameDayGpsRequired: true,
      etaCoreIntegrityGuardsRetained: ['ACTUAL_ETA_EMPTY', 'SAME_OPERATION_DATE', 'LICENSE_PLATE_MATCH', 'INSIDE_MATCHING_GEOFENCE', 'NOT_CANCELLED', 'NO_WORK_ACTION_BLOCK', 'IDEMPOTENT_PENDING_QUEUE'],
      nextTripEarlyWindowMinutes: GPS_NEXT_TRIP_EARLY_WINDOW_MINUTES,
      operationTimeZone: 'Asia/Bangkok',
      operationCutoffMinutes: GPS_OPERATION_CUTOFF_MINUTES,
      operationStartTime: '05:50',
      operationEndTime: '18:00',
      closeoutEndTime: '18:20',
      sundayClosed: true,
      closedWorkerIntervalMinutes: 15,
      operationCutoffTime: '18:20',
      hardCutoffEnabled: true,
      manualStampAvailableAfterCutoff: true,
      morningPlanWindow: null,
      morningSelectionTimeWindow: null,
      afternoonPlanWindow: null,
      afternoonSelectionTimeWindow: null,
      outsideShiftEtaSelectionDisabled: false,
      noWorkActionKeyword: 'ไม่มีงาน',
      noWorkActionAutoStampBlocked: true,
      tripTieBreaker: 'EARLIEST_PLAN_ETA_THEN_CODE_RUN_NUMERIC',
      pendingEtaEarliestPlanRevalidationEnabled: true,
      etaPlanTimePartitioning: 'NONE_MORNING_AFTERNOON_REMOVED',
      previousSameDockEtdRequired: true,
      actualLicensePlateColumnEnabled: true,
      rDockAutoNoWorkEnabled: GPS_R_DOCK_NO_WORK_ENABLED,
      rDockAutoNoWorkDistanceMeters: GPS_R_DOCK_NO_WORK_DISTANCE_METERS,
      rDockAutoNoWorkGraceMinutes: GPS_R_DOCK_NO_WORK_GRACE_MINUTES,
      rDockAutoNoWorkRequiresPlanEtaGrace: true,
      rDockAutoNoWorkRequiresWrittenTrueConfirmation: true,
      rDockAutoNoWorkRequiresPreviousLspEtd: true,
      rDockAutoNoWorkBatchEnabled: true,
      rDockAutoNoWorkBatchSize: GPS_R_DOCK_NO_WORK_BATCH_SIZE,
      dailyCloseoutEnabled: GPS_DAILY_CLOSEOUT_ENABLED,
      dailyCloseoutStartTime: '18:00',
      dailyCloseoutScope: 'TODAY_INBOUND_WITHOUT_ETA',
      dailyCloseoutPendingEtaPolicy: 'DEFER_UNTIL_NEXT_CYCLE',
      rDockAutoNoWorkPostAction: 'setGpsNoWorkBatch',
      sheetsTimeOnlyIsoUsesFixedBangkokOffset: true,
      exitRequiredBeforeNextTrip: true,
      etaRule: 'STAMP_ALL_M1_L1_L2_L3_IN_SAME_GROUP_AT_TPCAP_LSP_ELSE_ONE_EARLIEST_ELIGIBLE_PLAN',
      multiDropSameGeofenceEtaEnabled: true,
      multiDropSameGeofencePolicy: 'M1_L1_L2_L3_SAME_GROUP_CODE_SHARE_ETA_ETD_EVENT_OWNERSHIP',
      lspArrivalGroupWindowMinutes: GPS_LSP_ARRIVAL_GROUP_WINDOW_MINUTES,
      dropPointGeofenceMapping: { L1: 'TPCAP-LSP', L2: 'TPCAP-LSP', L3: 'TPCAP-LSP', M1: 'TPCAP-LSP', R1: 'TPCAP-R1', R2: 'TPCAP-R2' },
      blockedGpsEntryRecoveryEnabled: true,
      blockedGpsEntryRecoveryTtlSeconds: GPS_BLOCKED_ENTRY_TTL_SECONDS,
      blockedGpsEntryRecoveryTrigger: 'PREVIOUS_SAME_GEOFENCE_TRIP_BECOMES_NO_WORK_OR_ACTIVE_TRIP_ETD_APPEARS',
      geofenceTransitionRecoveryEnabled: true,
      geofenceTransitionSameCycleReselectionEnabled: true,
      geofenceTransitionUsesGpsEventTime: true,
      geofenceTransitionNoWorkDeferralEnabled: true,
      pendingStampRetryQueueEnabled: true,
      pendingStampScheduleSelfHealingEnabled: true,
      pendingStampMaintenanceIntervalSeconds: Math.floor(GPS_PENDING_STAMP_MAINTENANCE_INTERVAL_MS / 1000),
      pendingStampMaintenanceScope: 'SCHEDULED_ACTIVE_RECORDS_ONLY',
      pendingStampFullKeyspaceScanPerCycle: false,
      legacyAutoStampRedisPathRemoved: true,
      emptyPendingQueueLoggingEnabled: false,
      pendingStampOrphanedProcessingPolicy: 'RETURN_TO_PENDING',
      pendingStampDelayedScheduleAllowedStatuses: ['RETRY_WAIT'],
      pendingStampSchemaVersion: 52,
      legacyEtaPendingAutoSuperseded: false,
      terminalPendingRecordCanBeRecreated: true,
      newlyCreatedPendingProcessedInSameWorkerCycle: true,
      pendingStampTerminalValidationErrorsBecomeSuperseded: true,
      pendingStampTerminalValidationReasons: ['IS_CANCELLED', 'ETA_AFTER_ETD'],
      pendingStampBatchSize: GPS_PENDING_STAMP_BATCH_SIZE,
      pendingStampOrder: 'ETD_FIRST_THEN_GPS_TIME_THEN_CREATED_AT_THEN_CODE_RUN',
      etaEarlyWindowGuardLayers: ['MANUAL_ROUTE', 'PENDING_AUTO_ETA_PRE_SEND'],
      pendingStampRetryBaseSeconds: Math.floor(GPS_PENDING_STAMP_BASE_RETRY_MS / 1000),
      pendingStampRetryMaximumSeconds: Math.floor(GPS_PENDING_STAMP_MAX_RETRY_MS / 1000),
      etdRule: 'NORMAL_EXIT_AFTER_INSIDE_OR_OPEN_ETA_RECONCILIATION_ON_ANY_SAME_DAY_GPS_OUTSIDE_TARGET_GEOFENCE',
      geofenceSelectionPolicy: 'ACTIVE_TRIP_DROP_POINT_TARGET_WITH_MIXED_POLYGON_AND_CIRCLE_DETECTION',
      lspGeofenceDetectionMode: 'POLYGON',
      lspGeofencePolygon: TPCAP_LSP_POLYGON,
      lspLegacyCircleUsedForDecision: false,
      r1R2GeofenceDetectionMode: 'CIRCLE',
      geofenceDecisionSource: 'RAW_GPS_LATITUDE_LONGITUDE',
      providerStationNameUsedForDecision: false,
      providerStationNameRole: 'DEBUG_ONLY',
      rawCoordinateGeofenceDistanceLoggingEnabled: true,
      rawCoordinateGeofenceDistanceLogEvent: 'RAW_COORDINATE_GEOFENCE_EVALUATED',
      forbiddenRoutePointEnabled: true,
      forbiddenRoutePointRadiusMeters: TPCAP_FORBIDDEN_ROUTE_RADIUS_METERS,
      forbiddenRoutePoint: {
        latitude: TPCAP_FORBIDDEN_ROUTE_LATITUDE,
        longitude: TPCAP_FORBIDDEN_ROUTE_LONGITUDE,
      },
      dwellStateIsolation: 'CODE_RUN_AND_TARGET_GEOFENCE',
      dwellStateTtlSeconds: GPS_DWELL_STATE_TTL_SECONDS,
      vehicleCycleTtlSeconds: GPS_VEHICLE_CYCLE_TTL_SECONDS,
      geofences: GPS_GEOFENCES,
      tpcapSitePolygon: TPCAP_SITE_POLYGON,
    },
    rateLimitStore: { type: 'redis', persistentAcrossDeploys: true, windowSeconds: LOGIN_RATE_LIMIT_WINDOW_SECONDS },
    sessionAccountValidation: { enabled: true, invalidatesOnInactive: true, invalidatesOnRoleChange: true, invalidatesOnCredentialChange: true },
    selfServicePasswordChange: {
      enabled: true,
      requiresCurrentPassword: true,
      currentSessionPreserved: true,
      otherSessionsRevoked: true,
      credentialStore: 'redis-override-with-environment-seed',
      minimumLength: PASSWORD_MIN_LENGTH,
      maximumLength: PASSWORD_MAX_LENGTH,
      rateLimitFailures: PASSWORD_CHANGE_RATE_LIMIT_MAX_FAILURES,
    },
    sessionRevocationAudit: { enabled: true, action: 'SESSION_REVOKED' },
    authorization: {
      mode: 'explicit-permission-matrix',
      permissionsByRole: ROLE_PERMISSIONS,
    },
    concurrentSessionControl: {
      enabled: true,
      policy: 'revoke-oldest',
      limitsByRole: SESSION_LIMITS_BY_ROLE,
    },
    adminSessionRevocation: { enabled: true, currentAdminSessionPreserved: true },
    adminSessionInventory: { enabled: true, exposesSecrets: false },
    userActivitySignal: { enabled: true, endpoint: '/api/auth/activity', frontendThrottleSeconds: 60 },
    sessionIdleTimeout: {
      enabled: true,
      timeoutSeconds: Math.floor(SESSION_IDLE_TIMEOUT_MS / 1000),
      enforcedServerSide: true,
      exemptRoles: SESSION_IDLE_TIMEOUT_EXEMPT_ROLES,
      exemptRolePolicy: 'NO_IDLE_TIMEOUT_ABSOLUTE_LIFETIME_STILL_ENFORCED',
      absoluteLifetimeSeconds: SESSION_TTL_SECONDS,
      tvViewerAbsoluteLifetimeHours: Math.floor(SESSION_DURATION_MS / (60 * 60 * 1000)),
    },
    appsScript: {
      configured: Boolean(APPS_SCRIPT_URL),
      signatureConfigured: Boolean(APPS_SCRIPT_SHARED_SECRET && APPS_SCRIPT_SHARED_SECRET.length >= 32),
      signatureMaxAgeSeconds: Math.floor(APPS_SCRIPT_SIGNATURE_MAX_AGE_MS / 1000),
      defaultTimeoutSeconds: Math.floor(APPS_SCRIPT_TIMEOUT_MS / 1000),
      getTrucksTimeoutSeconds: Math.floor(APPS_SCRIPT_GET_TRUCKS_TIMEOUT_MS / 1000),
      getTrucksMaximumAttempts: APPS_SCRIPT_GET_TRUCKS_MAX_ATTEMPTS,
      planCreateTimeoutSeconds: Math.floor(APPS_SCRIPT_PLAN_CREATE_TIMEOUT_MS / 1000),
      mutationLockEnabled: true,
      masterPlanBatchCreateEnabled: true,
      masterPlanBatchCreateMaximumRows: MASTER_PLAN_CREATE_BATCH_MAX_ROWS,
      masterPlanBatchCreateAction: 'createMasterPlanRows',
      masterPlanBatchCreateRequestStrategy: 'ONE_APPS_SCRIPT_REQUEST',
      dailyPlanBatchCreateEnabled: true,
      dailyPlanBatchCreateMaximumRows: DAILY_PLAN_CREATE_BATCH_MAX_ROWS,
      dailyPlanBatchCreateAction: 'createDailyPlansBatch',
      dailyPlanBatchCreateRequestStrategy: 'ONE_APPS_SCRIPT_REQUEST',
      mutationLockTtlSeconds: APPS_SCRIPT_MUTATION_LOCK_SECONDS,
      serializedGetQueueEnabled: true,
      serializedGetLockTtlSeconds: APPS_SCRIPT_GET_LOCK_SECONDS,
      serializedGetMaximumWaitSeconds: Math.floor(APPS_SCRIPT_GET_WAIT_MS / 1000),
      gpsRealtimeQueuePriorityEnabled: true,
      getCircuitBreakerEnabled: true,
      getCircuitBreakerFailureThreshold: APPS_SCRIPT_GET_CIRCUIT_FAILURE_THRESHOLD,
      getCircuitBreakerCooldownSeconds: APPS_SCRIPT_GET_CIRCUIT_COOLDOWN_SECONDS,
      validFormat: Boolean(
        APPS_SCRIPT_URL &&
          APPS_SCRIPT_URL.startsWith('https://script.google.com/macros/s/') &&
          APPS_SCRIPT_URL.endsWith('/exec')
      ),
      lastSuccess: lastAppsScriptSuccessTime,
      lastError: lastAppsScriptErrorTime,
      lastErrorMessage: lastAppsScriptError,
    },
    truckCache: {
      available: Boolean(truckDataCache),
      ageSeconds:
        truckCacheAgeMs === null
          ? null
          : Math.max(0, Math.round(truckCacheAgeMs / 1000)),
    },
    masterPlanCache: {
      available: Boolean(masterPlanCache),
      ageSeconds:
        masterCacheAgeMs === null
          ? null
          : Math.max(0, Math.round(masterCacheAgeMs / 1000)),
    },
    timestamp: new Date().toISOString(),
  });
});

// V95 read-only GPS comparison. Never refreshes Apps Script or modifies Redis.
function compareGpsSnapshots(plan, legacy, pushed, date, now) {
  const c = getPlanColumnIndexes(plan);
  const project = findPlanColumnIndex(plan[0], ['Project'], 8);
  const planned = new Set(plan.slice(1).filter(r => Array.isArray(r) && parseSheetDateText(r[c.date]) === date && cleanText(r[project]).toUpperCase() === 'INBOUND' && cleanText(r[c.remark]).toUpperCase() !== 'CANCEL').map(r => normalizeLicensePlate(r[c.plate])).filter(Boolean));
  const headers = legacy[0].map(normalizeGpsHeader);
  const plateIndex = findGpsHeaderIndex(headers, ['ทะเบียนรถ','License Plate','Truck Name','Plate']);
  const timeIndex = findGpsHeaderIndex(headers, ['เวลา GPS','GPS Time','GPS Datetime']);
  if (plateIndex < 0 || timeIndex < 0) throw new Error('LEGACY_HEADER_UNMAPPED');
  const parse = value => { try { return parseBangkokDateTime(value, 'gpsTime').getTime(); } catch { return null; } };
  const old = new Map(), fresh = new Map();
  let legacyInvalidTimeRows = 0, legacyDuplicateRows = 0, pushInvalidTimeRows = 0;
  for (const row of legacy.slice(1)) {
    if (!Array.isArray(row)) continue;
    const plate = normalizeLicensePlate(row[plateIndex]); if (!plate) continue;
    const time = parse(row[timeIndex]); if (time === null) legacyInvalidTimeRows++;
    if (old.has(plate)) legacyDuplicateRows++;
    if (!old.has(plate) || (time !== null && (old.get(plate) === null || time > old.get(plate)))) old.set(plate,time);
  }
  for (const entry of Object.values(pushed.entries)) {
    if (!Array.isArray(entry?.row) || entry.row.length !== 10) continue;
    const plate = normalizeLicensePlate(entry.row[1]); if (!plate) continue;
    const time = parse(entry.row[7]); if (time === null) pushInvalidTimeRows++;
    if (!fresh.has(plate) || (time !== null && (fresh.get(plate).time === null || time > fresh.get(plate).time))) fresh.set(plate,{time,received:entry.receivedMs});
  }
  const eligible = entry => Number.isFinite(entry.received) && entry.received <= now+30000 && now-entry.received <= 86400000 && entry.time !== null && entry.time <= now+30000;
  const classify = plate => {
    if (!fresh.has(plate)) return 'missingInPush';
    const item = fresh.get(plate);
    if (!eligible(item)) return 'pushDisplayIneligible';
    if (!old.has(plate)) return 'pushOnly';
    const previous = old.get(plate);
    if (previous === null || item.time === null) return 'invalidTime';
    return previous > item.time ? 'legacyNewer' : previous < item.time ? 'pushNewer' : 'equalTime';
  };
  const summarize = plates => { const counts = {missingInPush:0,pushDisplayIneligible:0,pushOnly:0,invalidTime:0,legacyNewer:0,pushNewer:0,equalTime:0}; for (const plate of plates) counts[classify(plate)]++; return counts; };
  const union = new Set([...old.keys(),...fresh.keys()]);
  return { plannedPlates:planned.size, legacyGpsCount:old.size, pushGpsCount:fresh.size, matchedPlates:[...old.keys()].filter(p=>fresh.has(p)).length, legacyDuplicateRows, legacyInvalidTimeRows,pushInvalidTimeRows, allPlates:summarize(union), planned:summarize(planned), missingPlannedPlates:[...planned].filter(p=>!fresh.has(p)), plannedMissingInBoth:[...planned].filter(p=>!fresh.has(p)&&!old.has(p)), plannedLegacyNewer:[...planned].filter(p=>classify(p)==='legacyNewer'), plannedPushDisplayIneligible:[...planned].filter(p=>classify(p)==='pushDisplayIneligible') };
}
app.get('/api/gps/snapshot-comparison', requireAuthentication, requirePermission('MANAGE_SYSTEM'), async (req,res) => {
  res.setHeader('Cache-Control','no-store');
  try {
    const now = Date.now(), date = getBangkokDateText(new Date(now)), client = requireRedisClient();
    const [planRaw,oldRaw,pushRaw] = await Promise.all([client.get(getGpsDailyPlanCacheKey(date)),client.get(GPS_REALTIME_CACHE_KEY),client.get(GPS_PUSH_KEY)]);
    if (!planRaw || !oldRaw || !pushRaw) return res.status(503).json({success:false,error:'SNAPSHOT_UNAVAILABLE',available:{plan:!!planRaw,legacy:!!oldRaw,push:!!pushRaw}});
    const plan=JSON.parse(planRaw), old=await decodeRealtimeSnapshot(oldRaw), push=JSON.parse(pushRaw);
    if (!Array.isArray(plan)||!Array.isArray(plan[0])||!Array.isArray(old.gps)||!Array.isArray(old.gps[0])||!push.entries||typeof push.entries!=='object'||Array.isArray(push.entries)) throw new Error('INVALID_SNAPSHOT');
    return res.json({success:true,version:API_VERSION,date,readOnly:true, legacyComparisonAvailable:!GPS_ACTUAL_ONLY_SYNC_ENABLED,legacyCachedAt:GPS_ACTUAL_ONLY_SYNC_ENABLED?null:old.cachedAt||null,pushBatchAt:Number.isFinite(push.batchMs)?new Date(push.batchMs).toISOString():null,pushBatchFresh:Number.isFinite(push.batchMs)&&push.batchMs<=now+30000&&now-push.batchMs<=300000, ...compareGpsSnapshots(plan,GPS_ACTUAL_ONLY_SYNC_ENABLED?[GPS_ACTUAL_ONLY_HEADER]:old.gps,push,date,now)});
  } catch {return res.status(503).json({success:false,error:'GPS_COMPARISON_UNAVAILABLE'});}
});

app.get('/api/gps/redis-diagnostics', requireAuthentication, requirePermission('MANAGE_SYSTEM'), async (req,res) => {
  res.setHeader('Cache-Control','no-store');
  try {
    const client = requireRedisClient();
    const date = getBangkokDateText(new Date());
    const keys = {plan:getGpsDailyPlanCacheKey(date),verifiedPlan:GPS_WORKER_VERIFIED_PLAN_KEY+date,realtime:GPS_REALTIME_CACHE_KEY,push:GPS_PUSH_KEY,verifiedActual:GPS_WORKER_ACTUAL_KEY};
    const snapshots = {};
    for (const [name,key] of Object.entries(keys)) {
      const value = await client.sendCommand(['STRLEN',key]);
      const ttl = await client.ttl(key);
      snapshots[name] = {serializedBytes:Number(value),ttlSeconds:ttl,available:ttl!==-2};
    }
    let memory = null;
    try {
      const info = await client.sendCommand(['INFO','memory']);
      memory = Object.fromEntries(String(info).split(/\r?\n/).filter(line=>/^(used_memory|used_memory_peak|maxmemory|maxmemory_policy):/.test(line)).map(line=>line.split(':')));
    } catch { /* managed service may restrict INFO */ }
    return res.json({success:true,version:API_VERSION,readOnly:true,date,snapshots,memory,realtimeCompressionEnabled:GPS_REALTIME_COMPRESSION_ENABLED});
  } catch (error) { return res.status(503).json({success:false,error:'REDIS_DIAGNOSTICS_UNAVAILABLE'}); }
});
app.get('/api/gps/worker-status', requireAuthentication, requirePermission('MANAGE_SYSTEM'), async (req, res) => {
  try {
    const raw = await requireRedisClient().get(GPS_WORKER_STATUS_KEY);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      success: true,
      enabled: GPS_BACKGROUND_WORKER_ENABLED,
      result: raw ? JSON.parse(raw) : null,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to retrieve GPS Worker status.', 500);
  }
});
app.get('/api/gps/vehicle-cycle', requireAuthentication, requirePermission('VIEW_LIVE_MAP'), async (req, res) => {
  try {
    const licensePlate = cleanText(req.query.licensePlate);
    if (!licensePlate) throw new Error('licensePlate is required.');
    const result = await readVehicleCycleState(licensePlate);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ success: true, result, timestamp: new Date().toISOString() });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to retrieve GPS Vehicle Cycle.');
  }
});
app.get('/api/gps/geofences', requireAuthentication, requirePermission('VIEW_LIVE_MAP'), (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    success: true,
    geofences: GPS_GEOFENCES,
      tpcapSitePolygon: TPCAP_SITE_POLYGON,
    config: {
      parkingSpeedThresholdKmh: GPS_PARKING_SPEED_THRESHOLD_KMH,
      dwellThresholdSeconds: Math.floor(GPS_DWELL_THRESHOLD_MS / 1000),
      gpsStaleThresholdSeconds: Math.floor(GPS_STALE_THRESHOLD_MS / 1000),
      movementGraceSeconds: Math.floor(GPS_MOVEMENT_GRACE_MS / 1000),
      autoStampEnabled: GPS_AUTO_STAMP_ETA_ENABLED,
      autoStampEtaEnabled: GPS_AUTO_STAMP_ETA_ENABLED,
      autoStampEtdEnabled: GPS_AUTO_STAMP_ETD_ENABLED,
      etdReconciliationEnabled: GPS_ETD_RECONCILIATION_ENABLED,
    },
    timestamp: new Date().toISOString(),
  });
});
app.get('/api/gps/dock-status/:codeRun', requireAuthentication, requirePermission('VIEW_LIVE_MAP'), async (req, res) => {
  try {
    const codeRun = normalizeCodeRun(req.params.codeRun);
    let state = await readGpsDwellState(codeRun);
    if (!state) {
      const client = requireRedisClient();
      const keys = [];
      let cursor = '0';
      do {
        const result = await client.scan(cursor, { MATCH: `${GPS_DWELL_KEY_PREFIX}${codeRun}:*`, COUNT: 20 });
        cursor = String(result.cursor);
        keys.push(...result.keys);
      } while (cursor !== '0' && keys.length < 20);
      const records = (await Promise.all(keys.map(key => client.get(key))))
        .filter(Boolean)
        .map(value => { try { return JSON.parse(value); } catch { return null; } })
        .filter(Boolean)
        .sort((a, b) => Date.parse(b.evaluatedAt || 0) - Date.parse(a.evaluatedAt || 0));
      state = records[0] || null;
    }
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      success: true,
      codeRun,
      result: state ? createGpsDockResult(state) : null,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to retrieve GPS Dock status.');
  }
});
app.post('/api/gps/dock/evaluate', requireAuthentication, requirePermission('STAMP_TRUCK'), async (req, res) => {
  try {
    const result = await evaluateGpsDock(req.body);
    req.auditDetails = {
      status: result.status,
      geofenceId: result.geofenceId,
      distanceMeters: result.distanceMeters,
      speedKmh: result.speedKmh,
      dwellSeconds: result.dwellSeconds,
      readyForGpsStampEta: result.readyForGpsStampEta,
    };
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      success: true,
      result,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to evaluate GPS Dock status.');
  }
});
app.delete('/api/gps/dock-status/:codeRun', requireAuthentication, requirePermission('MANAGE_SYSTEM'), async (req, res) => {
  try {
    const codeRun = normalizeCodeRun(req.params.codeRun);
    const client = requireRedisClient();
    const deletedCount = await client.del(getGpsDwellKey(codeRun));
    req.auditDetails = { deletedCount };
    return res.status(200).json({
      success: true,
      codeRun,
      deleted: deletedCount > 0,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to reset GPS Dock status.');
  }
});
app.get('/api/reports/daily-plans', requireAuthentication, requirePermission('VIEW_REPORT'), async (req, res) => {
  let startDate, endDate;
  try {
    startDate = validateDateText(req.query.startDate, 'startDate');
    endDate = validateDateText(req.query.endDate, 'endDate');
    if (endDate < startDate || (Date.parse(endDate + 'T00:00:00Z') - Date.parse(startDate + 'T00:00:00Z')) / 86400000 >= 92) {
      throw new Error('Invalid report date range (maximum 92 days).');
    }
  } catch (error) {
    return res.status(400).json({ success: false, error: 'Select a valid report range of no more than 92 days.' });
  }
  try {
    const result = await requestAppsScriptGet('getReportDataByRange', { startDate, endDate });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to retrieve report data.', 502);
  }
});

app.get('/api/trucks', requireAuthentication, requirePermission('VIEW_DASHBOARD'), async (req, res) => {
  try {
    const forceRefresh = cleanText(req.query.refresh).toLowerCase() === 'true';
    if (forceRefresh) await synchronizeGpsWorkerRealtime();
    let realtimeResult;
    try {
      realtimeResult = await getSharedGpsWorkerRealtime();
    } catch {
      realtimeResult = await synchronizeGpsWorkerRealtime();
    }
    const requestedDate = cleanText(req.query.date);
    const dateText = requestedDate
      ? validateDateText(requestedDate, 'date')
      : getBangkokDateText(new Date());
    const dailyPlanResult = await getGpsWorkerDailyPlan(dateText);
    if (GPS_PUSH_READ_ENABLED) realtimeResult = await overlayPushedGps(realtimeResult);
    const snapshot = realtimeResult.realtime;
    const responseData = {
      status: 'success',
      plan: dailyPlanResult.plan,
      actual: Array.isArray(snapshot?.actual) ? snapshot.actual : [],
      gps: Array.isArray(snapshot?.gps) ? snapshot.gps : [],
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-ELIVE-Data-Source', realtimeResult.source);
    return res.status(200).json({
      ...responseData,
      meta: {
        source: realtimeResult.source,
        planSource: dailyPlanResult.source,
        requestedPlanDate: requestedDate || null,
        effectivePlanDate: dateText,
        gpsSource: realtimeResult.gpsSource || 'legacy',
        gpsBatchAt: realtimeResult.gpsBatchAt || null,
        gpsLegacyFallbackRows: realtimeResult.gpsLegacyFallbackRows || 0,
        gpsMergeReason: realtimeResult.gpsMergeReason || null,
        cacheAgeSeconds: Math.max(0, Math.round(realtimeResult.fallbackAgeMs / 1000)),
        realtimeFallbackUsed: realtimeResult.fallbackUsed,
        sharedRealtimeSnapshot: true,
        directGetTrucksUsed: false,
        serverTime: new Date().toISOString(),
      },
    });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to retrieve truck data.', 502);
  }
});

app.get('/api/suppliers', requireAuthentication, requirePermission('VIEW_SUPPLIER'), async (req, res) => {
  try {
    const result = await requestAppsScriptGet('getSuppliers');
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.status(200).json(result);
  } catch (error) { return sendRouteError(res, error, 'Unable to retrieve Supplier Locations.', 502); }
});
app.post('/api/suppliers', requireAuthentication, requirePermission('MANAGE_SUPPLIER'), async (req, res) => {
  try {
    const row = normalizeSupplierLocation({ ...req.body, row: { ...(req.body?.row || req.body), updatedBy: req.auth.username } });
    const result = await requestAppsScriptPost('createSupplier', { row });
    req.auditDetails = { supplierCode: row.supplierCode, siteId: row.siteId };
    return res.status(201).json(result);
  } catch (error) { return sendRouteError(res, error, 'Unable to create Supplier Location.'); }
});
app.put('/api/suppliers/:supplierCode/:siteId', requireAuthentication, requirePermission('MANAGE_SUPPLIER'), async (req, res) => {
  try {
    const originalSupplierCode = cleanText(req.params.supplierCode).toUpperCase();
    const originalSiteId = cleanText(req.params.siteId).toUpperCase();
    const row = normalizeSupplierLocation({ ...req.body, row: { ...(req.body?.row || req.body), updatedBy: req.auth.username } });
    const result = await requestAppsScriptPost('updateSupplier', { originalSupplierCode, originalSiteId, row });
    req.auditDetails = { originalSupplierCode, originalSiteId, supplierCode: row.supplierCode, siteId: row.siteId };
    return res.status(200).json(result);
  } catch (error) { return sendRouteError(res, error, 'Unable to update Supplier Location.'); }
});
app.delete('/api/suppliers/:supplierCode/:siteId', requireAuthentication, requirePermission('MANAGE_SUPPLIER'), async (req, res) => {
  try {
    const supplierCode = cleanText(req.params.supplierCode).toUpperCase();
    const siteId = cleanText(req.params.siteId).toUpperCase();
    const result = await requestAppsScriptPost('deleteSupplier', { supplierCode, siteId, updatedBy: req.auth.username });
    req.auditDetails = { supplierCode, siteId, softDelete: true };
    return res.status(200).json(result);
  } catch (error) { return sendRouteError(res, error, 'Unable to deactivate Supplier Location.'); }
});
app.post('/api/suppliers/import', requireAuthentication, requirePermission('MANAGE_SUPPLIER'), async (req, res) => {
  try {
    const rows = normalizeSupplierImportRows(req.body?.rows).map(row => ({ ...row, updatedBy: req.auth.username }));
    const mode = cleanText(req.body?.mode || 'APPEND').toUpperCase();
    if (!['APPEND', 'REPLACE'].includes(mode)) throw new Error('mode must be APPEND or REPLACE.');
    const result = await requestAppsScriptPost('importSuppliers', { rows, mode }, APPS_SCRIPT_PLAN_CREATE_TIMEOUT_MS);
    req.auditDetails = { requestedCount: rows.length, mode };
    return res.status(200).json(result);
  } catch (error) { return sendRouteError(res, error, 'Unable to import Supplier Locations.'); }
});
app.get('/api/master-plan', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const forceRefresh =
      cleanText(req.query.refresh).toLowerCase() === 'true';
    const result = await getMasterPlanWithCache(forceRefresh);
    const cacheAgeMs = getMasterPlanCacheAgeMs();

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-ELIVE-Data-Source', result.source);

    return res.status(200).json({
      ...result.data,
      meta: {
        source: result.source,
        cacheAgeSeconds:
          cacheAgeMs === null
            ? 0
            : Math.max(0, Math.round(cacheAgeMs / 1000)),
        serverTime: new Date().toISOString(),
      },
    });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to retrieve Master Plan.', 502);
  }
});

app.post('/api/master-plan/rows', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    if (Array.isArray(req.body?.rows)) {
      const rows = normalizeMasterPlanRows(req.body.rows);
      const result = await requestAppsScriptPost('createMasterPlanRows', { rows }, MASTER_PLAN_CREATE_BATCH_TIMEOUT_MS);
      clearMasterPlanCache();
      req.auditDetails = { requestedCount: rows.length, createdCount: Number(result?.result?.createdCount ?? result?.createdCount ?? 0), failedCount: Number(result?.result?.failedCount ?? result?.failedCount ?? 0), requestStrategy: 'ONE_APPS_SCRIPT_REQUEST', mutationLockUsed: true };
      return res.status(201).json(result);
    }
    const row = normalizeMasterPlanRow(req.body);
    const result = await requestAppsScriptPost('createMasterPlanRow', { row });
    clearMasterPlanCache();
    req.auditDetails = { requestedCount: 1, createdCount: 1, failedCount: 0, requestStrategy: 'SINGLE_ROW_COMPATIBILITY', mutationLockUsed: true };
    return res.status(201).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to create Master Plan row.');
  }
});

app.put('/api/master-plan/rows/:sheetRow', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const sheetRow = normalizeMasterPlanSheetRow(req.params.sheetRow);
    const row = normalizeMasterPlanRow(req.body);
    const result = await requestAppsScriptPost('updateMasterPlanRow', {
      sheetRow,
      row,
    });

    clearMasterPlanCache();

    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to update Master Plan row.');
  }
});

app.delete('/api/master-plan/rows', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const sheetRows = normalizeMasterPlanSheetRows(req.body?.sheetRows);
    const result = await requestAppsScriptPost('deleteMasterPlanRows', { sheetRows }, MASTER_PLAN_DELETE_BATCH_TIMEOUT_MS);
    clearMasterPlanCache();
    req.auditDetails = {
      requestedCount: sheetRows.length,
      deletedCount: Number(result?.result?.deletedCount ?? result?.deletedCount ?? 0),
      failedCount: Number(result?.result?.failedCount ?? result?.failedCount ?? 0),
      deletionOrder: 'SHEET_ROW_DESCENDING',
      mutationLockUsed: true,
    };
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to delete selected Master Plan rows.');
  }
});
app.delete('/api/master-plan/rows/:sheetRow', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const sheetRow = normalizeMasterPlanSheetRow(req.params.sheetRow);
    const result = await requestAppsScriptPost('deleteMasterPlanRow', {
      sheetRow,
    });

    clearMasterPlanCache();

    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to delete Master Plan row.');
  }
});

app.post('/api/plans/preview', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const request = validatePlanPeriodRequest(req.body);
    const result = await requestAppsScriptPost('previewPlanPeriod', request);
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to preview Plan period.');
  }
});

app.post('/api/plans/create', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const request = validatePlanPeriodRequest(req.body);
    await waitForExistingAppsScriptReads();
    const result = await requestAppsScriptPost(
      'createPlanPeriod',
      request,
      APPS_SCRIPT_PLAN_CREATE_TIMEOUT_MS
    );
    clearTruckCache();
    clearMasterPlanCache();
    const dailyPlanCacheRefresh = await refreshCurrentGpsPlanCacheIfAffected(
      request.startDate,
      request.endDate
    );
    req.auditDetails = {
      source: request.source,
      startDate: request.startDate,
      endDate: request.endDate,
      createdRowCount: Number(result?.result?.createdRowCount || 0),
      mutationLockUsed: true,
      dailyPlanCacheRefresh,
    };
    return res.status(200).json(result);
  } catch (error) {
    const message = getErrorMessage(error);
    const uncertainResult =
      message.includes('This operation was aborted') ||
      message.includes('HTTP 404') ||
      message.includes('invalid JSON');
    if (uncertainResult) {
      req.auditDetails = {
        reason: 'PLAN_CREATE_RESULT_UNKNOWN',
        mutationLockUsed: true,
      };
      return res.status(202).json({
        success: true,
        status: 'unknown',
        result: {
          success: true,
          confirmationPending: true,
          reason: 'PLAN_CREATE_RESULT_UNKNOWN',
          message: 'ระบบส่งคำขอสร้างแผนแล้ว แต่ยังยืนยันผลตอบกลับไม่ได้ กรุณาตรวจสอบแผนประจำวันที่สร้างก่อนดำเนินการซ้ำ',
        },
        timestamp: new Date().toISOString(),
      });
    }
    return sendRouteError(res, error, 'Unable to create Plan period.');
  }
});

app.get('/api/plans/daily', requireAuthentication, requirePermission('VIEW_DASHBOARD'), async (req, res) => {
  try {
    const date = validateDateText(req.query.date, 'date');
    const result = await requestAppsScriptGet('getDailyPlans', { date });
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to retrieve daily Plans.');
  }
});

app.post('/api/plans/daily/batch', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const plans = normalizeDailyPlans(req.body?.plans);
    const affectedDates = [...new Set(plans.map(plan => plan.date))].sort();
    await waitForExistingAppsScriptReads();
    const result = await requestAppsScriptPost('createDailyPlansBatch', { plans }, DAILY_PLAN_CREATE_BATCH_TIMEOUT_MS);
    clearTruckCache();
    const dailyPlanCacheRefreshes = [];
    for (const date of affectedDates) dailyPlanCacheRefreshes.push(await refreshGpsWorkerDailyPlanCache(date));
    req.auditDetails = { requestedCount: plans.length, createdCount: Number(result?.result?.createdCount ?? result?.createdCount ?? 0), duplicateCount: Number(result?.result?.duplicateCount ?? result?.duplicateCount ?? 0), failedCount: Number(result?.result?.failedCount ?? result?.failedCount ?? 0), affectedDates, requestStrategy: 'ONE_APPS_SCRIPT_REQUEST', mutationLockUsed: true, dailyPlanCacheRefreshes };
    return res.status(201).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to create Daily Plans batch.');
  }
});
app.post('/api/plans/extra', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const plan = normalizeEditablePlan(req.body);
    const result = await requestAppsScriptPost('createExtraPlan', { plan });
    clearTruckCache();
    const dailyPlanCacheRefresh = await refreshGpsWorkerDailyPlanCache(plan.date);
    req.auditDetails = { dailyPlanCacheRefresh };
    return res.status(201).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to create Extra Plan.');
  }
});

app.put('/api/plans/:codeRun', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const codeRun = normalizeCodeRun(req.params.codeRun);
    const plan = normalizeEditablePlan(req.body);
    const result = await requestAppsScriptPost('updatePlan', {
      codeRun,
      plan,
      remark: plan.remark,
      groupCode: plan.groupCode,
    });

    clearTruckCache();
    const dailyPlanCacheRefresh = await refreshGpsWorkerDailyPlanCache(plan.date);
    req.auditDetails = { dailyPlanCacheRefresh };
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to update Plan.');
  }
});

app.post('/api/plans/delete-batch', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const input = Array.isArray(req.body?.codeRuns) ? req.body.codeRuns : [];
    const codeRuns = [...new Set(input.map(normalizeCodeRun))];
    if (!codeRuns.length) throw new Error('At least one codeRun is required.');
    if (codeRuns.length > DAILY_PLAN_DELETE_BATCH_MAX_ROWS) {
      throw new Error(`ลบได้สูงสุด ${DAILY_PLAN_DELETE_BATCH_MAX_ROWS} รายการต่อชุด`);
    }
    const result = await requestAppsScriptPost(
      'deletePlansBatch',
      { codeRuns },
      DAILY_PLAN_DELETE_BATCH_TIMEOUT_MS
    );
    clearTruckCache();
    await clearGpsWorkerDailyPlanCache();
    req.auditDetails = { requestedCount: codeRuns.length, deletedPlanCount: Number(result?.result?.deletedPlanCount || 0), deletedActualCount: Number(result?.result?.deletedActualCount || 0) };
    return res.status(200).json(result);
  } catch (error) { return sendRouteError(res, error, 'Unable to delete selected Plans.'); }
});

app.delete('/api/plans/:codeRun', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const codeRun = normalizeCodeRun(req.params.codeRun);
    const result = await requestAppsScriptPost('deletePlan', { codeRun });
    clearTruckCache();
    await clearGpsWorkerDailyPlanCache();
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to delete Plan.');
  }
});

async function reconcileManualStampSiteGroup(trip, dailyPlan, realtime) {
  if (GPS_ACTUAL_ONLY_SYNC_ENABLED) {
    const pushed = await readPushedGpsRows();
    if (!pushed) return {evaluated:false,reason:'GPS_PUSH_FRESH_SNAPSHOT_UNAVAILABLE',queuedNoWorkCount:0};
    realtime = {...realtime,gps:pushed.rows};
  }
  const data = {
    plan: Array.isArray(dailyPlan?.plan) ? dailyPlan.plan : [],
    actual: Array.isArray(realtime?.actual) ? realtime.actual : [],
    gps: Array.isArray(realtime?.gps) ? realtime.gps : [],
  };
  const targetPlate = normalizeLicensePlate(trip.planLicensePlate);
  const gpsInputs = buildBackgroundGpsInputs(data)
    .filter(input => normalizeLicensePlate(input.licensePlate) === targetPlate)
    .sort((first, second) => {
      const firstTime = parseBangkokDateTime(first.gpsTime, 'gpsTime').getTime();
      const secondTime = parseBangkokDateTime(second.gpsTime, 'gpsTime').getTime();
      return secondTime - firstTime;
    });
  const latestGps = gpsInputs[0] || null;
  if (!latestGps) {
    console.log(JSON.stringify({
      logType: 'ELIVE_MANUAL_STAMP_SITE_GROUP',
      event: 'MANUAL_STAMP_SITE_GROUP_SKIPPED_NO_GPS',
      codeRun: trip.codeRun,
      licensePlate: trip.planLicensePlate,
      planDate: trip.planDate,
      groupCode: trip.groupCode || null,
    }));
    return {
      evaluated: false,
      reason: 'NO_GPS_FOR_LICENSE_PLATE',
      queuedNoWorkCount: 0,
    };
  }
  const parsedInput = {
    ...latestGps,
    gpsTime: parseBangkokDateTime(latestGps.gpsTime, 'gpsTime'),
    receivedAt: parseBangkokDateTime(latestGps.receivedAt, 'receivedAt'),
    speedKmh: Number(latestGps.speedKmh ?? latestGps.speed),
  };
  const noWorkCollector = new Map();
  const siteGroupResults = await reconcileSkippedRDockAfterLsp(
    parsedInput,
    data,
    noWorkCollector
  );
  const noWorkSummary = await flushGpsNoWorkBatch(noWorkCollector, data);
  const isInsideSite = isPointInsidePolygon(
    parsedInput.latitude,
    parsedInput.longitude
  );
  console.log(JSON.stringify({
    logType: 'ELIVE_MANUAL_STAMP_SITE_GROUP',
    event: 'MANUAL_STAMP_SITE_GROUP_RECONCILED',
    codeRun: trip.codeRun,
    licensePlate: trip.planLicensePlate,
    planDate: trip.planDate,
    groupCode: trip.groupCode || null,
    gpsTime: parsedInput.gpsTime.toISOString(),
    isInsideSite,
    queuedNoWorkCount: noWorkCollector.size,
    noWorkWrittenCount: Number(noWorkSummary?.written || 0),
    noWorkAlreadyFinalCount: Number(noWorkSummary?.alreadyFinal || 0),
    noWorkFailedCount: Number(noWorkSummary?.failed || 0),
  }));
  return {
    evaluated: true,
    gpsTime: parsedInput.gpsTime.toISOString(),
    isInsideSite,
    queuedNoWorkCount: noWorkCollector.size,
    noWorkSummary,
    siteGroupResultCount: Array.isArray(siteGroupResults) ? siteGroupResults.length : 0,
  };
}

app.post('/api/plans/:codeRun/stamp', requireAuthentication, requirePermission('STAMP_TRUCK'), async (req, res) => {
  try {
    const codeRun = normalizeCodeRun(req.params.codeRun);
    const stampType = normalizeStampType(req.body?.stampType);
    const override = req.body?.override === true;
    if (override && req.auth.role !== 'ADMIN') {
      return res.status(403).json({ success: false, error: 'Admin permission is required for Stamp override.' });
    }
    let realtimeResult;
    try {
      realtimeResult = await getSharedGpsWorkerRealtime();
    } catch {
      realtimeResult = await synchronizeGpsWorkerRealtime();
    }
    const dailyPlanResult = await getGpsWorkerDailyPlan(getBangkokDateText(new Date()));
    const trip = findTripByCodeRun({
      plan: dailyPlanResult.plan,
      actual: realtimeResult.realtime.actual,
      gps: realtimeResult.realtime.gps,
    }, codeRun);
    if (trip.noWorkAction) {
      req.auditDetails = {
        stampType,
        reason: 'STAMP_BLOCKED_NO_WORK',
      };
      return res.status(409).json({
        success: false,
        error: 'รายการนี้ถูกระบุว่าไม่มีงาน จึงไม่สามารถ Stamp ได้',
        reason: 'STAMP_BLOCKED_NO_WORK',
      });
    }
    if (stampType === 'ETA' && trip.stampEtd) throw new Error('Cannot Stamp ETA because this trip already has Stamp ETD.');
    if (stampType === 'ETD' && !trip.stampEta) throw new Error('Stamp ETA is required before Stamp ETD.');
    const stampSource = override ? 'SUPERVISOR_OVERRIDE' : 'MANUAL';
    const stampTime = cleanText(req.body?.stampTime) || new Date().toISOString();
    if (stampType === 'ETA' && !override) {
      const etaWindow = getEtaWindowDecision(trip.planDate, trip.planEta, stampTime);
      if (!etaWindow.allowed) {
        req.auditDetails = { stampType, stampSource, reason: etaWindow.reason, etaWindow };
        return res.status(409).json({
          success: false,
          error: `ยังไม่สามารถ Stamp ETA ได้ สามารถบันทึกได้ล่วงหน้าสูงสุด ${GPS_NEXT_TRIP_EARLY_WINDOW_MINUTES} นาทีจาก Plan ETA`,
          reason: etaWindow.reason,
          etaWindow,
        });
      }
    }
    const result = await stampActualData({
      codeRun,
      stampType,
      stampSource,
      stampTime,
      stampedBy: req.auth.username,
      overrideReason: override ? cleanText(req.body?.overrideReason) : '',
    });
    const refresh = await refreshRealtimeAfterMutation();
    const confirmedActualRow = findActualRowByCodeRun(refresh.realtime?.actual, codeRun);
    let siteGroupReconciliation = null;
    try {
      const refreshedTrip = findTripByCodeRun({
        plan: dailyPlanResult.plan,
        actual: refresh.realtime?.actual,
        gps: refresh.realtime?.gps,
      }, codeRun);
      siteGroupReconciliation = await reconcileManualStampSiteGroup(
        refreshedTrip,
        dailyPlanResult,
        refresh.realtime
      );
    } catch (siteGroupError) {
      siteGroupReconciliation = {
        evaluated: false,
        reason: 'MANUAL_STAMP_SITE_GROUP_RECONCILIATION_FAILED',
        error: getErrorMessage(siteGroupError),
      };
      console.error(JSON.stringify({
        logType: 'ELIVE_MANUAL_STAMP_SITE_GROUP',
        event: 'MANUAL_STAMP_SITE_GROUP_RECONCILIATION_FAILED',
        codeRun,
        stampType,
        stampSource,
        error: getErrorMessage(siteGroupError),
      }));
    }
    req.auditDetails = {
      stampType,
      stampSource,
      written: result?.result?.written !== false,
      reason: result?.result?.reason || null,
      snapshotRefreshed: refresh.snapshotRefreshed,
      siteGroupEvaluated: siteGroupReconciliation?.evaluated === true,
      siteGroupInsideSite: siteGroupReconciliation?.isInsideSite ?? null,
      siteGroupQueuedNoWorkCount: Number(siteGroupReconciliation?.queuedNoWorkCount || 0),
    };
    return res.status(200).json({
      ...result,
      confirmedActualRow,
      snapshotRefreshed: refresh.snapshotRefreshed,
      realtimeSource: refresh.realtimeSource,
      siteGroupReconciliation,
      timestamp: refresh.refreshedAt,
    });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to Stamp Actual data.');
  }
});
app.post('/api/plans/:codeRun/confirm-work-detail', requireAuthentication, requirePermission('SUBMIT_ACTION'), async (req, res) => {
  try {
    const codeRun = normalizeCodeRun(req.params.codeRun);
    const result = await requestAppsScriptPost('confirmWorkDetail', { codeRun });
    clearTruckCache();
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to confirm Work Detail.');
  }
});

app.post('/api/plans/:codeRun/cancel', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const codeRun = normalizeCodeRun(req.params.codeRun);
    const result = await requestAppsScriptPost('cancelPlan', { codeRun });
    if (!PLAN_REMARK_WRITE_THROUGH_ENABLED) {
      clearTruckCache();
      await clearGpsWorkerDailyPlanCache();
    }
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to cancel Plan.');
  }
});

app.post('/api/plans/:codeRun/restore', requireAuthentication, requirePermission('MANAGE_PLAN'), async (req, res) => {
  try {
    const codeRun = normalizeCodeRun(req.params.codeRun);
    const restoreAs = cleanText(req.body?.restoreAs || 'REGULAR').toUpperCase();

    if (restoreAs !== 'REGULAR' && restoreAs !== 'EXTRA') {
      throw new Error('restoreAs must be REGULAR or EXTRA.');
    }

    const result = await requestAppsScriptPost('restorePlan', {
      codeRun,
      restoreAs,
    });

    if (!PLAN_REMARK_WRITE_THROUGH_ENABLED) {
      clearTruckCache();
      await clearGpsWorkerDailyPlanCache();
    }
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, 'Unable to restore Plan.');
  }
});

app.post('/api/trucks/update', requireAuthentication, requirePermission('SUBMIT_ACTION'), async (req, res) => {
  try {
    const truckId = cleanText(req.body?.truckId);
    const newRow = req.body?.newRow;
    if (!truckId) throw new Error('truckId is required.');
    if (!Array.isArray(newRow)) throw new Error('newRow must be an array.');
    const normalizedRow = [...newRow];
    const actionProblem = cleanText(normalizedRow[6]);
    if (actionProblem.includes('GPS มีปัญหา')) {
      normalizedRow[1] = 'GPS_LOST';
      normalizedRow[2] = 'GPS_LOST';
    } else if (actionProblem.includes('ไม่มีงาน')) {
      normalizedRow[1] = 'NO_WORK';
      normalizedRow[2] = 'NO_DROP';
    }
    const result = await requestAppsScriptPost('updateTruck', { truckId, newRow: normalizedRow });
    const refresh = await refreshRealtimeAfterMutation();
    const confirmedActualRow = findActualRowByCodeRun(refresh.realtime?.actual, truckId);
    return res.status(200).json({ ...result, confirmedActualRow, snapshotRefreshed: refresh.snapshotRefreshed, realtimeSource: refresh.realtimeSource, timestamp: refresh.refreshedAt });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to update truck data.');
  }
});

app.get('/api/route-preview', requireAuthentication, requirePermission('VIEW_LIVE_MAP'), async (req, res) => {
  try {
    const latitude = Number(req.query.lat ?? req.query.latitude);
    const longitude = Number(req.query.lng ?? req.query.longitude);
    const destinationLatitude = Number(req.query.destinationLat);
    const destinationLongitude = Number(req.query.destinationLng);
    const destinationName = cleanText(req.query.destinationName || 'Destination').slice(0, 160);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return res.status(400).json({ success:false, error:'Invalid latitude.' });
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return res.status(400).json({ success:false, error:'Invalid longitude.' });
    if (!Number.isFinite(destinationLatitude) || destinationLatitude < -90 || destinationLatitude > 90) return res.status(400).json({ success:false, error:'Invalid destination latitude.' });
    if (!Number.isFinite(destinationLongitude) || destinationLongitude < -180 || destinationLongitude > 180) return res.status(400).json({ success:false, error:'Invalid destination longitude.' });
    const coordinates = `${longitude},${latitude};${destinationLongitude},${destinationLatitude}`;
    const url = `${OSRM_BASE_URL}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false&alternatives=false`;
    const response = await fetchWithTimeout(url,{method:'GET',headers:{Accept:'application/json','User-Agent':`ELIVE-API/${API_VERSION}.0`}},ROUTE_TIMEOUT_MS);
    const data = parseJsonText(await response.text(),'Routing service returned invalid JSON.');
    if (!response.ok || data.code !== 'Ok' || !Array.isArray(data.routes) || !data.routes[0]) throw new Error(data.message || 'No driving route was found.');
    const selectedRoute = data.routes[0];
    const distanceMeters = Number(selectedRoute.distance), durationSeconds = Number(selectedRoute.duration);
    const arrival = new Date(Date.now() + durationSeconds * 1000);
    res.setHeader('Cache-Control','private, max-age=120');
    return res.status(200).json({ success:true, origin:{latitude,longitude}, destination:{name:destinationName,latitude:destinationLatitude,longitude:destinationLongitude}, distanceMeters, distanceKilometers:distanceMeters/1000, durationSeconds, durationMinutes:durationSeconds/60, estimatedArrival:arrival.toISOString(), estimatedArrivalBangkok:arrival.toLocaleString('en-GB',{timeZone:'Asia/Bangkok',hour12:false}), geometry:selectedRoute.geometry });
  } catch (error) { return sendRouteError(res,error,'Unable to calculate route preview.',502); }
});

app.get('/api/route-to-tpcap', requireAuthentication, requirePermission('VIEW_LIVE_MAP'), async (req, res) => {
  try {
    const latitude = Number(req.query.lat ?? req.query.latitude);
    const longitude = Number(req.query.lng ?? req.query.longitude);

    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      return res.status(400).json({ success: false, error: 'Invalid latitude.' });
    }
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      return res.status(400).json({ success: false, error: 'Invalid longitude.' });
    }

    const requestRoute = async (waypoints) => {
      const coordinates = waypoints
        .map((point) => `${point.longitude},${point.latitude}`)
        .join(';');
      const routeUrl =
        `${OSRM_BASE_URL}/route/v1/driving/${coordinates}` +
        '?overview=full&geometries=geojson&steps=false&alternatives=true';
      const routeResponse = await fetchWithTimeout(
        routeUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': `ELIVE-API/${API_VERSION}.0`,
          },
        },
        ROUTE_TIMEOUT_MS
      );
      const routeData = parseJsonText(
        await routeResponse.text(),
        'Routing service returned invalid JSON.'
      );
      if (!routeResponse.ok || routeData.code !== 'Ok') {
        throw new Error(routeData.message || 'No driving route was found.');
      }
      return Array.isArray(routeData.routes) ? routeData.routes : [];
    };

    const destinationWaypoints = [
      {
        latitude: TPCAP_GREEN_ENTRY_LATITUDE,
        longitude: TPCAP_GREEN_ENTRY_LONGITUDE,
      },
      { latitude: TPCAP_LATITUDE, longitude: TPCAP_LONGITUDE },
    ];
    const origin = { latitude, longitude };
    const normalRoutes = await requestRoute([origin, ...destinationWaypoints]);
    if (normalRoutes.length === 0) throw new Error('No driving route was found.');

    let selectedRoute = normalRoutes
      .filter((candidate) => !getForbiddenRoutePointHit(candidate.geometry))
      .sort((left, right) => Number(left.duration) - Number(right.duration))[0] || null;
    const blockedRoute = normalRoutes[0];
    let rerouted = false;
    let selectedAvoidPoint = null;
    let attemptedCandidates = 0;

    if (!selectedRoute) {
      const toRadians = (degrees) => degrees * Math.PI / 180;
      const toDegrees = (radians) => radians * 180 / Math.PI;
      const pointAtDistanceAndBearing = (center, distanceMeters, bearingDegrees) => {
        const earthRadiusMeters = 6371000;
        const angularDistance = distanceMeters / earthRadiusMeters;
        const bearing = toRadians(bearingDegrees);
        const latitude1 = toRadians(center.latitude);
        const longitude1 = toRadians(center.longitude);
        const latitude2 = Math.asin(
          Math.sin(latitude1) * Math.cos(angularDistance) +
          Math.cos(latitude1) * Math.sin(angularDistance) * Math.cos(bearing)
        );
        const longitude2 = longitude1 + Math.atan2(
          Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude1),
          Math.cos(angularDistance) - Math.sin(latitude1) * Math.sin(latitude2)
        );
        return {
          latitude: toDegrees(latitude2),
          longitude: toDegrees(longitude2),
          distanceMeters,
          bearingDegrees,
        };
      };

      const avoidDistancesMeters = [120, 200, 350];
      const avoidBearingsDegrees = [0, 45, 90, 135, 180, 225, 270, 315];
      const avoidPoints = TPCAP_FORBIDDEN_ROUTE_POINTS.flatMap((forbiddenPoint) =>
        avoidDistancesMeters.flatMap((distanceMeters) =>
          avoidBearingsDegrees.map((bearingDegrees) => ({
            ...pointAtDistanceAndBearing(forbiddenPoint, distanceMeters, bearingDegrees),
            forbiddenPointId: forbiddenPoint.id,
          }))
        )
      );
      const validCandidates = [];
      const batchSize = 4;

      for (let offset = 0; offset < avoidPoints.length; offset += batchSize) {
        const batch = avoidPoints.slice(offset, offset + batchSize);
        const batchResults = await Promise.allSettled(
          batch.map(async (avoidPoint) => {
            attemptedCandidates += 1;
            const routes = await requestRoute([
              origin,
              { latitude: avoidPoint.latitude, longitude: avoidPoint.longitude },
              ...destinationWaypoints,
            ]);
            return routes
              .filter((candidate) => !getForbiddenRoutePointHit(candidate.geometry))
              .map((candidate) => ({ route: candidate, avoidPoint }));
          })
        );
        for (const result of batchResults) {
          if (result.status === 'fulfilled') validCandidates.push(...result.value);
        }
      }

      validCandidates.sort(
        (left, right) => Number(left.route.duration) - Number(right.route.duration)
      );
      if (validCandidates.length > 0) {
        selectedRoute = validCandidates[0].route;
        selectedAvoidPoint = validCandidates[0].avoidPoint;
        rerouted = true;
        console.info(JSON.stringify({
          logType: 'ELIVE_ROUTE',
          event: 'FORBIDDEN_ROUTE_REROUTED',
          origin,
          attemptedCandidates,
          validCandidates: validCandidates.length,
          selectedAvoidPoint,
          distanceMeters: Number(selectedRoute.distance),
          durationSeconds: Number(selectedRoute.duration),
        }));
      }
    }

    if (!selectedRoute) {
      const forbiddenIntersection = getForbiddenRoutePointHit(blockedRoute.geometry);
      console.warn(JSON.stringify({
        logType: 'ELIVE_ROUTE',
        event: 'FORBIDDEN_ROUTE_NO_SAFE_ALTERNATIVE',
        origin,
        attemptedCandidates,
        forbiddenIntersection,
      }));
      const distanceMeters = Number(blockedRoute.distance);
      const durationSeconds = Number(blockedRoute.duration);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({
        success: true,
        blocked: true,
        rerouted: false,
        reason: 'ROUTE_BLOCKED_BY_FORBIDDEN_POINT',
        warning: 'ไม่พบเส้นทางอื่นที่หลบจุดห้ามใช้ได้',
        origin,
        waypoint: {
          name: 'TPCAP Green Entry',
          latitude: TPCAP_GREEN_ENTRY_LATITUDE,
          longitude: TPCAP_GREEN_ENTRY_LONGITUDE,
        },
        destination: {
          name: 'TPCAP',
          latitude: TPCAP_LATITUDE,
          longitude: TPCAP_LONGITUDE,
        },
        forbiddenPoints: TPCAP_FORBIDDEN_ROUTE_POINTS,
        forbiddenIntersection,
        attemptedCandidates,
        distanceMeters,
        distanceKilometers: Number((distanceMeters / 1000).toFixed(1)),
        durationSeconds,
        durationMinutes: Math.max(1, Math.round(durationSeconds / 60)),
        geometry: blockedRoute.geometry,
        timestamp: new Date().toISOString(),
      });
    }

    const distanceMeters = Number(selectedRoute.distance);
    const durationSeconds = Number(selectedRoute.duration);
    const estimatedArrival = new Date(Date.now() + durationSeconds * 1000);
    res.setHeader('Cache-Control', rerouted ? 'no-store' : 'public, max-age=45');
    return res.status(200).json({
      success: true,
      blocked: false,
      rerouted,
      routeSelection: rerouted ? 'SAFE_ALTERNATIVE' : 'NORMAL',
      attemptedCandidates,
      avoidPoint: selectedAvoidPoint,
      origin,
      waypoint: {
        name: 'TPCAP Green Entry',
        latitude: TPCAP_GREEN_ENTRY_LATITUDE,
        longitude: TPCAP_GREEN_ENTRY_LONGITUDE,
      },
      destination: {
        name: 'TPCAP',
        latitude: TPCAP_LATITUDE,
        longitude: TPCAP_LONGITUDE,
      },
      forbiddenPoints: TPCAP_FORBIDDEN_ROUTE_POINTS,
      distanceMeters,
      distanceKilometers: Number((distanceMeters / 1000).toFixed(1)),
      durationSeconds,
      durationMinutes: Math.max(1, Math.round(durationSeconds / 60)),
      estimatedArrival: estimatedArrival.toISOString(),
      estimatedArrivalBangkok: estimatedArrival.toLocaleString('en-GB', {
        timeZone: 'Asia/Bangkok',
        hour12: false,
      }),
      geometry: selectedRoute.geometry,
    });
  } catch (error) {
    return sendRouteError(res, error, 'Unable to calculate route.', 502);
  }
});

app.get(
  '/api/admin/sessions',
  requireAuthentication,
  requireMinimumRole('ADMIN'),
  async (req, res) => {
    try {
      const result = await listActiveSessions();
      req.auditDetails = {
        activeUsers: result.activeUserCount,
        activeSessions: result.activeSessionCount,
      };
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({
        success: true,
        summary: {
          activeUsers: result.activeUserCount,
          activeSessions: result.activeSessionCount,
        },
        users: result.users,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      return sendRouteError(res, error, 'Unable to list active Sessions.', 500);
    }
  }
);

app.post(
  '/api/admin/sessions/revoke-user',
  requireAuthentication,
  requireMinimumRole('ADMIN'),
  async (req, res) => {
    try {
      const result = await revokeUserSessions(
        req.body?.username,
        req.authSessionTokenHash
      );
      req.auditDetails = { revokedCount: result.revokedCount };
      return res.status(200).json({
        success: true,
        username: result.username,
        revokedCount: result.revokedCount,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      if (getErrorMessage(error) === 'LOGIN_PAYLOAD_INVALID') {
        return res.status(400).json({
          success: false,
          error: 'A valid username is required.',
        });
      }
      return sendRouteError(res, error, 'Unable to revoke user Sessions.', 500);
    }
  }
);

app.post(
  '/api/admin/sessions/revoke-all',
  requireAuthentication,
  requireMinimumRole('ADMIN'),
  async (req, res) => {
    try {
      const result = await revokeAllSessions(req.authSessionTokenHash);
      req.auditDetails = { revokedCount: result.revokedCount };
      return res.status(200).json({
        success: true,
        revokedCount: result.revokedCount,
        currentAdminSessionPreserved: true,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      return sendRouteError(res, error, 'Unable to revoke all Sessions.', 500);
    }
  }
);

app.post(
  '/api/cache/daily-plan/clear',
  requireAuthentication,
  requireMinimumRole('ADMIN'),
  async (req, res) => {
    try {
      const date = validateDateText(req.body?.date, 'date');
      const cacheKey = getGpsDailyPlanCacheKey(date);
      const client = requireRedisClient();
      const deletedDailyPlanCacheCount = await client.del(cacheKey);
      clearTruckCache();

      const freshResult = await getGpsWorkerDailyPlan(date, true);
      const rowCount = Math.max(0, freshResult.plan.length - 1);

      req.auditDetails = {
        date,
        cacheKeyHash: hashAuditValue(cacheKey),
        deletedDailyPlanCacheCount,
        refreshedFrom: freshResult.source,
        rowCount,
      };
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({
        success: true,
        date,
        deletedDailyPlanCacheCount,
        refreshed: true,
        source: freshResult.source,
        rowCount,
        message: `ล้างแคชแผนวันที่ ${date} และโหลดข้อมูลสดใหม่แล้ว`,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      return sendRouteError(res, error, 'Unable to clear Daily Plan cache.', 500);
    }
  }
);

app.post('/api/cache/clear', requireAuthentication, requireMinimumRole('ADMIN'), async (req, res) => {
  clearTruckCache();
  clearMasterPlanCache();
  const deletedDailyPlanCacheCount = await clearGpsWorkerDailyPlanCache();
  const deletedRealtimeCacheCount = await requireRedisClient().del(GPS_REALTIME_CACHE_KEY);

  return res.json({
    success: true,
    deletedDailyPlanCacheCount,
    deletedRealtimeCacheCount,
    message: 'ELIVE API cache cleared.',
    timestamp: new Date().toISOString(),
  });
});

app.use((req, res) => {
  return res.status(404).json({
    success: false,
    error: 'API route not found.',
    path: req.path,
  });
});

app.use((error, req, res, next) => {
  console.error('Server error:', error);

  return res.status(500).json({
    success: false,
    error: getErrorMessage(error) || 'Internal server error.',
  });
});

try {
  validateAppsScriptUrl();
  validateAppsScriptSharedSecret();
  console.log('Apps Script URL and request signature validated:', getMaskedAppsScriptUrl());
} catch (error) {
  console.error('Apps Script configuration warning:', getErrorMessage(error));
}

async function shutdown(signal) {
  console.log(`Received ${signal}. Shutting down safely.`);
  await stopDailyPlanRetentionScheduler();
  await stopGpsBackgroundWorker();
  if (redisClient?.isOpen) await redisClient.quit().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });
async function startServer(){
  await initializeRedis();
  await maintainPendingStampSchedule(true);
  const bootstrapOperation = getGpsOperationDecision(new Date());
  if (GPS_PUSH_ENABLED && !bootstrapOperation.isSunday && bootstrapOperation.minuteOfDay >= 345 && bootstrapOperation.minuteOfDay < 1080) queueGpsPlanBootstrap(bootstrapOperation.operationDate);
  startGpsBackgroundWorker();
  startDailyPlanRetentionScheduler();
  if (SERVICE_MODE === 'worker') {
    if (!GPS_BACKGROUND_WORKER_ENABLED) throw new Error('SERVICE_MODE worker requires GPS_BACKGROUND_WORKER_ENABLED=true.');
    console.log(`ELIVE GPS Background Worker version ${API_VERSION} is running.`);
    return;
  }
  app.listen(PORT,'0.0.0.0',()=>{ console.log(`ELIVE API version ${API_VERSION} is running on port ${PORT}`); });
}
startServer().catch(error=>{ console.error('Unable to start ELIVE API:',getErrorMessage(error)); process.exit(1); });
