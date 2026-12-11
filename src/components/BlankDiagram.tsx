import { useEffect, useMemo, useRef, useState } from 'react';
import { Expand, Minimize2, Layers3, Upload, Plus, Pencil, Trash2, X } from 'lucide-react';
import * as XLSX from 'xlsx';

type Plan = { id: string; channel: string; start: number; end: number; route: string; company: string; truckName: string; truckType: string; driver: string; phone: string; project: string; group: string };
const REQUIRED = ['Route', 'Company', 'Truck Name', 'Truck type', 'Driver name', 'Tel driver', 'Project', 'Doc', 'Plan ETA', 'Plan ETD', 'Group Code'];
type TimeScale = 5 | 10 | 30 | 60;
const SLOT_WIDTH = 90; // Fixed visual width per selected time interval
const TIME_SCALES: TimeScale[] = [5, 10, 30, 60];
// Monochrome, print-friendly PLAN cards. All records retain their original times.
const PLAN_FILL = '#DCE6F1';
const PLAN_BORDER = '#8BA3BD';
const PLAN_TEXT = '#243447';
function HourMinuteRuler({ minuteWidth, dayWidth }: { minuteWidth: number; dayWidth: number }) {
  return <div className="relative shrink-0 bg-slate-100" style={{ width: dayWidth, height: 45 }}>
    <div className="absolute inset-x-0 top-0 h-[24px] border-b border-slate-400">
      {Array.from({ length: 24 }, (_, hour) => <div key={hour} className="absolute top-0 flex h-full items-center justify-center border-l border-slate-500 text-[11px] font-black text-slate-800" style={{ left: hour * 60 * minuteWidth, width: 60 * minuteWidth }}>{String(hour).padStart(2, '0')}:00</div>)}
    </div>
    <div className="absolute inset-x-0 bottom-0 h-[21px]">
      {Array.from({ length: 288 }, (_, index) => { const minuteOfDay = (index + 1) * 5; return <div key={index} className="absolute top-0 flex h-full items-start justify-center border-l border-slate-200 pt-[2px] text-[8px] text-slate-600" style={{ left: (minuteOfDay - 5) * minuteWidth, width: 5 * minuteWidth, borderLeftColor: minuteOfDay % 60 === 0 ? '#64748b' : '#d9e0e8' }}>{minuteOfDay % 60 === 0 ? 60 : minuteOfDay % 60}</div>; })}
    </div>
  </div>;
}
function assignLanes(jobs: Plan[]) {
  const ends: number[] = [];
  return [...jobs].sort((a,b) => a.start - b.start || a.end - b.end).map(plan => {
    let lane = ends.findIndex(end => end <= plan.start);
    if (lane < 0) lane = ends.length;
    ends[lane] = plan.end;
    return { plan, lane };
  });
}
const timeLabel = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
const text = (v: unknown) => String(v ?? '').trim();
const key = (v: unknown) => text(v).toLocaleLowerCase();
function minute(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) return Math.round(value * 1440);
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.getHours() * 60 + value.getMinutes();
  const raw = text(value);
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw);
  if (m) { const h = Number(m[1]), min = Number(m[2]); return h <= 24 && min < 60 && (h < 24 || min === 0) ? h * 60 + min : null; }
  const ampm = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(raw);
  if (ampm) { const h = Number(ampm[1]), min = Number(ampm[2]); return h >= 1 && h <= 12 && min < 60 ? (h % 12 + (ampm[3].toUpperCase() === 'PM' ? 12 : 0)) * 60 + min : null; }
  return null;
}
function parseWorkbook(file: ArrayBuffer): { plans: Plan[]; channels: string[]; errors: string[] } {
  const book = XLSX.read(file, { type: 'array', cellDates: false });
  const sheet = book.Sheets['Master Plan'] || book.Sheets[book.SheetNames[0]];
  if (!sheet) throw new Error('ไม่พบ Worksheet ในไฟล์');
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '', raw: true });
  if (!rows.length) throw new Error('ไม่พบข้อมูลแผนงาน');
  const headers = Object.keys(rows[0]);
  const missing = REQUIRED.filter(h => !headers.some(x => key(x) === key(h)));
  if (missing.length) throw new Error(`ไม่พบคอลัมน์: ${missing.join(', ')}`);
  const field = (row: Record<string, unknown>, name: string) => row[headers.find(h => key(h) === key(name)) || name];
  const plans: Plan[] = []; const channels: string[] = []; const errors: string[] = [];
  rows.forEach((row, index) => {
    const channel = text(field(row, 'Doc'));
    const start = minute(field(row, 'Plan ETA'));
    const end = minute(field(row, 'Plan ETD'));
    if (!channel || start === null || end === null || end <= start || end > 1440) {
      errors.push(`แถว ${index + 2}: ต้องมี Doc และเวลา ETA/ETD ที่ถูกต้อง โดย ETD ต้องมากกว่า ETA ภายในวันเดียวกัน`);
      return;
    }
    if (!channels.some(c => key(c) === key(channel))) channels.push(channel);
    plans.push({ id: `row-${index + 2}`, channel, start, end, route: text(field(row, 'Route')), company: text(field(row, 'Company')), truckName: text(field(row, 'Truck Name')), truckType: text(field(row, 'Truck type')), driver: text(field(row, 'Driver name')), phone: text(field(row, 'Tel driver')), project: text(field(row, 'Project')), group: text(field(row, 'Group Code')) });
  });
  return { plans, channels, errors };
}
export default function BlankDiagram() {
  const [channels, setChannels] = useState<string[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [newChannel, setNewChannel] = useState('');
  const [selected, setSelected] = useState<Plan | null>(null);
  const [message, setMessage] = useState('อัปโหลด ELIVE Master Plan Template เพื่อสร้างช่องและแผนอัตโนมัติ');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const fullscreenRef = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [timeScale, setTimeScale] = useState<TimeScale>(60);
  const minuteWidth = SLOT_WIDTH / timeScale;
  const dayWidth = 1440 * minuteWidth;
  
  useEffect(() => { const sync = () => setFullscreen(document.fullscreenElement === fullscreenRef.current); document.addEventListener('fullscreenchange', sync); return () => document.removeEventListener('fullscreenchange', sync); }, []);
  async function toggleFullscreen() { try { if (document.fullscreenElement === fullscreenRef.current) await document.exitFullscreen(); else if (!document.fullscreenElement) await fullscreenRef.current?.requestFullscreen(); } catch { setMessage('เบราว์เซอร์นี้ไม่อนุญาต Full Screen'); } }
  const byChannel = useMemo(() => new Map(channels.map(c => [c, plans.filter(p => key(p.channel) === key(c))])), [channels, plans]);
  const layoutByChannel = useMemo(() => new Map(channels.map(c => [c, assignLanes(byChannel.get(c) || [])])), [channels, byChannel]);
  async function upload(file?: File) {
    if (!file) return;
    if (!/\.xlsx?$/i.test(file.name)) { setMessage('รองรับเฉพาะ Excel .xlsx / .xls'); return; }
    setBusy(true);
    try {
      const result = parseWorkbook(await file.arrayBuffer());
      if (result.errors.length) { setMessage(`ไม่อัปโหลด: ${result.errors.slice(0, 5).join(' | ')}${result.errors.length > 5 ? ` และอีก ${result.errors.length - 5} แถว` : ''}`); return; }
      setPlans(result.plans); setChannels(result.channels); setSelected(null);
      setMessage(`อัปโหลดสำเร็จ: ${result.plans.length} งาน ใน ${result.channels.length} ช่อง (ข้อมูลชั่วคราว)`);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'ไม่สามารถอ่านไฟล์ได้'); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  }
  function addChannel() {
    const name = newChannel.trim();
    if (!name) return;
    if (channels.some(c => key(c) === key(name))) { setMessage('ชื่อช่องนี้มีอยู่แล้ว'); return; }
    setChannels(old => [...old, name]); setNewChannel(''); setMessage(`เพิ่มช่อง ${name} แล้ว`);
  }
  function renameChannel(old: string) {
    const name = window.prompt('ชื่อช่องใหม่', old)?.trim();
    if (!name || name === old) return;
    if (channels.some(c => c !== old && key(c) === key(name))) { setMessage('ชื่อช่องนี้มีอยู่แล้ว'); return; }
    setChannels(list => list.map(c => c === old ? name : c));
    setPlans(list => list.map(p => p.channel === old ? { ...p, channel: name } : p));
    setSelected(p => p?.channel === old ? { ...p, channel: name } : p);
  }
  function removeChannel(name: string) {
    const count = plans.filter(p => p.channel === name).length;
    if (!window.confirm(`ลบช่อง ${name}${count ? ` และแผน ${count} รายการ` : ''}?`)) return;
    setChannels(list => list.filter(c => c !== name)); setPlans(list => list.filter(p => p.channel !== name)); setSelected(null);
  }
  function clearAll() { if (!window.confirm('ล้างช่องและแผนทดลองทั้งหมด?')) return; setChannels([]); setPlans([]); setSelected(null); setMessage('ล้างข้อมูลทดลองแล้ว'); }
  return <div ref={fullscreenRef} className={`min-h-full p-3 text-slate-800 sm:p-5 ${fullscreen ? 'h-screen overflow-auto bg-slate-100' : 'bg-slate-50'}`}>
    <header className="mb-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><div className="flex items-center gap-2"><span className="rounded-lg bg-blue-600 p-2 text-white"><Layers3 size={21}/></span><div><h1 className="text-xl font-black text-slate-900">Blank Diagram <span className="ml-1 rounded-full bg-blue-50 px-2 py-1 text-[11px] font-bold text-blue-700">PLAN ONLY · DEMO</span></h1><p className="text-xs text-slate-500">Platform-style Planning Board · 24-hour timeline</p></div></div></div>
        <div className="flex flex-wrap items-center gap-2"><span className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-bold text-slate-600">{channels.length} CHANNELS · {plans.length} PLANS</span><label className="flex cursor-pointer items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700"><Upload size={16}/>{busy ? 'กำลังอ่าน...' : 'Upload Excel'}<input ref={fileRef} className="hidden" type="file" accept=".xlsx,.xls" disabled={busy} onChange={e => void upload(e.target.files?.[0])}/></label><button type="button" onClick={() => void toggleFullscreen()} className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-700">{fullscreen ? <Minimize2 size={16}/> : <Expand size={16}/>}<span>Full Screen</span></button><button type="button" onClick={clearAll} className="rounded-xl border border-rose-200 px-3 py-2 text-sm font-bold text-rose-700">Clear All</button></div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4"><input aria-label="ชื่อช่องใหม่" value={newChannel} onChange={e => setNewChannel(e.target.value)} onKeyDown={e => e.key === 'Enter' && addChannel()} placeholder="ชื่อช่องใหม่ เช่น A1" maxLength={50} className="w-52 rounded-lg border border-slate-300 px-3 py-2 text-sm"/><button type="button" onClick={addChannel} className="flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white"><Plus size={16}/> เพิ่มช่อง</button><div className="ml-auto flex flex-wrap items-center gap-2">
          <label htmlFor="blank-time-scale" className="text-xs font-bold text-slate-600">Time Scale</label>
          <select id="blank-time-scale" aria-label="ความละเอียดช่องเวลา" value={timeScale} onChange={e => setTimeScale(Number(e.target.value) as TimeScale)} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800">
            {TIME_SCALES.map(scale => <option key={scale} value={scale}>{scale} นาที / ช่อง</option>)}
          </select>
          <span className="text-xs text-slate-500">00:00–24:00</span>
        </div></div>
      <p role="status" className="mt-3 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800">{message}</p>
    </header>
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm" aria-label="Blank Platform Diagram">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-600 px-4 py-3 text-white"><div className="flex items-center gap-2"><Layers3 size={18}/><span className="text-sm font-black uppercase tracking-wide">PLATFORM DIAGRAM</span><span className="rounded-md bg-white/20 px-2 py-0.5 text-[10px] font-bold">PLAN VIEW</span></div><span className="text-xs text-slate-300">{channels.length} channels · {plans.length} scheduled jobs</span></div>
      <div className="overflow-auto" style={{ maxHeight: fullscreen ? 'calc(100vh - 245px)' : '68vh' }}><div style={{ minWidth: 176 + dayWidth + 144 }}>
        <div className="sticky top-0 z-20 flex border-b border-slate-300 bg-slate-100">
            <div className="sticky left-0 z-30 flex w-44 shrink-0 flex-col items-center justify-center border-r border-slate-300 bg-slate-100 text-[10px] font-bold text-slate-700"><span>DOCK / CHANNEL</span><span className="mt-1 text-[9px]">TIME (min)</span></div>
            <HourMinuteRuler minuteWidth={minuteWidth} dayWidth={dayWidth} />
            <div className="sticky right-0 z-30 flex w-36 shrink-0 items-center justify-around border-l border-slate-300 bg-slate-100 text-[10px] font-black text-slate-700"><span>AM</span><span>PM</span><span>Total</span></div>
          </div>
          {!channels.length && <div className="flex h-44 items-center justify-center text-sm text-slate-400">ยังไม่มีช่อง · อัปโหลด Excel หรือเพิ่มช่องเพื่อเริ่มต้น</div>}
        {channels.map((channel, idx) => { const jobs = byChannel.get(channel) || []; const positioned = layoutByChannel.get(channel) || []; const lanes = Math.max(1, ...positioned.map(p => p.lane + 1)); const rowHeight = Math.max(82, lanes * 56 + 14); const fullRowHeight = rowHeight + 45; const am = jobs.filter(p => p.start < 720).length; const pm = jobs.length - am; return <div key={channel} className="border-b-2 border-slate-600"><div className="sticky left-0 z-10 flex h-6 items-center justify-between border-b border-slate-700 bg-slate-600 px-3 text-[11px] font-bold text-white"><span>{channel}</span><span>{jobs.length} TRIPS</span></div><div className="flex" style={{ minHeight: fullRowHeight }}>
          <div className="sticky left-0 z-10 flex w-44 shrink-0 border-r border-slate-400 bg-white">
            <div className="flex w-12 shrink-0 items-center justify-center border-r border-slate-300 text-xl font-black text-slate-800">{idx + 1}</div>
            <div className="flex min-w-0 flex-1 flex-col justify-between p-2">
              <div className="flex items-center justify-between gap-1"><span className="truncate text-xs font-black text-slate-700" title={channel}>{channel}</span><div className="flex shrink-0"><button type="button" aria-label={`แก้ชื่อ ${channel}`} onClick={() => renameChannel(channel)} className="rounded p-1 text-blue-600"><Pencil size={13}/></button><button type="button" aria-label={`ลบ ${channel}`} onClick={() => removeChannel(channel)} className="rounded p-1 text-rose-600"><Trash2 size={13}/></button></div></div>
              <span className="self-start rounded bg-blue-50 px-1 text-[9px] font-black text-blue-700">PLAN</span>
              <span className="text-[10px] text-slate-500">{jobs.length} jobs</span>
            </div>
          </div>
          <div className="flex shrink-0 flex-col" style={{ width: dayWidth, minHeight: fullRowHeight }}>
              <div className="shrink-0 border-b border-slate-300"><HourMinuteRuler minuteWidth={minuteWidth} dayWidth={dayWidth} /></div>
              <div className="relative flex-1" style={{ minHeight: rowHeight, backgroundColor: idx % 2 ? '#fafbfc' : '#ffffff', backgroundImage: `linear-gradient(to right, #e7ebef 1px, transparent 1px), linear-gradient(to right, #b4c0cd 1px, transparent 1px)`, backgroundSize: `${5 * minuteWidth}px 100%, ${60 * minuteWidth}px 100%` }}>
              {positioned.map(({ plan, lane }) => <button type="button" key={plan.id} onClick={() => setSelected(plan)} title={`${plan.route || plan.truckName} · ${timeLabel(plan.start)}–${timeLabel(plan.end)}`} className="absolute flex flex-col items-center justify-center overflow-hidden border px-1 text-center focus:outline-none focus:ring-2 focus:ring-slate-600" style={{ top: 8 + lane * 56, height: 50, left: plan.start * minuteWidth, width: Math.max(3, (plan.end - plan.start) * minuteWidth), backgroundColor: PLAN_FILL, borderColor: PLAN_BORDER, color: PLAN_TEXT }}><span className="w-full truncate text-[10px] font-black">{plan.route || plan.truckName || plan.group || 'PLAN'}</span><span className="w-full truncate text-[9px] font-semibold">{timeLabel(plan.start)}–{timeLabel(plan.end)}</span><span className="w-full truncate text-[9px]">{plan.end - plan.start} MIN</span></button>)}
              </div>
            </div>
          <div className="sticky right-0 z-10 flex w-36 shrink-0 items-center justify-around border-l border-slate-200 bg-white text-center text-xs font-bold text-slate-700"><div><div className="text-[10px] text-slate-500">AM</div>{am}</div><div><div className="text-[10px] text-slate-500">PM</div>{pm}</div><div><div className="text-[10px] text-slate-500">Total</div>{jobs.length}</div></div>
        </div></div>; })}
      </div></div>
    </section>
    <p className="mt-3 text-xs text-slate-500">DEMO ONLY · ไม่บันทึกข้อมูลลง Google Sheets · รีเฟรชแล้วข้อมูลหาย · แผนต้องอยู่ภายในวันเดียวกัน</p>
    {selected && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" onMouseDown={e => { if (e.target === e.currentTarget) setSelected(null); }}><div role="dialog" aria-modal="true" aria-label="รายละเอียดแผน" className="w-full max-w-lg overflow-hidden rounded-2xl bg-white shadow-2xl"><div className="flex items-center justify-between bg-gradient-to-r from-slate-900 to-blue-900 px-5 py-4 text-white"><div><p className="text-xs font-bold text-blue-200">PLAN DETAILS</p><h2 className="text-lg font-black">{selected.channel} · {selected.route || selected.truckName || 'PLAN'}</h2></div><button type="button" onClick={() => setSelected(null)} className="rounded-lg p-2 hover:bg-white/10"><X size={20}/></button></div><dl className="grid grid-cols-2 gap-3 p-5 text-sm">{([['Doc',selected.channel],['Plan ETA',timeLabel(selected.start)],['Plan ETD',timeLabel(selected.end)],['Route',selected.route],['Company',selected.company],['Truck Name',selected.truckName],['Truck type',selected.truckType],['Driver name',selected.driver],['Tel driver',selected.phone],['Project',selected.project],['Group Code',selected.group]] as const).map(([label,value]) => <div key={label} className="rounded-lg border border-slate-100 bg-slate-50 p-3"><dt className="text-[11px] font-bold uppercase text-slate-400">{label}</dt><dd className="break-words font-bold text-slate-800">{value || '-'}</dd></div>)}</dl></div></div>}
  </div>;
}
