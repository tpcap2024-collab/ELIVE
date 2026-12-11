import { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';

type Plan = { id: string; channel: string; start: number; end: number; route: string; company: string; truckName: string; truckType: string; driver: string; phone: string; project: string; group: string };
const REQUIRED = ['Route', 'Company', 'Truck Name', 'Truck type', 'Driver name', 'Tel driver', 'Project', 'Doc', 'Plan ETA', 'Plan ETD', 'Group Code'];
const MINUTE_WIDTH = 1.25;
const DAY_WIDTH = 1440 * MINUTE_WIDTH;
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
  const byChannel = useMemo(() => new Map(channels.map(c => [c, plans.filter(p => key(p.channel) === key(c))])), [channels, plans]);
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
  return <div className="min-h-full bg-slate-50 p-3 text-slate-800 sm:p-5">
    <header className="mb-4 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-xl font-black text-slate-900">Blank Diagram <span className="rounded-lg bg-amber-100 px-2 py-1 text-xs font-bold text-amber-800">DEMO · PLAN ONLY</span></h1><p className="mt-1 text-sm text-slate-500">24-hour Timeline · 00:00–24:00 · ข้อมูลอยู่ในหน้านี้เท่านั้น</p></div><div className="flex flex-wrap gap-2"><label className="cursor-pointer rounded-xl bg-blue-700 px-4 py-2 text-sm font-bold text-white hover:bg-blue-800">{busy ? 'กำลังอ่าน...' : 'Upload Excel'}<input ref={fileRef} className="hidden" type="file" accept=".xlsx,.xls" disabled={busy} onChange={e => void upload(e.target.files?.[0])}/></label><button type="button" onClick={clearAll} className="rounded-xl border border-rose-200 px-4 py-2 text-sm font-bold text-rose-700 hover:bg-rose-50">Clear All</button></div></div>
      <div className="mt-4 flex flex-wrap items-center gap-2"><input aria-label="ชื่อช่องใหม่" value={newChannel} onChange={e => setNewChannel(e.target.value)} onKeyDown={e => e.key === 'Enter' && addChannel()} placeholder="ชื่อช่องใหม่ เช่น A1" maxLength={50} className="w-52 rounded-lg border border-slate-300 px-3 py-2 text-sm"/><button type="button" onClick={addChannel} className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white">+ เพิ่มช่อง</button><span className="ml-auto text-sm font-semibold text-slate-600">{channels.length} ช่อง · {plans.length} แผน</span></div>
      <p role="status" className="mt-3 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800">{message}</p>
    </header>
    <section aria-label="Diagram Timeline" className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
      <div className="overflow-auto" style={{ maxHeight: '70vh' }}><div style={{ minWidth: 165 + DAY_WIDTH }}>
        <div className="sticky top-0 z-20 flex border-b border-slate-200 bg-slate-900 text-white"><div className="sticky left-0 z-30 flex w-[165px] shrink-0 items-center border-r border-slate-700 bg-slate-900 px-4 py-3 text-xs font-bold">CHANNEL / PLAN</div><div className="relative h-12" style={{ width: DAY_WIDTH }}>{Array.from({ length: 25 }, (_, h) => <div key={h} className="absolute top-0 h-full border-l border-slate-600" style={{ left: h * 60 * MINUTE_WIDTH }}><span className="ml-1 text-[11px] font-bold">{String(h).padStart(2, '0')}:00</span></div>)}</div></div>
        {!channels.length && <div className="p-12 text-center text-slate-400">ยังไม่มีช่อง · อัปโหลด Excel หรือเพิ่มช่องเองเพื่อเริ่มต้น</div>}
        {channels.map((channel, idx) => <div key={channel} className="flex border-b border-slate-200" style={{ minHeight: 76 }}><div className="sticky left-0 z-10 flex w-[165px] shrink-0 items-center justify-between gap-1 border-r border-slate-200 bg-white px-2 shadow-sm"><div className="min-w-0"><div className="truncate text-sm font-black" title={channel}>{channel}</div><div className="text-[11px] text-slate-500">PLAN · {byChannel.get(channel)?.length || 0}</div></div><div className="flex shrink-0 gap-1"><button type="button" aria-label={`แก้ชื่อ ${channel}`} title="เปลี่ยนชื่อ" onClick={() => renameChannel(channel)} className="rounded p-1 text-xs text-blue-700 hover:bg-blue-50">✎</button><button type="button" aria-label={`ลบ ${channel}`} title="ลบช่อง" onClick={() => removeChannel(channel)} className="rounded p-1 text-xs text-rose-700 hover:bg-rose-50">×</button></div></div><div className="relative" style={{ width: DAY_WIDTH, minHeight: 76, backgroundColor: idx % 2 ? '#f8fafc' : '#ffffff', backgroundImage: 'linear-gradient(to right, #e2e8f0 1px, transparent 1px)', backgroundSize: `${60 * MINUTE_WIDTH}px 100%` }}>{(byChannel.get(channel) || []).map((plan, n) => <button type="button" key={plan.id} onClick={() => setSelected(plan)} title={`${plan.route || plan.truckName} · ${timeLabel(plan.start)}–${timeLabel(plan.end)}`} className="absolute top-3 flex h-12 items-center overflow-hidden rounded-md border border-blue-700 bg-blue-600 px-2 text-left text-xs font-bold text-white shadow-sm hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-amber-400" style={{ left: plan.start * MINUTE_WIDTH, width: Math.max(2, (plan.end - plan.start) * MINUTE_WIDTH), zIndex: n + 1 }}><span className="truncate">{plan.route || plan.truckName || plan.group || 'PLAN'} · {timeLabel(plan.start)}</span></button>)}</div></div>)}
      </div></div>
    </section>
    <p className="mt-3 text-xs text-slate-500">หมายเหตุ: งานต้องมี Plan ETA &lt; Plan ETD ภายในวันเดียวกัน; ไฟล์ที่ไม่ถูกต้องจะไม่แทนข้อมูลเดิม · รีเฟรชแล้วข้อมูลหาย · ไม่ส่งข้อมูลไป Backend</p>
    {selected && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={e => { if (e.target === e.currentTarget) setSelected(null); }}><div role="dialog" aria-modal="true" aria-label="รายละเอียดแผน" className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl"><div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-black">Plan Details</h2><button type="button" onClick={() => setSelected(null)} className="rounded-lg px-3 py-1 text-xl">×</button></div><dl className="grid grid-cols-2 gap-3 text-sm">{([['Doc',selected.channel],['Plan ETA',timeLabel(selected.start)],['Plan ETD',timeLabel(selected.end)],['Route',selected.route],['Company',selected.company],['Truck Name',selected.truckName],['Truck type',selected.truckType],['Driver name',selected.driver],['Tel driver',selected.phone],['Project',selected.project],['Group Code',selected.group]] as const).map(([label,value]) => <div key={label} className="rounded-lg bg-slate-50 p-2"><dt className="text-xs text-slate-500">{label}</dt><dd className="break-words font-semibold">{value || '-'}</dd></div>)}</dl></div></div>}
  </div>;
}
