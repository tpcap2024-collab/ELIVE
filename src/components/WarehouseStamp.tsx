import { useEffect, useMemo, useRef, useState } from 'react';
import type { Truck } from '../types';
import {
  CheckCircle2,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  calculatePerformanceStatus,
} from '../utils';
import { StatusBadge } from './StatusBadge';

interface WarehouseStampProps {
  trucks: Truck[];
  isGpsLost: (truck: Truck) => boolean;
  isManualStampTrip: (truck: Truck) => boolean;
  onUpdateTruck: (
    id: string,
    updates: Partial<Truck>
  ) => void | Promise<void>;
}

function getPlatformGroup(
  dropPoint?: string
): string {
  if (!dropPoint) {
    return '';
  }

  const normalizedDropPoint =
    dropPoint.trim();

  const match =
    normalizedDropPoint.match(
      /^[a-zA-Z]+\d*/
    );

  return match
    ? match[0].toUpperCase()
    : normalizedDropPoint.toUpperCase();
}

function isInboundProject(truck: Truck): boolean {
  return String(truck.project || '').trim().toUpperCase() === 'INBOUND';
}
function hasGpsLostAction(truck: Truck): boolean {
  const status = String(truck.status || '').trim().toUpperCase();
  const performanceStatus = String(truck.performanceStatus || '').trim().toUpperCase();
  const text = String(truck.actionProblem || '');
  return status === 'GPS_LOST' || performanceStatus === 'GPS_LOST' || text.includes('GPS มีปัญหา');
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

function getCurrentBangkokDateString(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getCurrentTimeString(): string {
  const now = new Date();

  const hour = String(
    now.getHours()
  ).padStart(2, '0');

  const minute = String(
    now.getMinutes()
  ).padStart(2, '0');

  return `${hour}:${minute}`;
}

export function WarehouseStamp({
  trucks,
  isGpsLost,
  isManualStampTrip,
  onUpdateTruck,
}: WarehouseStampProps) {
  const [
    showCompleted,
    setShowCompleted,
  ] = useState(false);

  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>([]);
  const [platformSelectionInitialized, setPlatformSelectionInitialized] = useState(false);
  const [routeSearch, setRouteSearch] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const fullscreenRef = useRef<HTMLDivElement | null>(null);
  const [saveStates, setSaveStates] = useState<
    Record<string, 'saving' | 'saved' | 'error'>
  >({});
  const [saveTypes, setSaveTypes] = useState<Record<string, 'ETA' | 'ETD'>>({});

  const inboundTrucks = useMemo(
    () => trucks.filter(isInboundProject),
    [trucks]
  );

  const uniquePlatforms = useMemo(() => {
    const platforms = Array.from(
      new Set(
        inboundTrucks
          .map(truck =>
            getPlatformGroup(
              truck.dropPoint
            )
          )
          .filter(Boolean)
      )
    );

    return platforms.sort(
      (first, second) =>
        first.localeCompare(second)
    );
  }, [inboundTrucks]);

  useEffect(() => {
    if (!platformSelectionInitialized && uniquePlatforms.length > 0) {
      setSelectedPlatforms(uniquePlatforms);
      setPlatformSelectionInitialized(true);
    }
  }, [platformSelectionInitialized, uniquePlatforms]);
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === fullscreenRef.current);
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);
  const allPlatformsSelected = uniquePlatforms.length > 0 &&
    uniquePlatforms.every(platform => selectedPlatforms.includes(platform));
  const togglePlatform = (platform: string) => {
    if (platform === 'ALL') {
      setSelectedPlatforms(allPlatformsSelected ? [] : uniquePlatforms);
      setPlatformSelectionInitialized(true);
      return;
    }
    setSelectedPlatforms(current => current.includes(platform)
      ? current.filter(item => item !== platform)
      : [...current, platform]);
    setPlatformSelectionInitialized(true);
  };
  const toggleFullscreen = async () => {
    const element = fullscreenRef.current;
    if (!element) return;
    try {
      if (document.fullscreenElement === element) {
        await document.exitFullscreen();
      } else {
        if (document.fullscreenElement) await document.exitFullscreen();
        await element.requestFullscreen();
      }
    } catch (error) {
      console.error('Unable to change Stamp ETA/ETD fullscreen mode:', error);
    }
  };
  const activeTrucks = (() => {
    return inboundTrucks.filter(truck => {
      const isNoWork = hasNoWorkAction(truck);
      if (isNoWork) return false;
      if (!isGpsLost(truck) && !isManualStampTrip(truck)) return false;
      const hasBothStamps =
        Boolean(truck.stampEta) &&
        Boolean(truck.stampEtd);

      const isCompleted =
        truck.status === 'COMPLETED' ||
        truck.status === 'TRUCK_OUT' ||
        hasBothStamps;

      if (
        !showCompleted &&
        isCompleted
      ) {
        return false;
      }

      const truckPlatform = getPlatformGroup(truck.dropPoint);
      if (!selectedPlatforms.includes(truckPlatform)) return false;
      const query = routeSearch.trim().toLowerCase();
      if (query && ![truck.route, truck.licensePlate, truck.dropPoint, truck.truckType]
        .join(' ').toLowerCase().includes(query)) return false;
      return true;
    }).sort((first, second) => {
      const timeDifference =
        getPlanEtaSortValue(first.planEta) - getPlanEtaSortValue(second.planEta);
      if (timeDifference !== 0) return timeDifference;
      return String(first.route || '').localeCompare(String(second.route || ''), 'en');
    });
  })();

  const updateSaveState = (
    truckId: string,
    state: 'saving' | 'saved' | 'error'
  ) => {
    setSaveStates(current => ({ ...current, [truckId]: state }));
  };

  const clearSavedState = (truckId: string) => {
    window.setTimeout(() => {
      setSaveStates(current => {
        if (current[truckId] !== 'saved') return current;
        const next = { ...current };
        delete next[truckId];
        return next;
      });
    }, 2500);
  };

  const runBackgroundSave = (
    truckId: string,
    saveType: 'ETA' | 'ETD',
    updates: Partial<Truck>
  ) => {
    setSaveTypes(current => ({ ...current, [truckId]: saveType }));
    updateSaveState(truckId, 'saving');

    void Promise.resolve(onUpdateTruck(truckId, updates))
      .then(() => {
        updateSaveState(truckId, 'saved');
        clearSavedState(truckId);
      })
      .catch(() => {
        updateSaveState(truckId, 'error');
      });
  };

  const handleStampEta = (truck: Truck) => {
    if (hasNoWorkAction(truck) || truck.stampEta || truck.actualEta) return;

    const time = getCurrentTimeString();
    const performanceStatus = calculatePerformanceStatus(
      truck.planEta,
      truck.planEtd,
      time,
      truck.planDate,
      getCurrentBangkokDateString()
    );

    runBackgroundSave(truck.id, 'ETA', {
      stampEta: time,
      status: 'UNLOADING_AT_TPCAP',
      performanceStatus,
    });
  };

  const handleStampEtd = (truck: Truck) => {
    const hasStampEta = Boolean(truck.stampEta || truck.actualEta);
    if (hasNoWorkAction(truck) || !hasStampEta || truck.stampEtd) return;

    runBackgroundSave(truck.id, 'ETD', {
      stampEtd: getCurrentTimeString(),
      status: 'COMPLETED',
    });
  };

  return (
    <div ref={fullscreenRef} className={`flex h-full flex-col bg-slate-50 p-4 md:p-6 lg:p-8 ${isFullscreen ? 'h-screen w-screen' : ''}`}>
      <div className="mb-5 shrink-0 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
        <div className="grid gap-4 xl:grid-cols-[260px_minmax(260px,1fr)_minmax(360px,auto)] xl:items-center">
          <div className="min-w-0">
            <h2 className="text-xl font-bold tracking-tight text-slate-800">
              Stamp ETA / ETD
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Warehouse Staff Action Dashboard
            </p>
          </div>

          <div className="relative min-w-0">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={routeSearch}
              onChange={event => setRouteSearch(event.target.value)}
              placeholder="ค้นหา Route, ทะเบียนรถ..."
              className="h-11 w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-700 shadow-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
            />
          </div>

          <div className="flex flex-wrap items-center justify-start gap-2 xl:justify-end">
            <label className="flex h-11 cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-600 shadow-sm transition-colors hover:bg-slate-50">
              <input
                type="checkbox"
                checked={showCompleted}
                onChange={event => setShowCompleted(event.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Show Stamped Routes
            </label>
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-4 text-xs font-bold text-slate-700 shadow-sm hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
            >
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              {isFullscreen ? 'EXIT FULL SCREEN' : 'FULL SCREEN'}
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <span className="mr-1 text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Platform:
          </span>
          <button
            type="button"
            onClick={() => togglePlatform('ALL')}
            className={`h-9 rounded-lg border px-3 text-xs font-bold transition-colors ${allPlatformsSelected ? 'border-slate-800 bg-slate-800 text-white shadow-sm' : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'}`}
          >
            ALL
          </button>
          {uniquePlatforms.map(platform => (
            <button
              key={platform}
              type="button"
              onClick={() => togglePlatform(platform)}
              className={`h-9 rounded-lg border px-3 text-xs font-bold transition-colors ${selectedPlatforms.includes(platform) ? 'border-blue-700 bg-blue-600 text-white shadow-sm' : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'}`}
            >
              {platform}
            </button>
          ))}
          <span className="ml-auto text-[11px] font-medium text-slate-400">
            แสดง {activeTrucks.length} รายการ
          </span>
        </div>
      </div>

      <div className="flex-1 overflow-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="sticky top-0 z-10 border-b border-slate-200 bg-slate-100 text-xs font-bold uppercase tracking-wider text-slate-500">
              <th className="p-4">
                Plan ETA
              </th>

              <th className="p-4">
                Route
              </th>

              <th className="p-4">
                ทะเบียนรถ
              </th>

              <th className="p-4">
                Platform
              </th>

              <th className="p-4">
                Truck Type
              </th>

              <th className="p-4">
                Status
              </th>

              <th className="p-4">
                Stamp ETA
              </th>

              <th className="p-4">
                Stamp ETD
              </th>
            </tr>
          </thead>

          <tbody className="divide-y divide-slate-100 text-sm">
            {activeTrucks.map(truck => {
              const displayedStampEta =
                truck.stampEta ||
                truck.actualEta ||
                '';

              const hasStampEta =
                Boolean(
                  displayedStampEta
                );

              const saveState = saveStates[truck.id];
              const isNoWork = hasNoWorkAction(truck);
              return (
                <tr
                  key={truck.id}
                  className="group transition-colors hover:bg-slate-50"
                >
                  <td className="p-4 font-mono font-bold text-slate-800">
                    {truck.planEta || '-'}
                  </td>

                  <td className="p-4 font-bold text-slate-900">
                    {truck.route}
                  </td>

                  <td className="p-4 font-bold text-slate-800">
                    {truck.licensePlate || '-'}
                  </td>

                  <td className="p-4 font-bold text-slate-700">
                    {truck.dropPoint || '-'}
                  </td>

                  <td className="p-4 text-slate-600">
                    {truck.truckType ||
                      'Unknown'}
                  </td>

                  <td className="p-4">
                    <StatusBadge status={isGpsLost(truck) ? 'GPS_LOST' : truck.status} />
                  </td>

                  <td className="p-4">
                    <div className="flex items-center gap-2">
                      {hasStampEta ? (
                        <span className="font-mono font-bold text-slate-900">{displayedStampEta}</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleStampEta(truck)}
                          disabled={isNoWork || saveState === 'saving'}
                          title={isNoWork ? 'รายการนี้ไม่มีงาน จึงไม่สามารถ Stamp ได้' : 'Stamp ETA'}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-blue-700 active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isNoWork ? 'ไม่มีงาน' : 'Stamp ETA'}
                        </button>
                      )}
                      {saveTypes[truck.id] === 'ETA' && saveState === 'saving' && (
                        <span className="inline-flex items-center gap-1 whitespace-nowrap text-[10px] font-bold text-blue-600"><RefreshCw className="h-3.5 w-3.5 animate-spin" />กำลังบันทึก</span>
                      )}
                      {saveTypes[truck.id] === 'ETA' && saveState === 'saved' && (
                        <span className="whitespace-nowrap text-[10px] font-bold text-emerald-600">บันทึกแล้ว</span>
                      )}
                      {saveTypes[truck.id] === 'ETA' && saveState === 'error' && (
                        <span className="whitespace-nowrap text-[10px] font-bold text-red-600">ไม่สำเร็จ</span>
                      )}
                    </div>
                  </td>

                  <td className="p-4">
                    <div className="flex items-center gap-2">
                      {truck.stampEtd ? (
                        <span className="font-mono font-bold text-slate-900">{truck.stampEtd}</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleStampEtd(truck)}
                          disabled={isNoWork || !hasStampEta || saveState === 'saving'}
                          title={isNoWork ? 'รายการนี้ไม่มีงาน จึงไม่สามารถ Stamp ได้' : 'Stamp ETD'}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-blue-700 active:scale-95 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500 disabled:active:scale-100"
                        >
                          {isNoWork ? 'ไม่มีงาน' : 'Stamp ETD'}
                        </button>
                      )}
                      {saveTypes[truck.id] === 'ETD' && saveState === 'saving' && (
                        <span className="inline-flex items-center gap-1 whitespace-nowrap text-[10px] font-bold text-blue-600"><RefreshCw className="h-3.5 w-3.5 animate-spin" />กำลังบันทึก</span>
                      )}
                      {saveTypes[truck.id] === 'ETD' && saveState === 'saved' && (
                        <span className="whitespace-nowrap text-[10px] font-bold text-emerald-600">บันทึกแล้ว</span>
                      )}
                      {saveTypes[truck.id] === 'ETD' && saveState === 'error' && (
                        <span className="whitespace-nowrap text-[10px] font-bold text-red-600">ไม่สำเร็จ</span>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}

            {activeTrucks.length === 0 && (
              <tr>
                <td
                  colSpan={8}
                  className="p-12 text-center text-slate-500"
                >
                  <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-slate-300" />

                  <p className="text-base font-medium">
                    No GPS Lost Trucks
                  </p>

                  <p className="text-xs">
                    No matching manual stamp routes
                  </p>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
