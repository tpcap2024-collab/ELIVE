import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import { mockTrucks } from './data';
import { LiveMap } from './components/LiveMap';
import { WarehouseStamp } from './components/WarehouseStamp';
import { PlatformDiagram } from './components/PlatformDiagram';
import BlankDiagram from './components/BlankDiagram';
import { IncidentCenter } from './components/IncidentCenter';
import { StatusBadge } from './components/StatusBadge';
import PlanManagement from './components/PlanManagement';
import MobileOperation from './components/MobileOperation';
import Report from './components/Report';
import SupplierManagement from './components/SupplierManagement';
import type { SupplierLocation } from './components/SupplierManagement';

import {
  GpsLocation,
  PerformanceStatus,
  Truck,
} from './types';

import {
  changeElivePassword,
  confirmWorkDetail,
  createSupplierLocation,
  deleteSupplierLocation,
  fetchSupplierLocations,
  importSupplierLocations,
  updateSupplierLocation,
  ELIVE_UNAUTHORIZED_EVENT,
  EliveAuthUser,
  EliveUserRole,
  fetchEliveDashboardData,
  fetchEliveSession,
  getAppsScriptUrl,
  isEliveUnauthorizedError,
  loginElive,
  logoutElive,
  normalizeLicensePlate,
  updateTruckInSheets,
} from './lib/sheets';

import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ClipboardList,
  Clock,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  LayoutDashboard,
  MapPin,
  Maximize2,
  Menu,
  Minimize2,
  MessageSquare,
  Network,
  Package,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  TabletSmartphone,
  Truck as TruckIcon,
  X,
} from 'lucide-react';

import {
  AnimatePresence,
  motion,
} from 'motion/react';

type CurrentView =
  | 'dashboard'
  | 'map'
  | 'warehouse'
  | 'diagram'
  | 'blank-diagram'
  | 'incident'
  | 'plan-management'
  | 'report'
  | 'supplier'
  | 'mobile';

interface ActionDialogState {
  isOpen: boolean;
  truck: Truck | null;
}

type DockFilter = 'ALL' | 'M1' | 'L1' | 'L2' | 'L3' | 'R1' | 'R2';

const DOCK_FILTERS: DockFilter[] = ['ALL', 'M1', 'L1', 'L2', 'L3', 'R2', 'R1'];

const ROWS_PER_PAGE = 20;
const REFRESH_INTERVAL = 60000;
const USER_ACTIVITY_THROTTLE_MS = 60000;
const DISPLAY_MODE_STORAGE_KEY = 'elive-display-mode';

type AppPermission =
  | 'VIEW_DASHBOARD'
  | 'VIEW_LIVE_MAP'
  | 'VIEW_PLATFORM'
  | 'VIEW_BLANK_DIAGRAM'
  | 'VIEW_REPORT'
  | 'USE_MOBILE_MODE'
  | 'STAMP_TRUCK'
  | 'SUBMIT_ACTION'
  | 'VIEW_ACTION_CENTER'
  | 'MANAGE_PLAN'
  | 'VIEW_SUPPLIER'
  | 'MANAGE_SUPPLIER'
  | 'MANAGE_SYSTEM';
const ROLE_PERMISSIONS: Record<EliveUserRole, ReadonlySet<AppPermission>> = {
  DEMO: new Set(['VIEW_BLANK_DIAGRAM']),
  TV_VIEWER: new Set(['VIEW_DASHBOARD', 'VIEW_LIVE_MAP', 'VIEW_PLATFORM']),
  OPERATOR: new Set(['USE_MOBILE_MODE', 'STAMP_TRUCK', 'SUBMIT_ACTION']),
  PLANNER: new Set(['VIEW_DASHBOARD', 'VIEW_LIVE_MAP', 'VIEW_PLATFORM', 'VIEW_REPORT', 'USE_MOBILE_MODE', 'STAMP_TRUCK', 'SUBMIT_ACTION', 'VIEW_ACTION_CENTER', 'MANAGE_PLAN', 'VIEW_SUPPLIER', 'MANAGE_SUPPLIER']),
  SUPERVISOR: new Set(['VIEW_DASHBOARD', 'VIEW_LIVE_MAP', 'VIEW_PLATFORM', 'VIEW_REPORT', 'SUBMIT_ACTION', 'VIEW_ACTION_CENTER']),
  ADMIN: new Set(['VIEW_BLANK_DIAGRAM', 'VIEW_DASHBOARD', 'VIEW_LIVE_MAP', 'VIEW_PLATFORM', 'VIEW_REPORT', 'USE_MOBILE_MODE', 'STAMP_TRUCK', 'SUBMIT_ACTION', 'VIEW_ACTION_CENTER', 'MANAGE_PLAN', 'VIEW_SUPPLIER', 'MANAGE_SUPPLIER', 'MANAGE_SYSTEM']),
};
function hasPermission(role: EliveUserRole, permission: AppPermission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}
function canAccessView(role: EliveUserRole, view: CurrentView): boolean {
  const requiredPermission: Record<CurrentView, AppPermission> = {
    dashboard: 'VIEW_DASHBOARD',
    map: 'VIEW_LIVE_MAP',
    diagram: 'VIEW_PLATFORM',
    'blank-diagram': 'VIEW_BLANK_DIAGRAM',
    warehouse: 'STAMP_TRUCK',
    incident: 'VIEW_ACTION_CENTER',
    'plan-management': 'MANAGE_PLAN',
    report: 'VIEW_REPORT',
    supplier: 'VIEW_SUPPLIER',
    mobile: 'USE_MOBILE_MODE',
  };
  return hasPermission(role, requiredPermission[view]);
}
function getDockGroup(value?: string): Exclude<DockFilter, 'ALL'> | '' {
  const normalized = String(value || '').replace(/\s+/g, '').toUpperCase();
  const match = normalized.match(/^(M1|L1|L2|L3|R1|R2)(?:-|$)/);
  return match ? (match[1] as Exclude<DockFilter, 'ALL'>) : '';
}

function isInboundProject(truck: Truck): boolean {
  return String(truck.project || '').trim().toUpperCase() === 'INBOUND';
}
function hasGpsLostAction(truck: Truck): boolean {
  const status = String(truck.status || '').trim().toUpperCase();
  const performanceStatus = String(truck.performanceStatus || '').trim().toUpperCase();
  const text = String(truck.actionProblem || '');
  const hasCompletedTrip = Boolean((truck.stampEta || truck.actualEta) && truck.stampEtd);
  return !hasCompletedTrip && (
    status === 'GPS_LOST' ||
    performanceStatus === 'GPS_LOST' ||
    text.includes('GPS มีปัญหา')
  );
}
function hasNoWorkAction(truck: Truck): boolean {
  const status = String(truck.status || '').trim().toUpperCase();
  const performanceStatus = String(truck.performanceStatus || '').trim().toUpperCase();
  const text = String(truck.actionProblem || '');
  return !hasGpsLostAction(truck) && (
    status === 'NO_WORK' ||
    performanceStatus === 'NO_DROP' ||
    text.includes('ไม่มีงาน')
  );
}
function getTruckStatusLabel(truck: Truck): string {
  if (hasGpsLostAction(truck)) return 'GPS LOST';
  if (hasNoWorkAction(truck)) return 'NO WORK';
  return String(truck.status || 'PLANNED').replaceAll('_', ' ');
}
function shouldSendToActionCenter(truck: Truck): boolean {
  const actionProblem = String(truck.actionProblem || '').trim();
  if (!actionProblem) return true;
  return !actionProblem.includes('ไม่มีงาน');
}
const NO_WORK_DISPLAY_DURATION_MS = 10 * 60 * 1000;
function parseActionUpdatedAt(truck: Truck): Date | null {
  const value = String((truck as Truck & { actionUpdatedAt?: string }).actionUpdatedAt || '').trim();
  if (!value) return null;
  const match = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (match) {
    const [, day, month, year, hour, minute, second = '00'] = match;
    const parsed = new Date(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${minute}:${second}+07:00`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const iso = value.includes('T') ? value : value.replace(' ', 'T');
  const parsed = new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}+07:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
function shouldKeepNoWorkVisible(truck: Truck): boolean {
  if (!hasNoWorkAction(truck)) return true;
  const updatedAt = parseActionUpdatedAt(truck);
  if (!updatedAt) return true;
  return Date.now() - updatedAt.getTime() <= NO_WORK_DISPLAY_DURATION_MS;
}

function getBangkokTodayText(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getPlanEtaSortValue(value?: string): number {
  const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return Number.MAX_SAFE_INTEGER;
  }
  return hour * 60 + minute;
}
function getGpsLocationEventTime(location: GpsLocation): Date | null {
  const source = location as GpsLocation & {
    gpsTime?: string;
    timestamp?: string;
    dateTime?: string;
    updatedAt?: string;
  };
  const value = String(
    source.gpsTime || source.timestamp || source.dateTime || source.updatedAt || ''
  ).trim();
  if (!value) return null;
  const parsed = new Date(value.includes('T') ? value : value.replace(' ', 'T'));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
function getBangkokDateFromDate(value: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(value);
}
const TPCAP_SITE_POLYGON: [number, number][] = [
  [13.628373770556774, 101.01488672623992],
  [13.624058460200862, 101.01077277012493],
  [13.62156363013412, 101.01457300431943],
  [13.625365805109753, 101.01794805367612],
];
function isInsideTpcapSite(latitude: number, longitude: number): boolean {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  let inside = false;
  for (let i = 0, j = TPCAP_SITE_POLYGON.length - 1; i < TPCAP_SITE_POLYGON.length; j = i++) {
    const [ay, ax] = TPCAP_SITE_POLYGON[j];
    const [by, bx] = TPCAP_SITE_POLYGON[i];
    const cross = (longitude - ax) * (by - ay) - (latitude - ay) * (bx - ax);
    if (Math.abs(cross) <= 1e-12 &&
        longitude >= Math.min(ax, bx) - 1e-10 && longitude <= Math.max(ax, bx) + 1e-10 &&
        latitude >= Math.min(ay, by) - 1e-10 && latitude <= Math.max(ay, by) + 1e-10) return true;
    if ((ay > latitude) !== (by > latitude) &&
        longitude < (bx - ax) * (latitude - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function dashboardGpsTime(location: GpsLocation): number {
  const raw = String(location.gpsTime || '').trim().replace(' ', 'T');
  return raw ? Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(raw) ? raw : `${raw}+07:00`) : NaN;
}
function isWaitingToUnload(truck: Truck, location: GpsLocation | undefined, now = Date.now()): boolean {
  if (!location || hasNoWorkAction(truck) || hasGpsLostAction(truck)) return false;
  if (!['TRAVELING', 'WAITING_AREA'].includes(truck.status)) return false;
  if (truck.stampEta || truck.actualEta || truck.stampEtd || truck.dockInTime) return false;
  const age = now - dashboardGpsTime(location);
  return Number.isFinite(age) && age >= 0 && age <= 300000 && String(truck.planDate || '').slice(0, 10) === getBangkokDateFromDate(new Date(now)) && isInsideTpcapSite(location.latitude, location.longitude);
}

// Only the earliest unfinished group for each vehicle and plan date may display Waiting.
function getActiveWaitingGroupIds(trucks: Truck[]): Set<string> {
  const vehicles = new Map<string, Map<string, Truck[]>>();
  for (const truck of trucks) {
    const plate = normalizeLicensePlate(truck.licensePlate);
    const date = String(truck.planDate || '').trim().slice(0, 10);
    if (!plate || !date) continue;
    const groupCode = String((truck as Truck & { groupCode?: string }).groupCode || '').trim().toUpperCase();
    const vehicleKey = JSON.stringify([plate, date]);
    const groupKey = groupCode ? JSON.stringify(['group', groupCode]) : JSON.stringify(['trip', truck.id]);
    let groups = vehicles.get(vehicleKey);
    if (!groups) { groups = new Map(); vehicles.set(vehicleKey, groups); }
    const rows = groups.get(groupKey) || [];
    rows.push(truck);
    groups.set(groupKey, rows);
  }
  const finished = (truck: Truck) => hasNoWorkAction(truck) ||
    ['COMPLETED', 'TRUCK_OUT'].includes(truck.status) || Boolean(truck.stampEtd && truck.stampEtd !== '-');
  const firstEta = (rows: Truck[]) => rows.reduce((min, row) => Math.min(min, getPlanEtaSortValue(row.planEta)), Number.MAX_SAFE_INTEGER);
  const active = new Set<string>();
  for (const groups of vehicles.values()) {
    const next = [...groups.entries()]
      .filter(([, rows]) => rows.some(row => !finished(row)))
      .sort((a, b) => firstEta(a[1]) - firstEta(b[1]) || a[0].localeCompare(b[0]))[0];
    if (next) for (const row of next[1]) if (!finished(row)) active.add(row.id);
  }
  return active;
}
export default function App() {
  const [trucks, setTrucks] = useState<Truck[]>(mockTrucks);
  const [gpsLocations, setGpsLocations] = useState<GpsLocation[]>([]);
    const [supplierLocations, setSupplierLocations] = useState<SupplierLocation[]>([]);  
    const [isLoadingSuppliers, setIsLoadingSuppliers] = useState(false);  
  const [currentView, setCurrentView] = useState<CurrentView>(() => {
    if (typeof window === 'undefined') return 'dashboard';
    return window.localStorage.getItem(DISPLAY_MODE_STORAGE_KEY) === 'mobile'
      ? 'mobile'
      : 'dashboard';
  });
  const [selectedGpsTruckId, setSelectedGpsTruckId] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState(getBangkokTodayText);
  const [isSidebarOpen, setIsSidebarOpen] = useState(window.innerWidth >= 768);
  const [lastUpdate, setLastUpdate] = useState('-');
  const [actionDialog, setActionDialog] = useState<ActionDialogState>({
    isOpen: false,
    truck: null,
  });
  const [workDetailTruck, setWorkDetailTruck] = useState<Truck | null>(null);
  const [isConfirmingWorkDetail, setIsConfirmingWorkDetail] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmNewPassword, setShowConfirmNewPassword] = useState(false);
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [changePasswordError, setChangePasswordError] = useState('');
  const [changePasswordSuccess, setChangePasswordSuccess] = useState('');
  const [showHiddenRows, setShowHiddenRows] = useState(false);
  const [selectedDockFilters, setSelectedDockFilters] = useState<Exclude<DockFilter, 'ALL'>[]>([
    'M1',
    'L1',
    'L2',
    'L3',
    'R2',
    'R1',
  ]);
  const [dashboardSearch, setDashboardSearch] = useState('');
  const [isDashboardFullscreen, setIsDashboardFullscreen] = useState(false);
  const [isGpsPopupOpen, setIsGpsPopupOpen] = useState(false);
  const [isGpsPopupFromMobile, setIsGpsPopupFromMobile] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isClearingPlanCache, setIsClearingPlanCache] = useState(false);
  const [hasLoadedSuccessfully, setHasLoadedSuccessfully] = useState(false);
  const [appLoginUser, setAppLoginUser] = useState('');
  const [appLoginPw, setAppLoginPw] = useState('');
  const [authenticatedUser, setAuthenticatedUser] = useState<EliveAuthUser | null>(null);
  const [isCheckingSession, setIsCheckingSession] = useState(true);
  const [isSubmittingLogin, setIsSubmittingLogin] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [sessionEndedMessage, setSessionEndedMessage] = useState('');
  const isAppLoggedIn = authenticatedUser !== null;

  const requestRunningRef = useRef(false);
  const dashboardFullscreenRef = useRef<HTMLElement | null>(null);
  const updateQueueRef = useRef<Promise<void>>(Promise.resolve());
  const trucksRef = useRef<Truck[]>(trucks);
  const lastActivitySignalAtRef = useRef(0);
  const activityRequestRunningRef = useRef(false);
  const authenticationGenerationRef = useRef(0);
  const pendingMutationIdsRef = useRef(new Set<string>());
  const [isSavingAction, setIsSavingAction] = useState(false);

  useEffect(() => {
    trucksRef.current = trucks;
  }, [trucks]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(
      DISPLAY_MODE_STORAGE_KEY,
      currentView === 'mobile' ? 'mobile' : 'desktop'
    );
  }, [currentView]);
  useEffect(() => {
    if (!authenticatedUser) return;
    if (authenticatedUser.role === 'DEMO') {
      if (currentView !== 'blank-diagram') setCurrentView('blank-diagram');
      return;
    }
    if (authenticatedUser.role === 'OPERATOR') {
      if (currentView !== 'mobile') setCurrentView('mobile');
      return;
    }
    if (!canAccessView(authenticatedUser.role, currentView)) {
      setCurrentView('dashboard');
    }
  }, [authenticatedUser, currentView]);

  useEffect(() => {
    const handleUnauthorized = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      authenticationGenerationRef.current += 1;
      requestRunningRef.current = false;
      activityRequestRunningRef.current = false;
      setAuthenticatedUser(null);
      setTrucks([]);
      trucksRef.current = [];
      setGpsLocations([]);
      setSupplierLocations([]);
      setSheetError(null);
      setHasLoadedSuccessfully(false);
      setIsRefreshing(false);
      setCurrentView('dashboard');
      setShowSettings(false);
      setShowChangePassword(false);
      setActionDialog({ isOpen: false, truck: null });
      setWorkDetailTruck(null);
      setIsGpsPopupOpen(false);
      setSelectedGpsTruckId(null);
      setSessionEndedMessage(
        detail?.message || 'Session หมดอายุ กรุณาเข้าสู่ระบบใหม่'
      );
    };

    window.addEventListener(ELIVE_UNAUTHORIZED_EVENT, handleUnauthorized);
    return () => window.removeEventListener(
      ELIVE_UNAUTHORIZED_EVENT,
      handleUnauthorized
    );
  }, []);

  useEffect(() => {
    let isActive = true;

    const restoreSession = async () => {
      try {
        const result = await fetchEliveSession();
        if (!isActive) return;
        if (result.success && result.authenticated && result.user) {
          setAuthenticatedUser(result.user);
        } else {
          setAuthenticatedUser(null);
        }
      } catch (error) {
        if (!isActive) return;
        if (!isEliveUnauthorizedError(error)) {
          console.error('Unable to restore ELIVE session:', error);
        }
        setAuthenticatedUser(null);
      } finally {
        if (isActive) setIsCheckingSession(false);
      }
    };

    void restoreSession();
    return () => {
      isActive = false;
    };
  }, []);

  useEffect(() => {
    if (!isAppLoggedIn) return;

    const sendActivitySignal = async () => {
      const now = Date.now();
      if (
        document.visibilityState !== 'visible' ||
        activityRequestRunningRef.current ||
        now - lastActivitySignalAtRef.current < USER_ACTIVITY_THROTTLE_MS
      ) return;

      lastActivitySignalAtRef.current = now;
      activityRequestRunningRef.current = true;
      try {
        const response = await fetch(`${getAppsScriptUrl()}/api/auth/activity`, {
          method: 'POST',
          credentials: 'include',
          headers: { Accept: 'application/json' },
        });
        if (response.status === 401) setAuthenticatedUser(null);
      } catch (error) {
        console.error('Unable to send ELIVE user activity signal:', error);
      } finally {
        activityRequestRunningRef.current = false;
      }
    };

    const handleUserActivity = () => void sendActivitySignal();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void sendActivitySignal();
    };
    const eventNames: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'scroll',
      'touchstart',
    ];

    for (const eventName of eventNames) {
      window.addEventListener(eventName, handleUserActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    void sendActivitySignal();

    return () => {
      for (const eventName of eventNames) {
        window.removeEventListener(eventName, handleUserActivity);
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isAppLoggedIn]);

  const loadData = useCallback(async () => {
    if (requestRunningRef.current) return;
    const authenticationGeneration = authenticationGenerationRef.current;

    requestRunningRef.current = true;
    setIsRefreshing(true);

    try {
      const data = await fetchEliveDashboardData(selectedDate, false);
      if (authenticationGeneration !== authenticationGenerationRef.current) return;

      if (data.trucks.length > 0) {
        const normalizedTrucks = data.trucks.map(truck => {
          if (hasGpsLostAction(truck)) {
            return { ...truck, status: 'GPS_LOST' as Truck['status'], performanceStatus: 'GPS_LOST' as const };
          }
          if (hasNoWorkAction(truck)) {
            return { ...truck, status: 'COMPLETED' as Truck['status'], performanceStatus: 'NO_DROP' as const };
          }
          return truck;
        });
        const guardedTrucks = normalizedTrucks.map(incoming => {
          if (!pendingMutationIdsRef.current.has(incoming.id)) return incoming;
          return trucksRef.current.find(local => local.id === incoming.id) || incoming;
        });
        setTrucks(guardedTrucks);
        trucksRef.current = guardedTrucks;
      }

      setGpsLocations(data.gpsLocations);
      setLastUpdate(
        new Date().toLocaleTimeString('en-GB', {
          timeZone: 'Asia/Bangkok',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        })
      );
      setSheetError(null);
      setHasLoadedSuccessfully(true);
    } catch (error) {
      if (isEliveUnauthorizedError(error)) return;
      console.error('Failed to fetch ELIVE data:', error);
      setSheetError(
        error instanceof Error ? error.message : 'Failed to fetch ELIVE data'
      );
    } finally {
      if (authenticationGeneration === authenticationGenerationRef.current) {
        requestRunningRef.current = false;
        setIsRefreshing(false);
      }
    }
  }, [selectedDate]);
  const loadSupplierLocations = useCallback(async () => {
    if (!authenticatedUser || !hasPermission(authenticatedUser.role, 'VIEW_SUPPLIER')) return;
    setIsLoadingSuppliers(true);
    try {
      const result = await fetchSupplierLocations();
      setSupplierLocations(result.rows);
      setSheetError(null);
    } catch (error) {
      if (isEliveUnauthorizedError(error)) return;
      console.error('Unable to load Supplier Locations:', error);
      setSheetError(error instanceof Error ? error.message : 'ไม่สามารถโหลด Supplier Locations ได้');
    } finally {
      setIsLoadingSuppliers(false);
    }
  }, [authenticatedUser]);

  useEffect(() => {
    if (!isAppLoggedIn || authenticatedUser?.role === 'DEMO') return;

    void loadData();
    const intervalId = window.setInterval(() => void loadData(), REFRESH_INTERVAL);
    return () => window.clearInterval(intervalId);
  }, [isAppLoggedIn, authenticatedUser?.role, loadData]);

  useEffect(() => {
    if (isAppLoggedIn && currentView === 'supplier') void loadSupplierLocations();
  }, [isAppLoggedIn, currentView, loadSupplierLocations]);

  useEffect(() => {
    setCurrentPage(1);
  }, [selectedDate, showHiddenRows, selectedDockFilters, dashboardSearch]);

  useEffect(() => {
    const syncDashboardFullscreenState = () => {
      const dashboardElement = dashboardFullscreenRef.current;
      setIsDashboardFullscreen(
        Boolean(dashboardElement && document.fullscreenElement === dashboardElement)
      );
    };

    document.addEventListener('fullscreenchange', syncDashboardFullscreenState);
    syncDashboardFullscreenState();

    return () => {
      document.removeEventListener('fullscreenchange', syncDashboardFullscreenState);
    };
  }, [currentView]);

  useEffect(() => {
    if (currentView !== 'dashboard') {
      setIsDashboardFullscreen(false);
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      const dashboardElement = dashboardFullscreenRef.current;
      setIsDashboardFullscreen(
        Boolean(dashboardElement && document.fullscreenElement === dashboardElement)
      );
    });

    return () => window.cancelAnimationFrame(frameId);
  }, [currentView]);

  const handleUpdateTruck = (
    id: string,
    updates: Partial<Truck>
  ): Promise<void> => {
    const currentTruck = trucksRef.current.find(truck => truck.id === id);
    if (!currentTruck) return Promise.resolve();

    const isStampMutation = updates.stampEta !== undefined || updates.stampEtd !== undefined;
    if (isStampMutation && hasNoWorkAction(currentTruck)) {
      const error = new Error('รายการนี้ถูกระบุว่าไม่มีงาน จึงไม่สามารถ Stamp ได้');
      setSheetError(error.message);
      return Promise.reject(error);
    }

    const noDropActionText = String(
      updates.actionProblem !== undefined
        ? updates.actionProblem
        : currentTruck.actionProblem || ''
    );
    const nextStampEta = updates.stampEta !== undefined ? updates.stampEta : currentTruck.stampEta || currentTruck.actualEta;
    const nextStampEtd = updates.stampEtd !== undefined ? updates.stampEtd : currentTruck.stampEtd;
    const hasCompletedGpsLostTrip = Boolean(nextStampEta && nextStampEtd);
    const willBeGpsLost = noDropActionText.includes('GPS มีปัญหา') && !hasCompletedGpsLostTrip;
    const willBeNoDrop = !willBeGpsLost && noDropActionText.includes('ไม่มีงาน');
    const optimisticTruck = {
      ...currentTruck,
      ...updates,
      ...(willBeGpsLost
        ? { status: 'GPS_LOST' as Truck['status'], performanceStatus: 'GPS_LOST' as const }
        : willBeNoDrop
          ? { status: 'COMPLETED' as Truck['status'], performanceStatus: 'NO_DROP' as const }
          : {}),
      ...(updates.actionProblem !== undefined || updates.actionStatus !== undefined
        ? { actionUpdatedAt: new Date().toISOString() }
        : {}),
    } as Truck;
    // Mark the row as pending before the optimistic state is rendered.
    // This prevents background refreshes from restoring stale sheet data while
    // this update is waiting behind earlier actions in the sequential queue.
    pendingMutationIdsRef.current.add(id);
    trucksRef.current = trucksRef.current.map(truck =>
      truck.id === id ? optimisticTruck : truck
    );
    setTrucks(trucksRef.current);

    const queuedUpdate = updateQueueRef.current.then(async () => {
      try {
        const confirmedTruck = await updateTruckInSheets(id, updates, currentTruck);
        trucksRef.current = trucksRef.current.map(truck => truck.id === id ? confirmedTruck : truck);
        setTrucks(trucksRef.current);
        pendingMutationIdsRef.current.delete(id);
        setSheetError(null);
      } catch (error) {
        pendingMutationIdsRef.current.delete(id);
        console.error('Failed to update sheet:', error);
        setSheetError(
          error instanceof Error ? error.message : 'Failed to update truck data'
        );
        await loadData();
        throw error;
      }
    });

    updateQueueRef.current = queuedUpdate.catch(() => undefined);
    return queuedUpdate;
  };

  const closeSidebarOnMobile = () => {
    if (window.innerWidth < 768) setIsSidebarOpen(false);
  };

  const changeView = (view: CurrentView) => {
    if (!authenticatedUser || !canAccessView(authenticatedUser.role, view)) {
      setCurrentView(authenticatedUser?.role === 'OPERATOR' ? 'mobile' : 'dashboard');
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(error => {
        console.error('Unable to exit fullscreen before changing view:', error);
      });
    }
    setIsDashboardFullscreen(false);
    setCurrentView(view);
    closeSidebarOnMobile();
  };

  const enterMobileMode = () => {
    if (!authenticatedUser || !hasPermission(authenticatedUser.role, 'USE_MOBILE_MODE')) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(error => {
        console.error('Unable to exit fullscreen before Mobile Mode:', error);
      });
    }
    setIsDashboardFullscreen(false);
    setCurrentView('mobile');
    setIsSidebarOpen(false);
  };

  const exitMobileMode = () => {
    if (authenticatedUser?.role === 'OPERATOR') return;
    setCurrentView('dashboard');
    setIsSidebarOpen(window.innerWidth >= 768);
  };

  const handleMobileStamp = async (truck: Truck, type: 'ETA' | 'ETD') => {
    if (!authenticatedUser || !hasPermission(authenticatedUser.role, 'STAMP_TRUCK')) throw new Error('บัญชีนี้ไม่มีสิทธิ์ Stamp');
    if (hasNoWorkAction(truck)) throw new Error('รายการไม่มีงานลง จึงไม่สามารถ Stamp ได้');
    if (type === 'ETD' && !(truck.stampEta || truck.actualEta)) throw new Error('ต้อง Stamp ETA ก่อน Stamp ETD');
    if (type === 'ETA' && (truck.stampEta || truck.actualEta)) throw new Error('รายการนี้มี Stamp ETA แล้ว');
    if (type === 'ETD' && truck.stampEtd) throw new Error('รายการนี้มี Stamp ETD แล้ว');
    const time = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).format(new Date());
    await handleUpdateTruck(truck.id, type === 'ETA' ? { stampEta: time, status: 'UNLOADING_AT_TPCAP' } : { stampEtd: time, status: 'COMPLETED' });
  };
  const handleOpenGps = (truckId: string) => {
    const openedFromMobile = currentView === 'mobile';
    const openPopup = () => {
      setSelectedGpsTruckId(truckId);
      setIsGpsPopupFromMobile(openedFromMobile);
      setIsGpsPopupOpen(true);
    };

    // Only Mobile Mode exits Full Screen. Live Dashboard and Platform Dashboard
    // keep their current Full Screen element while Live Map is open.
    if (openedFromMobile && document.fullscreenElement) {
      void document.exitFullscreen()
        .then(openPopup)
        .catch(error => {
          console.error(
            'Unable to exit fullscreen before opening Live Map from Mobile Mode:',
            error
          );
          openPopup();
        });
      return;
    }

    openPopup();
  };

  const closeGpsPopup = () => {
    setIsGpsPopupOpen(false);
    setSelectedGpsTruckId(null);
    setIsGpsPopupFromMobile(false);
  };

  const toggleDashboardFullscreen = async () => {
    const element = dashboardFullscreenRef.current;
    if (!element) return;

    try {
      if (document.fullscreenElement === element) {
        await document.exitFullscreen();
        return;
      }
      if (document.fullscreenElement) await document.exitFullscreen();
      await element.requestFullscreen();
    } catch (error) {
      console.error('Unable to change dashboard fullscreen mode:', error);
      setSheetError('อุปกรณ์หรือเบราว์เซอร์ไม่รองรับ Full Screen');
    }
  };

  const handleOpenMapMenu = () => {
    setSelectedGpsTruckId(null);
    changeView('map');
  };
  const allDockFiltersSelected = DOCK_FILTERS
    .filter((filter): filter is Exclude<DockFilter, 'ALL'> => filter !== 'ALL')
    .every(filter => selectedDockFilters.includes(filter));

  const toggleDockFilter = (filter: DockFilter) => {
    if (filter === 'ALL') {
      setSelectedDockFilters(
        allDockFiltersSelected ? [] : ['M1', 'L1', 'L2', 'L3', 'R2', 'R1']
      );
      return;
    }

    setSelectedDockFilters(current =>
      current.includes(filter)
        ? current.filter(item => item !== filter)
        : [...current, filter]
    );
  };

  const getActionReasonOptions = (dropPoint?: string): string[] => {
    const dockGroup = getDockGroup(dropPoint);
    if (dockGroup === 'L1' || dockGroup === 'L2' || dockGroup === 'L3') {
      return ['LSP ไม่มีงานลง', 'GPS มีปัญหา', 'LSP งานไม่พร้อม', 'LSP ช่องลงงานไม่พร้อม', 'อื่น ๆ'];
    }
    if (dockGroup === 'R1' || dockGroup === 'R2') {
      return ['Free ไม่มีงานลง', 'GPS มีปัญหา', 'Free งานไม่พร้อม', 'Free ช่องลงงานไม่พร้อม', 'อื่น ๆ'];
    }
    return ['ไม่มีงานลง', 'GPS มีปัญหา', 'งานไม่พร้อม', 'ช่องลงงานไม่พร้อม', 'อื่น ๆ'];
  };

  const handleConfirmWorkDetail = async () => {
    const selectedTruck = workDetailTruck;
    if (!selectedTruck || isConfirmingWorkDetail) return;
    setIsConfirmingWorkDetail(true);
    try {
      await confirmWorkDetail(selectedTruck.id);
      trucksRef.current = trucksRef.current.map(truck =>
        truck.id === selectedTruck.id
          ? { ...truck, workDetailConfirmed: true }
          : truck
      );
      setTrucks(trucksRef.current);
      setWorkDetailTruck(null);
      setSheetError(null);
    } catch (error) {
      console.error('Failed to confirm Work Detail:', error);
      setSheetError(
        error instanceof Error
          ? error.message
          : 'ไม่สามารถยืนยันรายละเอียดงานได้'
      );
    } finally {
      setIsConfirmingWorkDetail(false);
    }
  };
  const formattedSelectedDate = useMemo(() => {
    return selectedDate ? selectedDate.trim().slice(0, 10) : '';
  }, [selectedDate]);

  const filteredTrucks = useMemo(() => {
    if (!formattedSelectedDate) return [];

    return trucks.filter((truck) =>
      String(truck.planDate || '').trim().slice(0, 10) === formattedSelectedDate
    );
  }, [trucks, formattedSelectedDate]);

  const inboundTrucks = useMemo(
    () => filteredTrucks.filter(isInboundProject),
    [filteredTrucks]
  );

  const activeWaitingGroupIds = useMemo(() => getActiveWaitingGroupIds(inboundTrucks), [inboundTrucks]);
  const actionCenterTrucks = useMemo(
    () => filteredTrucks.filter(shouldSendToActionCenter),
    [filteredTrucks]
  );

  const filteredGpsLocations = useMemo(() => {
    if (inboundTrucks.length === 0 || gpsLocations.length === 0) return [];

    const planLicensePlates = new Set<string>();
    for (const truck of inboundTrucks) {
      const normalizedPlate = normalizeLicensePlate(truck.licensePlate);
      if (normalizedPlate) planLicensePlates.add(normalizedPlate);
    }

    return gpsLocations.filter((location) => {
      const normalizedPlate = normalizeLicensePlate(location.licensePlate);
      return normalizedPlate !== '' && planLicensePlates.has(normalizedPlate);
    });
  }, [inboundTrucks, gpsLocations]);

  const dashboardGpsByPlate = useMemo(() => {
    const latest = new Map<string, GpsLocation>();
    for (const location of gpsLocations) {
      const plate = normalizeLicensePlate(location.licensePlate);
      if (!plate) continue;
      const old = latest.get(plate);
      const time = dashboardGpsTime(location);
      if (!old || (Number.isFinite(time) && (!Number.isFinite(dashboardGpsTime(old)) || time >= dashboardGpsTime(old)))) latest.set(plate, location);
    }
    return latest;
  }, [gpsLocations]);
  const latestGpsTimeByPlate = useMemo(() => {
    const latest = new Map<string, Date>();
    for (const location of gpsLocations) {
      const plate = normalizeLicensePlate(location.licensePlate);
      const eventTime = getGpsLocationEventTime(location);
      if (!plate || !eventTime) continue;
      const current = latest.get(plate);
      if (!current || eventTime.getTime() > current.getTime()) latest.set(plate, eventTime);
    }
    return latest;
  }, [gpsLocations]);

  const isFrontendGpsLost = useCallback((truck: Truck): boolean => {
    if (hasGpsLostAction(truck)) return true;
    if (hasNoWorkAction(truck)) return false;
    if (truck.status === 'COMPLETED' || truck.status === 'TRUCK_OUT') return false;
    if (truck.stampEta || truck.actualEta || truck.stampEtd) return false;
    const planDate = String(truck.planDate || '').trim().slice(0, 10);
    const planEta = String(truck.planEta || '').trim().slice(0, 5);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(planDate) || !/^\d{1,2}:\d{2}$/.test(planEta)) return false;
    const plannedEta = new Date(`${planDate}T${planEta}:00+07:00`);
    if (Number.isNaN(plannedEta.getTime())) return false;
    if (Date.now() < plannedEta.getTime()) return false;
    const plate = normalizeLicensePlate(truck.licensePlate);
    const latestGpsTime = plate ? latestGpsTimeByPlate.get(plate) : undefined;
    return !latestGpsTime || getBangkokDateFromDate(latestGpsTime) !== planDate;
  }, [latestGpsTimeByPlate]);

  // Keep manual ETA work available across menu changes in this signed-in browser session.
  const [manualStampTrips, setManualStampTrips] = useState<Set<string>>(() => new Set());
  const manualStampKey = (truck: Truck) => JSON.stringify([authenticatedUser?.username, truck.planDate, truck.id]);
  const isManualStampTrip = (truck: Truck) => manualStampTrips.has(manualStampKey(truck));
  const handleWarehouseStamp = async (id: string, updates: Partial<Truck>) => {
    const truck = trucksRef.current.find(item => item.id === id);
    if (!truck || !authenticatedUser) throw new Error('Truck or session unavailable');
    const key = manualStampKey(truck);
    const starting = updates.stampEta !== undefined;
    if (starting && !isFrontendGpsLost(truck)) throw new Error('GPS LOST required');
    if (!starting && !isFrontendGpsLost(truck) && !isManualStampTrip(truck)) throw new Error('Manual ETA required');
    if (starting) setManualStampTrips(previous => new Set(previous).add(key));
    try { await handleUpdateTruck(id, updates); }
    catch (error) {
      if (starting) setManualStampTrips(previous => { const next = new Set(previous); next.delete(key); return next; });
      throw error;
    }
  };

  const kpiTrucks = useMemo(
    () =>
      inboundTrucks.filter(truck =>
        selectedDockFilters.includes(getDockGroup(truck.dropPoint))
      ),
    [inboundTrucks, selectedDockFilters]
  );

  const stats = useMemo(() => ({
    total: kpiTrucks.length,
    unloading: kpiTrucks.filter((truck) =>
      truck.status === 'DOCK_IN' ||
      truck.status === 'UNLOADING' ||
      truck.status === 'UNLOADING_AT_TPCAP'
    ).length,
    complete: kpiTrucks.filter((truck) =>
      hasNoWorkAction(truck) ||
      truck.status === 'COMPLETED' ||
      truck.status === 'TRUCK_OUT'
    ).length,
    remain: kpiTrucks.filter((truck) =>
      !hasNoWorkAction(truck) &&
      truck.status !== 'COMPLETED' &&
      truck.status !== 'TRUCK_OUT'
    ).length,
  }), [kpiTrucks]);

  const isDelayedNoStamp = (truck: Truck): boolean => {
    if (truck.stampEta || truck.actualEta) return false;
    if (!truck.planDate || !truck.planEta || truck.planEta === '-') return false;

    const planDate = String(truck.planDate).trim().slice(0, 10);
    const planEta = String(truck.planEta).trim().slice(0, 5);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(planDate) || !/^\d{1,2}:\d{2}$/.test(planEta)) {
      return false;
    }

    const plannedEta = new Date(`${planDate}T${planEta}:00+07:00`);
    return !Number.isNaN(plannedEta.getTime()) && Date.now() >= plannedEta.getTime();
  };

  const getRowClass = (truck: Truck): string => {
    const isCompleted = Boolean(
      truck.status === 'COMPLETED' ||
        truck.status === 'TRUCK_OUT' ||
        truck.stampEtd
    );
    const isUnloading = Boolean(
      truck.status === 'DOCK_IN' ||
        truck.status === 'UNLOADING' ||
        truck.status === 'UNLOADING_AT_TPCAP'
    );
    // NO WORK is normalized to COMPLETED for KPI and visibility logic,
    // so it must be checked before the completed row color.
    if (hasNoWorkAction(truck)) {
      return 'bg-slate-200 hover:bg-slate-300 transition-colors';
    }
    if (isCompleted) {
      return 'bg-emerald-100 hover:bg-emerald-200 transition-colors';
    }
    if (isUnloading && truck.performanceStatus === 'DELAY') {
      return 'bg-orange-200 hover:bg-orange-300 transition-colors';
    }
    if (isUnloading) {
      return 'bg-yellow-100 hover:bg-yellow-200 transition-colors';
    }
    if (isFrontendGpsLost(truck)) {
      return 'bg-slate-200 hover:bg-slate-300 transition-colors';
    }
    if (isDelayedNoStamp(truck)) {
      return 'animate-pulse bg-red-200 hover:bg-red-300 transition-colors';
    }
    if (truck.performanceStatus === 'WARNING') {
      return 'bg-amber-100 hover:bg-amber-200 transition-colors';
    }
    return 'bg-white hover:bg-slate-50 transition-colors';
  };

  const getPerformanceBadge = (status: PerformanceStatus) => {
    const styles: Record<PerformanceStatus, string> = {
      EARLY: 'bg-blue-100 text-blue-700',
      ON_PLAN: 'bg-emerald-100 text-emerald-700',
      DELAY: 'animate-pulse bg-red-100 text-red-700',
      WARNING: 'bg-amber-100 text-amber-700',
      NO_DROP: 'bg-slate-700 text-white',
      GPS_LOST: 'border border-orange-300 bg-slate-700 text-orange-400',
    };

    const labels: Record<PerformanceStatus, string> = {
      EARLY: 'EARLY',
      ON_PLAN: 'ON PLAN',
      DELAY: 'DELAY',
      WARNING: 'WARNING',
      NO_DROP: 'NO DROP',
      GPS_LOST: 'GPS LOST',
    };

    return (
      <span className={`rounded px-2 py-0.5 text-[10px] font-bold ${styles[status]}`}>
        {labels[status]}
      </span>
    );
  };

  const shouldShowTruck = (truck: Truck): boolean => {
    if (showHiddenRows) return true;

    // NO DROP / NO WORK is treated as a completed operational outcome.
    if (hasNoWorkAction(truck)) return false;

    // GPS LOST remains visible because the issue still requires follow-up.
    if (isFrontendGpsLost(truck)) return true;

    if (truck.status !== 'COMPLETED' && truck.status !== 'TRUCK_OUT') return true;
    if (!truck.stampEtd) return true;

    const [hours, minutes] = truck.stampEtd.split(':').map(Number);
    if (Number.isNaN(hours) || Number.isNaN(minutes)) return true;

    const now = new Date();
    const etdDate = new Date(now);
    etdDate.setHours(hours, minutes, 0, 0);
    return now.getTime() - etdDate.getTime() <= 600000;
  };

  const visibleTrucks = useMemo(() => {
    const query = dashboardSearch.trim().toLowerCase();
    return inboundTrucks
      .filter(shouldShowTruck)
      .filter(truck => selectedDockFilters.includes(getDockGroup(truck.dropPoint)))
      .filter(truck => {
        if (!query) return true;
        return [
          truck.route,
          truck.licensePlate,
          truck.supplierName,
          truck.dropPoint,
          truck.workDetail,
          truck.status,
          truck.performanceStatus,
          truck.actionProblem,
        ]
          .join(' ')
          .toLowerCase()
          .includes(query);
      })
      .sort((first, second) => {
        const timeDifference =
          getPlanEtaSortValue(first.planEta) - getPlanEtaSortValue(second.planEta);
        if (timeDifference !== 0) return timeDifference;
        return String(first.route || '').localeCompare(String(second.route || ''), 'en');
      });
  }, [inboundTrucks, showHiddenRows, selectedDockFilters, dashboardSearch, isFrontendGpsLost]);

  const totalPages = Math.max(1, Math.ceil(visibleTrucks.length / ROWS_PER_PAGE));
  const pageStartIndex = (currentPage - 1) * ROWS_PER_PAGE;
  const pageEndIndex = currentPage * ROWS_PER_PAGE;
  const paginatedTrucks = visibleTrucks.slice(pageStartIndex, pageEndIndex);

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(1);
  }, [currentPage, totalPages]);

  const handleClearSelectedDateCache = async () => {
    if (!selectedDate || isClearingPlanCache || authenticatedUser?.role !== 'ADMIN') return;
    const accepted = window.confirm(
      `ยืนยันล้างแคชแผนวันที่ ${selectedDate}? ระบบจะล้างเฉพาะแคชแผนของวันที่เลือก แล้วโหลดข้อมูลสดจาก Google Sheets ใหม่ทันที`
    );
    if (!accepted) return;

    setIsClearingPlanCache(true);
    setSheetError(null);
    try {
      const response = await fetch(`${getAppsScriptUrl()}/api/cache/daily-plan/clear`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ date: selectedDate }),
      });
      const result = await response.json();
      if (!response.ok || result?.success !== true) {
        throw new Error(result?.error || 'ไม่สามารถล้างแคชแผนได้');
      }

      setTrucks([]);
      trucksRef.current = [];
      setGpsLocations([]);
      await loadData();
    } catch (error) {
      console.error('Unable to clear selected Daily Plan cache:', error);
      setSheetError(error instanceof Error ? error.message : 'ไม่สามารถล้างแคชแผนได้');
    } finally {
      setIsClearingPlanCache(false);
    }
  };

  const handleAppLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isSubmittingLogin) return;

    setIsSubmittingLogin(true);
    setLoginError('');
    try {
      const result = await loginElive(appLoginUser, appLoginPw);
      if (!result.success || !result.user) {
        throw new Error('ไม่สามารถเข้าสู่ระบบได้');
      }
      authenticationGenerationRef.current += 1;
      setSessionEndedMessage('');
      setAuthenticatedUser(result.user);
      setAppLoginPw('');
    } catch (error) {
      console.error('ELIVE login failed:', error);
      setAuthenticatedUser(null);
      setAppLoginPw('');
      setLoginError(
        error instanceof Error
          ? error.message
          : 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'
      );
    } finally {
      setIsSubmittingLogin(false);
    }
  };

  const handleAppLogout = async () => {
    try {
      await logoutElive();
    } catch (error) {
      console.error('ELIVE logout failed:', error);
    } finally {
      setAuthenticatedUser(null);
      setAppLoginUser('');
      setAppLoginPw('');
      setLoginError('');
      setCurrentView('dashboard');
      setShowSettings(false);
      setShowChangePassword(false);
      setActionDialog({ isOpen: false, truck: null });
      setWorkDetailTruck(null);
      closeGpsPopup();
    }
  };

  const openChangePassword = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    setChangePasswordError('');
    setChangePasswordSuccess('');
    setShowNewPassword(false);
    setShowConfirmNewPassword(false);
    setShowSettings(false);
    setShowChangePassword(true);
  };
  const closeChangePassword = () => {
    if (isChangingPassword) return;
    setShowChangePassword(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
    setChangePasswordError('');
    setChangePasswordSuccess('');
    setShowNewPassword(false);
    setShowConfirmNewPassword(false);
  };
  const handleChangePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isChangingPassword) return;
    setChangePasswordError('');
    setChangePasswordSuccess('');
    if (newPassword !== confirmNewPassword) {
      setChangePasswordError('รหัสผ่านใหม่และการยืนยันไม่ตรงกัน');
      return;
    }
    setIsChangingPassword(true);
    try {
      const result = await changeElivePassword({
        currentPassword,
        newPassword,
        confirmNewPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setChangePasswordSuccess(result.message || 'เปลี่ยนรหัสผ่านสำเร็จ');
    } catch (error) {
      console.error('Unable to change ELIVE password:', error);
      setChangePasswordError(
        error instanceof Error ? error.message : 'ไม่สามารถเปลี่ยนรหัสผ่านได้'
      );
    } finally {
      setIsChangingPassword(false);
    }
  };
  if (isCheckingSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 font-sans">
        <div className="flex flex-col items-center gap-4 rounded-2xl border border-slate-200 bg-white px-10 py-8 shadow-sm">
          <img src="/pwa-192x192.png" alt="ELIVE" className="h-16 w-16 rounded-full object-contain shadow-sm" />
          <RefreshCw className="h-6 w-6 animate-spin text-blue-600" />
          <div className="text-center">
            <h1 className="font-bold text-slate-800">ELIVE</h1>
            <p className="mt-1 text-sm text-slate-500">กำลังตรวจสอบ Session...</p>
          </div>
        </div>
      </div>
    );
  }

  if (!isAppLoggedIn) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 font-sans">
        <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
          <img src="/pwa-192x192.png" alt="ELIVE" className="mx-auto mb-6 h-20 w-20 rounded-full object-contain shadow-md" />
          <h1 className="mb-2 text-center text-2xl font-bold text-slate-800">ELIVE Login</h1>
          <p className="mb-6 text-center text-sm text-slate-500">เข้าสู่ระบบเพื่อใช้งาน ELIVE Dashboard</p>
          <form onSubmit={handleAppLogin} className="space-y-4">
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-slate-700">Username</span>
              <input
                type="text"
                value={appLoginUser}
                onChange={(event) => {
                  setAppLoginUser(event.target.value);
                  if (loginError) setLoginError('');
                }}
                disabled={isSubmittingLogin}
                autoComplete="username"
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100"
                placeholder="กรอก Username"
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm font-medium text-slate-700">Password</span>
              <input
                type="password"
                value={appLoginPw}
                onChange={(event) => {
                  setAppLoginPw(event.target.value);
                  if (loginError) setLoginError('');
                }}
                disabled={isSubmittingLogin}
                autoComplete="current-password"
                required
                className="w-full rounded-lg border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100"
                placeholder="กรอก Password"
              />
            </label>
            {loginError && (
              <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{loginError}</span>
              </div>
            )}
            <button
              type="submit"
              disabled={isSubmittingLogin}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmittingLogin && <RefreshCw className="h-4 w-4 animate-spin" />}
              {isSubmittingLogin ? 'กำลังเข้าสู่ระบบ...' : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const currentUserRole = authenticatedUser.role;
  const canSubmitAction = hasPermission(currentUserRole, 'SUBMIT_ACTION');
  const canStamp = hasPermission(currentUserRole, 'STAMP_TRUCK');
  const canUseMobileMode = hasPermission(currentUserRole, 'USE_MOBILE_MODE');
  const canPlan = hasPermission(currentUserRole, 'MANAGE_PLAN');
  const canViewActionCenter = hasPermission(currentUserRole, 'VIEW_ACTION_CENTER');
  const canViewPlatform = hasPermission(currentUserRole, 'VIEW_PLATFORM');
  const canViewReport = hasPermission(currentUserRole, 'VIEW_REPORT');
  const canViewSupplier = hasPermission(currentUserRole, 'VIEW_SUPPLIER');
  const navItems: Array<{
    view: CurrentView;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    permission: AppPermission;
    activeClass?: string;
  }> = [
    { view: 'dashboard', label: 'Live Dashboard', icon: LayoutDashboard, permission: 'VIEW_DASHBOARD' },
    { view: 'blank-diagram', label: 'Blank Diagram', icon: Network, permission: 'VIEW_BLANK_DIAGRAM' },
    { view: 'diagram', label: 'Platform Dashboard', icon: Network, permission: 'VIEW_PLATFORM' },
    { view: 'warehouse', label: 'Stamp ETA/ETD', icon: TabletSmartphone, permission: 'STAMP_TRUCK' },
    { view: 'plan-management', label: 'Plan Management', icon: ClipboardList, permission: 'MANAGE_PLAN', activeClass: 'bg-blue-50 font-semibold text-blue-700' },
    { view: 'incident', label: 'Action Center', icon: ShieldAlert, permission: 'VIEW_ACTION_CENTER', activeClass: 'bg-red-50 font-semibold text-red-600' },
    { view: 'supplier', label: 'Supplier Locations', icon: MapPin, permission: 'VIEW_SUPPLIER' },
    { view: 'report', label: 'Report', icon: FileText, permission: 'VIEW_REPORT' },
  ].filter(item => hasPermission(currentUserRole, item.permission));
  return (
    <div className="flex min-h-screen flex-col bg-slate-50 font-sans md:flex-row">
      {currentView !== 'mobile' && (
        <div className="sticky top-0 z-20 flex items-center justify-between border-b border-slate-200 bg-white p-4 md:hidden">
        <div className="flex items-center gap-2">
          <img src="/pwa-192x192.png" alt="ELIVE" className="h-9 w-9 rounded-full object-contain shadow-sm" />
          <div><span className="block text-xl font-bold text-slate-800">ELIVE</span><span className="block text-[10px] text-slate-400">Logistics Platform</span></div>
        </div>
        <button type="button" onClick={() => setIsSidebarOpen(!isSidebarOpen)} className="rounded-lg p-2 text-slate-600 hover:bg-slate-100">
          <Menu className="h-5 w-5" />
        </button>
        </div>
      )}

      <AnimatePresence>
        {currentView !== 'mobile' && isSidebarOpen && (
          <motion.aside
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 256, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            className="fixed left-0 top-0 z-30 flex h-screen shrink-0 flex-col overflow-hidden border-r border-slate-200 bg-white md:sticky"
          >
            <div className="flex w-64 items-center justify-between border-b border-slate-200 p-5">
              <div className="flex items-center gap-3">
                <img src="/pwa-192x192.png" alt="ELIVE" className="h-9 w-9 rounded-full object-contain shadow-sm" />
                <div><span className="block text-xl font-bold text-slate-800">ELIVE</span><span className="block text-[10px] text-slate-400">Logistics Platform</span></div>
              </div>
              <button type="button" onClick={() => setIsSidebarOpen(false)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 md:hidden">
                <X className="h-5 w-5" />
              </button>
            </div>

            <nav className="w-64 flex-1 space-y-1 px-4 py-6">
              {navItems.map(({ view, label, icon: Icon, activeClass }) => (
                <button
                  key={view}
                  type="button"
                  onClick={() => changeView(view)}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors ${
                    currentView === view
                      ? activeClass || 'bg-blue-50 font-semibold text-blue-600'
                      : 'text-slate-500 hover:bg-slate-50 hover:text-slate-700'
                  }`}
                >
                  <Icon className="h-5 w-5" />
                  {label}
                </button>
              ))}
            </nav>

            <div className="w-64 border-t border-slate-100 p-4">
              {canUseMobileMode && (
                <button
                  type="button"
                  onClick={enterMobileMode}
                  className="mb-1 flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-blue-600 hover:bg-blue-50 hover:text-blue-700"
                >
                  <TabletSmartphone className="h-5 w-5" /> Mobile Mode
                </button>
              )}
              <button type="button" onClick={() => setShowSettings(true)} className="mb-1 flex w-full items-center gap-3 px-3 py-2 text-sm text-slate-500 hover:text-slate-700">
                <Settings className="h-5 w-5" /> Settings
              </button>
              <button
                type="button"
                onClick={() => void handleAppLogout()}
                className="flex w-full items-center gap-3 px-3 py-2 text-sm text-red-500 hover:text-red-700"
              >
                <X className="h-5 w-5" /> Sign Out
              </button>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      {currentView !== 'mobile' && isSidebarOpen && (
        <div className="fixed inset-0 z-20 bg-slate-900/50 backdrop-blur-sm md:hidden" onClick={() => setIsSidebarOpen(false)} />
      )}

      <div className={`flex min-w-0 flex-1 flex-col overflow-hidden ${currentView === 'mobile' ? 'h-[100dvh]' : 'h-screen'}`}> 
        {currentView !== 'mobile' && (
          <header className="sticky top-0 z-10 flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 py-4 md:px-6">
          <div className="flex flex-1 items-center gap-4">
            <button type="button" onClick={() => setIsSidebarOpen(!isSidebarOpen)} className="hidden rounded-lg p-2 text-slate-600 hover:bg-slate-100 md:flex">
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="hidden text-xl font-bold text-slate-800 md:block">
              {currentView === 'blank-diagram' ? 'Blank Diagram' : currentView === 'plan-management' ? 'Plan Management' : currentView === 'supplier' ? 'Supplier Locations' : 'Real-Time Truck Status Monitoring'}
            </h1>
          </div>

          <div className="flex items-center gap-3">
            {currentView !== 'plan-management' && currentView !== 'supplier' && (
              <input
                type="date"
                value={selectedDate}
                onChange={(event) => setSelectedDate(event.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
              />
            )}
            <div className="flex items-center gap-3 border-l border-slate-200 pl-3">
              <div className="hidden text-right sm:block">
                <p className="text-xs text-slate-400">Last Update</p>
                <p className="font-mono text-sm text-slate-600">{lastUpdate}</p>
              </div>
              <button type="button" onClick={() => void loadData()} disabled={isRefreshing || isClearingPlanCache} className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-100 px-3 text-xs font-bold text-slate-600 hover:bg-slate-200 disabled:cursor-not-allowed disabled:opacity-50" title="โหลดข้อมูลใหม่">
                <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
                {isRefreshing ? 'กำลังโหลด...' : 'Refresh'}
              </button>
              {authenticatedUser.role === 'ADMIN' && currentView !== 'plan-management' && (
                <button
                  type="button"
                  onClick={() => void handleClearSelectedDateCache()}
                  disabled={!selectedDate || isRefreshing || isClearingPlanCache}
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 text-xs font-bold text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                  title={`ล้างเฉพาะแคชแผนวันที่ ${selectedDate || '-'}`}
                >
                  <RefreshCw className={`h-4 w-4 ${isClearingPlanCache ? 'animate-spin' : ''}`} />
                  {isClearingPlanCache ? 'กำลังล้าง...' : 'ล้างแคชแผน'}
                </button>
              )}
              <button type="button" className="relative flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 bg-slate-100 text-slate-600">
                <Bell className="h-5 w-5" />
                <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-red-500 ring-2 ring-white" />
              </button>
              <div
                className="flex h-10 min-w-10 items-center justify-center rounded-full border border-slate-300 bg-slate-200 px-2 text-xs font-bold text-slate-600"
                title={`${authenticatedUser.username} · ${authenticatedUser.role}`}
              >
                {authenticatedUser.role === 'ADMIN' ? 'AD' : authenticatedUser.role.slice(0, 2)}
              </div>
            </div>
          </div>
          </header>
        )}

        {sheetError && currentView !== 'dashboard' && currentView !== 'diagram' && currentView !== 'mobile' && (
          <div className="z-10 flex items-center gap-3 border-b border-amber-200 bg-amber-50 px-6 py-3 text-sm text-amber-800">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <div>
              <span className="font-bold">การอัปเดตล่าสุดไม่สำเร็จ:</span>{' '}
              {sheetError}
              {hasLoadedSuccessfully && <span className="ml-2">กำลังแสดงข้อมูลรอบล่าสุดที่โหลดสำเร็จ</span>}
            </div>
          </div>
        )}

        {currentView === 'blank-diagram' && canAccessView(currentUserRole, 'blank-diagram') ? (
          <main className="min-h-0 min-w-0 flex-1 overflow-auto"><BlankDiagram /></main>
        ) : currentView === 'mobile' ? (
          <MobileOperation
            trucks={inboundTrucks}
            gpsLocations={filteredGpsLocations}
            selectedDate={selectedDate}
            onDateChange={setSelectedDate}
            lastUpdate={lastUpdate}
            isRefreshing={isRefreshing}
            canOperate={canUseMobileMode && canStamp && canSubmitAction}
            onRefresh={loadData}
            onExitMobileMode={exitMobileMode}
              showDesktopButton={authenticatedUser.role !== 'OPERATOR'}
            onLogout={handleAppLogout}
            onOpenGps={handleOpenGps}
            onOpenAction={truck => setActionDialog({ isOpen: true, truck })}
            onOpenWorkDetail={truck => setWorkDetailTruck(truck)}
            onStampTruck={handleMobileStamp}
          />
        ) : canPlan && currentView === 'plan-management' ? (
          <main className="min-h-0 min-w-0 flex-1 overflow-auto">
            <PlanManagement
              onPlanCreated={async () => {
                await loadData();
                setSheetError(null);
              }}
            />
          </main>
        ) : !selectedDate ? (
          <main className="flex flex-1 items-center justify-center overflow-auto p-6">
            <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-blue-50 text-blue-500">
                <Search className="h-8 w-8" />
              </div>
              <h2 className="mb-2 text-xl font-bold text-slate-800">Select a Date</h2>
              <p className="text-sm text-slate-500">Please select a date from the top right corner to view tracking data.</p>
            </div>
          </main>
        ) : (
          <>
            {currentView === 'dashboard' && (
              <main
                ref={dashboardFullscreenRef}
                className={`flex flex-1 flex-col overflow-auto bg-slate-50 p-2 md:p-3 ${
                  isDashboardFullscreen ? 'h-screen w-screen' : 'min-h-0 min-w-0 w-full'
                }`}
              >
                <div className="mb-2 shrink-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
                  <div className="flex min-w-0 flex-nowrap items-center gap-2 overflow-x-auto">
                    <div className="mr-2 min-w-[210px] shrink-0">
                      <h2 className="text-lg font-bold leading-tight tracking-tight text-slate-800">Live Dashboard</h2>
                      <p className="text-xs text-slate-500">Real-Time Truck Status Monitoring</p>
                    </div>
                    <span className="shrink-0 text-[9px] font-bold uppercase text-slate-500">Show Dock:</span>
                    {DOCK_FILTERS.map(option => (
                      <button key={option} type="button" onClick={() => toggleDockFilter(option)} className={`shrink-0 rounded-md border px-3 py-1.5 text-[10px] font-bold transition-colors ${
                        option === 'ALL' ? allDockFiltersSelected : selectedDockFilters.includes(option)
                          ? option === 'ALL' ? 'border-slate-800 bg-slate-800 text-white' : 'border-blue-700 bg-blue-600 text-white shadow-sm'
                          : 'border-slate-300 bg-white text-slate-500 hover:bg-slate-100'
                      }`}>{option}</button>
                    ))}
                    <div className="relative min-w-[240px] flex-1">
                      <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input type="search" value={dashboardSearch} onChange={event => setDashboardSearch(event.target.value)} placeholder="ค้นหา Route, ทะเบียนรถ..." className="w-full rounded-md border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-[11px] text-slate-700 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500" />
                    </div>
                    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[10px] text-slate-600">
                      <input type="checkbox" checked={showHiddenRows} onChange={event => setShowHiddenRows(event.target.checked)} className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600" />
                      Show completed/out trucks
                    </label>
                    <span className="shrink-0 text-[9px] text-slate-500">แสดง {visibleTrucks.length} รายการ</span>
                    <button type="button" onClick={() => void toggleDashboardFullscreen()} title={isDashboardFullscreen ? 'Exit Full Screen' : 'Full Screen'} aria-label={isDashboardFullscreen ? 'Exit Full Screen' : 'Full Screen'} className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 shadow-sm hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700">
                      {isDashboardFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
                <div className="mb-2 flex w-full flex-nowrap items-stretch gap-2 overflow-x-auto">
                  {[
                    ['Total Truck', stats.total, TruckIcon, 'text-blue-500'],
                    ['Unloading', stats.unloading, Package, 'text-purple-500'],
                    ['Complete', stats.complete, CheckCircle2, 'text-emerald-500'],
                    ['Remain', stats.remain, Clock, 'text-amber-500'],
                  ].map(([label, value, Icon, color]) => {
                    const CardIcon = Icon as React.ComponentType<{ className?: string }>;
                    return (
                      <div key={String(label)} className="flex h-12 w-[118px] min-w-[118px] flex-col justify-center rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 shadow-sm">
                        <p className="flex items-center gap-1 whitespace-nowrap text-[9px] font-bold uppercase tracking-wider text-slate-500">
                          <CardIcon className={`h-3.5 w-3.5 shrink-0 ${color}`} /> {String(label)}
                        </p>
                        <h3 className="mt-0.5 text-lg font-bold leading-none text-slate-800">{String(value)}</h3>
                      </div>
                    );
                  })}
                  <div className="flex h-12 min-w-[650px] flex-1 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 shadow-sm">
                    <span className="shrink-0 border-r border-slate-200 pr-2 text-[9px] font-black uppercase tracking-wide text-slate-500">Row Status</span>
                    <div className="flex min-w-0 flex-1 flex-nowrap items-center justify-between gap-2 text-[9px] font-bold text-slate-700">
                      <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-3.5 shrink-0 rounded-sm border border-slate-300 bg-white" />Normal / On Plan</span>
                      <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-3.5 shrink-0 rounded-sm border border-emerald-300 bg-emerald-100" />Complete</span>
                      <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-3.5 shrink-0 rounded-sm border border-red-300 bg-red-200" />Delay</span>
                      <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-3.5 shrink-0 rounded-sm border border-yellow-300 bg-yellow-100" />Unloading</span>
                      <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-3.5 shrink-0 rounded-sm border border-orange-300 bg-orange-200" />Unloading + Delay</span>
                      <span className="inline-flex items-center gap-1.5"><span className="h-3.5 w-3.5 shrink-0 rounded-sm border border-slate-400 bg-slate-200" />No Work / GPS Lost</span>
                    </div>
                  </div>
                </div>
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
                  <div className="flex-1 overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <tr>
                          {['Route', 'สังกัด', 'ทะเบียนรถ', 'จุดลงงาน', 'Plan ETA', 'Actual ETA', 'Actual ETD', 'PERFORMANCE', 'TRUCK STATUS', 'สถานี', 'พิกัด GPS', 'Action'].map((heading) => (
                            <th key={heading} className="whitespace-nowrap px-3 py-2">{heading}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {paginatedTrucks.length === 0 ? (
                          <tr><td colSpan={12} className="px-6 py-8 text-center text-slate-500">No trucks found matching your criteria.</td></tr>
                        ) : paginatedTrucks.map((truck) => (
                          <tr key={truck.id} className={`${getRowClass(truck)} border-b border-slate-300`}>
                            <td className="whitespace-nowrap px-3 py-1.5 font-mono font-bold text-slate-800">{truck.route}</td>
                            <td className="whitespace-nowrap px-3 py-1.5 font-medium text-slate-700">{truck.supplierName || '-'}</td>
                            <td className="whitespace-nowrap px-3 py-1.5 font-bold text-slate-800">{truck.licensePlate}</td>
                            <td className="whitespace-nowrap px-3 py-1.5 font-medium text-slate-700">{truck.dropPoint}</td>

                            <td className="whitespace-nowrap px-3 py-1.5 font-mono text-slate-600">{truck.planEta || '-'}</td>
                            <td className="whitespace-nowrap px-3 py-1.5 font-mono">
                              <span className={truck.performanceStatus === 'DELAY' ? 'font-bold text-red-600' : 'text-slate-800'}>
                                {truck.stampEta || truck.actualEta || '-'}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-3 py-1.5 font-mono text-slate-600">{truck.stampEtd || '-'}</td>
                            <td className="whitespace-nowrap px-3 py-1.5">
                              {/^(?:bg-white|animate-pulse bg-red-200)(?: |$)/.test(getRowClass(truck)) ? (
                                <span className="text-slate-300">-</span>
                              ) : (
                                getPerformanceBadge(
                                  isFrontendGpsLost(truck) ? 'GPS_LOST' : hasNoWorkAction(truck) ? 'NO_DROP' : truck.performanceStatus
                                )
                              )}
                            </td>
                            <td className="whitespace-nowrap px-3 py-1.5">
                              {isFrontendGpsLost(truck) ? (
                                <span
                                  className="inline-flex rounded-md border border-orange-300 bg-slate-700 px-2 py-1 text-[10px] font-black text-orange-400"
                                  title={truck.actionProblem || 'ไม่พบ GPS ของวันที่วิ่ง หลัง Plan ETA 30 นาที'}
                                >
                                  GPS LOST
                                </span>
                              ) : hasNoWorkAction(truck) ? (
                                <span
                                  className="inline-flex rounded-md border border-slate-800 bg-slate-700 px-2 py-1 text-[10px] font-black text-white"
                                  title={truck.actionProblem || 'ไม่มีงานลง'}
                                >
                                  {getTruckStatusLabel(truck)}
                                </span>
                              ) : (
                                activeWaitingGroupIds.has(truck.id) && isWaitingToUnload(truck, dashboardGpsByPlate.get(normalizeLicensePlate(truck.licensePlate))) ? (
                                  <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-amber-300 bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-800"><Clock className="h-3.5 w-3.5" />Waiting to Unload</span>
                                ) : <StatusBadge status={truck.status} />
                              )}
                            </td>
                            <td className="max-w-[220px] px-3 py-1.5 text-xs text-slate-700"><span className="block truncate" title={dashboardGpsByPlate.get(normalizeLicensePlate(truck.licensePlate))?.locationName || '-'}>{dashboardGpsByPlate.get(normalizeLicensePlate(truck.licensePlate))?.locationName || '-'}</span></td>
                            <td className="px-3 py-1.5 text-center">
                              <button type="button" onClick={() => handleOpenGps(truck.id)} className="inline-flex h-9 w-9 items-center justify-center rounded-lg border-2 border-red-800 bg-red-700 text-white shadow-sm transition hover:bg-red-800 active:scale-95">
                                <MapPin className="h-5 w-5" />
                              </button>
                            </td>
                            <td className="px-3 py-1.5 text-center">
                              {canSubmitAction ? (
                                <button
                                  type="button"
                                  onClick={() => setActionDialog({ isOpen: true, truck })}
                                  title={truck.actionProblem || 'เพิ่ม Action / Problem'}
                                  className={`inline-flex h-9 w-9 items-center justify-center rounded-lg border-2 text-white shadow-sm transition active:scale-95 ${truck.actionProblem ? 'border-red-900 bg-red-700 hover:bg-red-800' : 'border-amber-700 bg-amber-500 hover:bg-amber-600'}`}
                                >
                                  <MessageSquare className="h-5 w-5" />
                                </button>
                              ) : (
                                <span className="text-slate-300">-</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {totalPages > 1 && (
                    <div className="flex items-center justify-between border-t border-slate-200 p-3 text-sm">
                      <span className="text-slate-500">Showing {pageStartIndex + 1} to {Math.min(pageEndIndex, visibleTrucks.length)} of {visibleTrucks.length}</span>
                      <div className="flex gap-1">
                        <button type="button" onClick={() => setCurrentPage((page) => Math.max(1, page - 1))} disabled={currentPage === 1} className="rounded border px-3 py-1 disabled:opacity-50">Prev</button>
                        <span className="rounded border border-blue-200 bg-blue-50 px-3 py-1 font-bold text-blue-600">{currentPage} / {totalPages}</span>
                        <button type="button" onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))} disabled={currentPage === totalPages} className="rounded border px-3 py-1 disabled:opacity-50">Next</button>
                      </div>
                    </div>
                  )}
                </div>
              </main>
            )}

            {currentView === 'map' && (
              <main className="flex-1 overflow-hidden bg-slate-50">
                <LiveMap trucks={inboundTrucks} gpsLocations={filteredGpsLocations} initialTruckId={selectedGpsTruckId} onRefresh={loadData} isRefreshing={isRefreshing} />
              </main>
            )}
            {canViewPlatform && currentView === 'diagram' && (
              <main className="min-w-0 flex-1 overflow-hidden bg-white"><PlatformDiagram
                trucks={filteredTrucks}
                onOpenMap={(truckId) => {
                  handleOpenGps(truckId);
                }}
              /></main>
            )}
            {canViewSupplier && currentView === 'supplier' && (
              <main className="min-h-0 min-w-0 flex-1 overflow-auto bg-slate-50">
                <SupplierManagement
                  role={currentUserRole}
                  rows={supplierLocations}
                  loading={isLoadingSuppliers}
                  onRefresh={loadSupplierLocations}
                  onCreate={async row => { await createSupplierLocation({ ...row, updatedBy: authenticatedUser.username }); await loadSupplierLocations(); }}
                  onUpdate={async (originalSupplierCode, originalSiteId, row) => { await updateSupplierLocation(originalSupplierCode, originalSiteId, { ...row, updatedBy: authenticatedUser.username }); await loadSupplierLocations(); }}
                  onDelete={async row => { await deleteSupplierLocation(row.supplierCode, row.siteId, authenticatedUser.username); await loadSupplierLocations(); }}
                  onImport={async (rows, mode) => { await importSupplierLocations(rows.map(row => ({ ...row, updatedBy: authenticatedUser.username })), mode); await loadSupplierLocations(); }}
                  onViewMap={() => changeView('map')}
                />
              </main>
            )}
            {canViewReport && currentView === 'report' && (
              <main className="min-h-0 min-w-0 flex-1 overflow-hidden bg-slate-50">
                <Report trucks={filteredTrucks} selectedDate={selectedDate} />
              </main>
            )}
            {canViewActionCenter && currentView === 'incident' && (
              <main className="flex-1 overflow-hidden"><IncidentCenter trucks={actionCenterTrucks} onUpdateTruck={handleUpdateTruck} /></main>
            )}
            {canStamp && currentView === 'warehouse' && (
              <main className="flex-1 overflow-hidden"><WarehouseStamp trucks={inboundTrucks} isGpsLost={isFrontendGpsLost} isManualStampTrip={isManualStampTrip} onUpdateTruck={handleWarehouseStamp} /></main>
            )}
          </>
        )}
      </div>

      {isGpsPopupOpen &&
        selectedGpsTruckId &&
        createPortal(
          <div
            className="fixed inset-0 z-[1200] flex items-center justify-center bg-slate-950/70 p-2 sm:p-4"
            onMouseDown={event => {
              if (event.target === event.currentTarget) closeGpsPopup();
            }}
          >
            <div className="flex h-[94vh] w-full max-w-[1500px] flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
              <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 py-2.5">
                <div>
                  <h2 className="font-bold text-slate-800">Live Map</h2>
                </div>
                <button
                  type="button"
                  onClick={closeGpsPopup}
                  className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
                  title="ปิด Live Map"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-hidden">
                <LiveMap
                  trucks={inboundTrucks}
                  gpsLocations={filteredGpsLocations}
                  initialTruckId={selectedGpsTruckId}
                  onRefresh={loadData}
                  isRefreshing={isRefreshing}
                  showRouteSummary={isGpsPopupFromMobile}
                />
              </div>
            </div>
          </div>,
          document.fullscreenElement instanceof HTMLElement
            ? document.fullscreenElement
            : document.body
        )}

      {workDetailTruck &&
        createPortal(
          <div
            className="fixed inset-0 z-[1450] flex items-center justify-center bg-slate-950/70 p-4"
            onMouseDown={event => {
              if (event.target === event.currentTarget && !isConfirmingWorkDetail) {
                setWorkDetailTruck(null);
              }
            }}
          >
            <div className="w-full max-w-xl overflow-hidden rounded-2xl bg-white shadow-2xl">
              <div className="flex items-start justify-between gap-3 border-b border-amber-200 bg-yellow-50 px-5 py-4">
                <div className="flex items-start gap-3">
                  <div className="rounded-xl border border-amber-400 bg-yellow-300 p-2.5 text-amber-950">
                    <AlertTriangle className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-lg font-bold text-slate-900">ยืนยันรายละเอียดงาน</h3>
                    <p className="mt-0.5 text-sm text-slate-600">
                      {workDetailTruck.route} · {workDetailTruck.licensePlate} · {workDetailTruck.dropPoint}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isConfirmingWorkDetail}
                  onClick={() => setWorkDetailTruck(null)}
                  aria-label="ปิดรายละเอียดงาน"
                    title="ปิด"
                    className="rounded-lg p-2 text-slate-500 hover:bg-amber-100 disabled:opacity-50"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <div className="p-5">
                <div className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-base leading-7 text-slate-800">
                  {workDetailTruck.workDetail}
                </div>
                <button
                    type="button"
                    disabled={isConfirmingWorkDetail}
                    onClick={() => void handleConfirmWorkDetail()}
                    className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-3 font-bold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isConfirmingWorkDetail ? (
                      <RefreshCw className="h-5 w-5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-5 w-5" />
                    )}
                    {isConfirmingWorkDetail ? 'กำลังยืนยัน...' : 'ดำเนินการแล้ว'}
                  </button>
              </div>
            </div>
          </div>,
          isDashboardFullscreen && dashboardFullscreenRef.current
            ? dashboardFullscreenRef.current
            : document.body
        )}
      {actionDialog.isOpen &&
        actionDialog.truck &&
        createPortal(
          <div
            className="fixed inset-0 z-[1400] flex items-center justify-center bg-slate-950/70 p-3 sm:p-6"
            onMouseDown={event => {
              if (event.target === event.currentTarget) {
                setActionDialog({ isOpen: false, truck: null });
              }
            }}
          >
            <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
              <div className="flex items-start justify-between gap-4 border-b border-slate-200 bg-slate-50 px-6 py-5">
                <div>
                  <h3 className="flex items-center gap-2 text-xl font-bold text-slate-800">
                    <MessageSquare className="h-6 w-6 text-amber-600" />
                    Update Problem
                  </h3>
                  <p className="mt-1 text-sm text-slate-500">
                    {actionDialog.truck.route} · {actionDialog.truck.licensePlate} · {actionDialog.truck.dropPoint}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActionDialog({ isOpen: false, truck: null })}
                  className="rounded-lg p-2 text-slate-500 hover:bg-slate-200"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
              <form
                className="overflow-y-auto p-6"
                onSubmit={async event => {
                  event.preventDefault();
                  if (isSavingAction) return;
                  const formData = new FormData(event.currentTarget);
                  const reason = String(formData.get('reason') || '').trim();
                  const detail = String(formData.get('detail') || '').trim();
                  const problem = [reason, detail].filter(Boolean).join(' : ');
                  const selectedTruck = actionDialog.truck;
                  if (selectedTruck && problem) {
                    setIsSavingAction(true);
                    const savePromise = handleUpdateTruck(selectedTruck.id, {
                      actionProblem: problem,
                      actionStatus: 'OPEN',
                    });
                    setActionDialog({ isOpen: false, truck: null });
                    setIsSavingAction(false);
                    void savePromise.catch(error => {
                      console.error('Unable to save Action / Problem:', error);
                    });
                  }
                }}
              >
                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-bold uppercase text-slate-400">Route</p>
                    <p className="mt-1 font-bold text-slate-800">{actionDialog.truck.route}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-bold uppercase text-slate-400">ทะเบียนรถ</p>
                    <p className="mt-1 font-bold text-slate-800">{actionDialog.truck.licensePlate}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-bold uppercase text-slate-400">จุดลงงาน</p>
                    <p className="mt-1 font-bold text-slate-800">{actionDialog.truck.dropPoint || '-'}</p>
                  </div>
                </div>
                <label className="mt-5 block text-sm font-bold text-slate-700">
                  เหตุผล
                  <select
                    name="reason"
                    required
                    defaultValue=""
                    className="mt-2 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-base outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20"
                  >
                    <option value="" disabled>เลือกเหตุผล</option>
                    {getActionReasonOptions(actionDialog.truck.dropPoint).map(reason => (
                      <option key={reason} value={reason}>{reason}</option>
                    ))}
                  </select>
                </label>
                <label className="mt-5 block text-sm font-bold text-slate-700">
                  รายละเอียดเพิ่มเติม
                  <textarea
                    name="detail"
                    defaultValue={actionDialog.truck.actionProblem || ''}
                    className="mt-2 w-full resize-y rounded-xl border border-slate-300 px-4 py-3 text-base outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20"
                    rows={7}
                    placeholder="ระบุรายละเอียดเพิ่มเติม..."
                  />
                </label>
                <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                  <button
                    type="button"
                    onClick={() => setActionDialog({ isOpen: false, truck: null })}
                    disabled={isSavingAction}
                    className="rounded-xl bg-slate-100 px-6 py-3 font-bold text-slate-700 hover:bg-slate-200"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingAction}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-600 px-6 py-3 font-bold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isSavingAction && <RefreshCw className="h-4 w-4 animate-spin" />}
                    {isSavingAction ? 'กำลังบันทึก Action...' : 'Save Problem'}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          isDashboardFullscreen && dashboardFullscreenRef.current
            ? dashboardFullscreenRef.current
            : document.body
        )}
      <AnimatePresence>
        {showChangePassword && (
          <div className="fixed inset-0 z-[1600] flex items-center justify-center bg-slate-950/70 p-4">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-slate-200 px-6 py-5">
                <div>
                  <h3 className="flex items-center gap-2 text-lg font-bold text-slate-800">
                    <KeyRound className="h-5 w-5 text-blue-600" /> เปลี่ยนรหัสผ่าน
                  </h3>
                </div>
                <button type="button" onClick={closeChangePassword} disabled={isChangingPassword} className="rounded-full p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-50">
                  <X className="h-5 w-5" />
                </button>
              </div>
              <form onSubmit={handleChangePassword} className="space-y-4 p-6">
                <label className="block">
                  <span className="mb-1 block text-sm font-medium text-slate-700">รหัสผ่านปัจจุบัน</span>
                  <input type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} autoComplete="current-password" required disabled={isChangingPassword} className="w-full rounded-lg border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100" />
                </label>
                <label className="block">
                  <span className="mb-1 block text-sm font-medium text-slate-700">รหัสผ่านใหม่</span>
                  <div className="relative">
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={event => setNewPassword(event.target.value)}
                      autoComplete="new-password"
                      minLength={6}
                      maxLength={128}
                      required
                      disabled={isChangingPassword}
                      className="w-full rounded-lg border border-slate-300 py-2 pl-3 pr-11 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword(current => !current)}
                      disabled={isChangingPassword}
                      aria-label={showNewPassword ? 'ซ่อนรหัสผ่านใหม่' : 'แสดงรหัสผ่านใหม่'}
                      title={showNewPassword ? 'ซ่อนรหัสผ่านใหม่' : 'แสดงรหัสผ่านใหม่'}
                      className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-slate-500 hover:text-blue-600 disabled:opacity-50"
                    >
                      {showNewPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                    </button>
                  </div>
                  <span className="mt-1 block text-xs text-slate-500">ความยาว 6-128 ตัวอักษร</span>
                </label>
                <label className="block">
                  <span className="mb-1 block text-sm font-medium text-slate-700">ยืนยันรหัสผ่านใหม่</span>
                  <div className="relative">
                    <input
                      type={showConfirmNewPassword ? 'text' : 'password'}
                      value={confirmNewPassword}
                      onChange={event => setConfirmNewPassword(event.target.value)}
                      autoComplete="new-password"
                      minLength={6}
                      maxLength={128}
                      required
                      disabled={isChangingPassword}
                      className="w-full rounded-lg border border-slate-300 py-2 pl-3 pr-11 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmNewPassword(current => !current)}
                      disabled={isChangingPassword}
                      aria-label={showConfirmNewPassword ? 'ซ่อนการยืนยันรหัสผ่านใหม่' : 'แสดงการยืนยันรหัสผ่านใหม่'}
                      title={showConfirmNewPassword ? 'ซ่อนการยืนยันรหัสผ่านใหม่' : 'แสดงการยืนยันรหัสผ่านใหม่'}
                      className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-slate-500 hover:text-blue-600 disabled:opacity-50"
                    >
                      {showConfirmNewPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
                    </button>
                  </div>
                </label>
                {changePasswordError && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{changePasswordError}</div>}
                {changePasswordSuccess && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{changePasswordSuccess}</div>}
                <div className="flex justify-end gap-3 pt-2">
                  <button type="button" onClick={closeChangePassword} disabled={isChangingPassword} className="rounded-lg px-4 py-2 text-slate-600 hover:bg-slate-100 disabled:opacity-50">ปิด</button>
                  <button type="submit" disabled={isChangingPassword} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 font-bold text-white hover:bg-blue-700 disabled:opacity-50">
                    {isChangingPassword && <RefreshCw className="h-4 w-4 animate-spin" />}
                    {isChangingPassword ? 'กำลังเปลี่ยน...' : 'ยืนยันเปลี่ยนรหัสผ่าน'}
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {showSettings && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
            <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
              <div className="mb-6 flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-lg font-bold text-slate-800"><Settings className="h-5 w-5 text-blue-500" />Settings</h3>
                <button type="button" onClick={() => setShowSettings(false)} className="rounded-full p-2 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
              </div>
              <div className="mb-5 rounded-xl border border-blue-200 bg-blue-50 p-4">
                <div className="flex items-start gap-3">
                  <KeyRound className="mt-0.5 h-5 w-5 text-blue-600" />
                  <div className="flex-1">
                    <div className="font-bold text-slate-800">เปลี่ยนรหัสผ่าน</div>
                    <button
                      type="button"
                      onClick={openChangePassword}
                      className="mt-3 rounded-lg bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700"
                    >
                      เปิดเมนูเปลี่ยนรหัสผ่าน
                    </button>
                  </div>
                </div>
              </div>
              <div className="mt-6 flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowSettings(false)}
                  className="rounded-lg bg-slate-800 px-4 py-2 font-medium text-white hover:bg-slate-900"
                >
                  ปิด
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
