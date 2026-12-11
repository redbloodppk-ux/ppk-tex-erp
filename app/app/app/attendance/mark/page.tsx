'use client';

/**
 * Daily Attendance Marking — CORR-A2 / CORR-A4.
 *
 * Flow:
 *   1. Pick a date (default today) and a shift (Morning / Night).
 *   2. Optionally filter the employee list by role.
 *   3. For every active employee tap one status: Present, Absent,
 *      Half day, Late or Early leave. A fresh day starts everyone on
 *      "Present" so only the exceptions need a tap.
 *   4. "Mark all present" resets the whole visible list in one tap.
 *   5. "Save" writes one attendance_entry row per employee.
 *
 * Holidays: "Mark day as holiday" records the whole date/shift as a
 * non-working day (attendance_day.is_working = false) with a reason.
 * On a holiday no per-employee rows are needed, so the grid is hidden.
 *
 * Edit windows (CORR-A4): an already-marked day is free to edit for
 * 24 hours, then owner/mill-manager only for the next 6 days, then
 * locked. Every save is appended to audit_log by a table trigger.
 *
 * Data model (existing schema):
 *   attendance_day    one row per (attendance_date, shift)
 *   attendance_entry  one row per (attendance_day_id, employee_id)
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { formatDay, todayIST } from '@/lib/utils';
import { PageHeader } from '@/app/components/page-header';
import { HolidayModal } from '@/app/components/attendance/holiday-modal';
import { canEdit, type EditorRole } from '@/lib/attendance/canEdit';
import { enqueue as enqueueOffline, queueCount } from '@/lib/attendance/offlineQueue';
import { Loader2, Save, CheckCircle2, CalendarOff, Undo2, Lock, WifiOff } from 'lucide-react';
import type { Database } from '@/lib/database.types';
import { appAlert, appConfirm } from '@/lib/app-dialog';

type AttendanceStatus = Database['public']['Enums']['attendance_status'];
type ShiftCode = Database['public']['Enums']['shift_code'];
type NonWorkingReason = Database['public']['Enums']['non_working_reason'];

interface Employee {
  id: number;
  /** Loaded for every employee; inactive ones only show on dates where they
   *  already have attendance saved (11-Dec-2026). */
  status?: string;
  code: string;
  full_name: string;
  role: string;
  default_shift: 'morning' | 'night' | 'either' | null;
  // Added in migration 030. Defaults to true so existing rows keep behaviour.
  attendance_required: boolean;
  // Migration 077: default sheds this employee covers. Pre-fills the shed
  // picker on a fresh shift when there's no attendance_entry yet.
  default_sheds: string[];
}

// CORR-A7 / shop-floor feedback:
//   'none' is rendered as a grey button and means "this employee was not
//   scheduled this shift" — it does NOT count against him in wage reports.
//   Used for e.g. a morning-only weaver on the night shift screen.
const STATUSES: { value: AttendanceStatus; label: string; on: string; off: string }[] = [
  { value: 'present', label: 'Present', on: 'bg-emerald-600 text-white', off: 'hover:bg-emerald-50 text-emerald-700' },
  { value: 'absent', label: 'Absent', on: 'bg-rose-600 text-white', off: 'hover:bg-rose-50 text-rose-700' },
  { value: 'half_day', label: 'Half day', on: 'bg-amber-500 text-white', off: 'hover:bg-amber-50 text-amber-700' },
  { value: 'late', label: 'Late', on: 'bg-orange-500 text-white', off: 'hover:bg-orange-50 text-orange-700' },
  { value: 'early_leave', label: 'Early leave', on: 'bg-sky-600 text-white', off: 'hover:bg-sky-50 text-sky-700' },
  { value: 'none' as AttendanceStatus, label: 'None', on: 'bg-slate-500 text-white', off: 'hover:bg-slate-100 text-slate-600' },
];

// Statuses where the supervisor needs to record the real in / out time.
const TIME_STATUSES: ReadonlySet<AttendanceStatus> = new Set<AttendanceStatus>([
  'late',
  'early_leave',
  'half_day',
]);

// Statuses where the employee actually worked some part of the shift and so
// must be tied to a weaving shed (drives metre-basis wage allocation).
const WORKED_STATUSES: ReadonlySet<AttendanceStatus> = new Set<AttendanceStatus>([
  'present',
  'late',
  'early_leave',
  'half_day',
]);

// Configured weaving sheds. Migration 038 widened entries to multi-shed.
const SHEDS = ['1', '2', '3', '4'] as const;

function defaultStatusFor(emp: Employee, shift: ShiftCode): AttendanceStatus {
  if (emp.default_shift && emp.default_shift !== 'either' && emp.default_shift !== shift) {
    return 'none' as AttendanceStatus;
  }
  return 'present';
}

const HOLIDAY_REASONS: { value: NonWorkingReason; label: string }[] = [
  { value: 'power_cut', label: 'Power cut' },
  { value: 'national_holiday', label: 'National holiday' },
  { value: 'maintenance', label: 'Maintenance' },
  { value: 'other', label: 'Other' },
];

// India date, not UTC (see todayIST).
const today = (): string => todayIST();

export default function AttendanceMarkPage() {
  const supabase = createClient();

  // Deep links (dashboard "shift never recorded" card, notifications,
  // weekly wages) open a specific day/shift via ?date=YYYY-MM-DD&shift=night.
  const searchParams = useSearchParams();
  const qDate = searchParams.get('date');
  const qShift = searchParams.get('shift');
  const [markDate, setMarkDate] = useState<string>(
    qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate) ? qDate : today(),
  );
  const [shift, setShift] = useState<ShiftCode>(
    qShift === 'night' ? 'night' : 'morning',
  );
  // Same route, new query (e.g. clicking the notification bell while already
  // on this screen): Next keeps the component mounted, so re-apply the link.
  useEffect(() => {
    if (qDate && /^\d{4}-\d{2}-\d{2}$/.test(qDate)) setMarkDate(qDate);
    if (qShift === 'night' || qShift === 'morning') setShift(qShift);
  }, [qDate, qShift]);
  // True when THIS day's other shift has no attendance_day row at all —
  // neither worked nor marked a holiday. Such a shift drops silently out
  // of the week and changes every winder's pay. See lib/attendance/
  // unrecorded-shifts.ts for what it costs.
  const [otherShiftMissing, setOtherShiftMissing] = useState(false);
  const [roleFilter, setRoleFilter] = useState<string>('all');

  const [allEmployees, setAllEmployees] = useState<Employee[]>([]);
  // Employees with attendance already saved on the open date/shift, as a
  // stable string key ("3,17,23") so re-setting the same list is a no-op.
  const [dayEmpKey, setDayEmpKey] = useState<string>('');
  // Active employees, plus anyone now inactive who has attendance saved on
  // this date - so an old day still shows everyone who was marked on it.
  const employees = useMemo<Employee[]>(() => {
    const onDay = new Set(dayEmpKey ? dayEmpKey.split(',').map(Number) : []);
    return allEmployees
      .filter((e) => e.status === 'active' || onDay.has(e.id))
      .map((e) => (e.status === 'active' ? e : { ...e, full_name: `${e.full_name} (inactive)` }));
  }, [allEmployees, dayEmpKey]);
  const [statusByEmp, setStatusByEmp] = useState<Record<number, AttendanceStatus>>({});
  // CORR-A7 in/out time per employee. Stored as "HH:MM" or null.
  const [inTimeByEmp, setInTimeByEmp] = useState<Record<number, string | null>>({});
  const [outTimeByEmp, setOutTimeByEmp] = useState<Record<number, string | null>>({});
  // Shed where the employee worked this shift. Required for weavers/helpers so
  // the metre-basis wage allocation knows which loom output to apply against.
  const [shedByEmp, setShedByEmp] = useState<Record<number, string | null>>({});
  // Multi-shed coverage (migration 038). Winders typically cover several sheds
  // in one shift; weavers and other roles keep a single-element array that
  // mirrors `shedByEmp`. Saved into attendance_entry.shed_nos.
  const [shedsByEmp, setShedsByEmp] = useState<Record<number, string[]>>({});

  // Confirmed answers about an ABSENT winder's sheds (migration 264),
  // keyed `${absentEmpId}|${shed}`. A key is present ONLY once the
  // supervisor has actually picked — its presence IS the confirmation.
  // Anything not in here is left to the wage calculation's old inference,
  // so an untouched screen changes no money.
  const [coverByEmpShed, setCoverByEmpShed] =
    useState<Record<string, { outcome: 'covered' | 'wound_ahead'; coveredBy: number | null }>>({});

  // Did each shed actually run this shift (migration 275)? Keyed by shed
  // number. A shed is in here ONLY once someone ticked it — same contract
  // as coverByEmpShed above: presence IS the statement, absence leaves the
  // wage calculation inferring from weaver rows exactly as before.
  //
  // This exists because that inference has been wrong four times in a
  // fortnight (migrations 263, 265, 266, 269). A weaver who works mornings
  // keeps his shed on the night rows marked 'none', so "is any row absent?"
  // calls a shed empty while somebody is standing at it. One tick here
  // settles it and no amount of stale rows can argue.
  const [shedRunByShed, setShedRunByShed] = useState<Record<string, boolean>>({});

  // Holiday state for the selected date + shift.
  const [isHoliday, setIsHoliday] = useState<boolean>(false);
  const [holidayReason, setHolidayReason] = useState<NonWorkingReason>('national_holiday');
  const [holidayRemark, setHolidayRemark] = useState<string>('');
  const [holidayModalOpen, setHolidayModalOpen] = useState<boolean>(false);

  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [offlineMsg, setOfflineMsg] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState<number>(0);

  // Track pending offline saves so we can show the count on the page. Also
  // refresh when the OfflineSync flush event fires.
  useEffect(() => {
    setPendingCount(queueCount());
    function refresh(): void {
      setPendingCount(queueCount());
    }
    window.addEventListener('ppk:queue-changed', refresh);
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener('ppk:queue-changed', refresh);
      window.removeEventListener('online', refresh);
    };
  }, []);

  // Edit-window gate (CORR-A4). dayMarkedAt is null for a day that has
  // not been marked yet — such a day is always freely editable.
  const [userRole, setUserRole] = useState<EditorRole | null>(null);
  const [dayMarkedAt, setDayMarkedAt] = useState<string | null>(null);

  // Load the current user's app role once (drives the edit window).
  useEffect(() => {
    let active = true;
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data: me } = await supabase
        .from('app_user')
        .select('role')
        .eq('id', user.id)
        .maybeSingle();
      if (!active) return;
      const r = (me as { role: string } | null)?.role;
      if (r) setUserRole(r as EditorRole);
    })();
    return () => {
      active = false;
    };
  }, [supabase]);

  // Load the active employee list once. Employees with attendance_required
  // = false (e.g. salaried staff) are excluded entirely — they still appear
  // on wages but not on this screen. attendance_required was added in
  // migration 030; the `as never` keeps tsc happy until typegen is re-run.
  useEffect(() => {
    let active = true;
    (async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error: err } = await (supabase as any)
        .from('employee')
        .select('id, code, full_name, role, default_shift, attendance_required, default_sheds, status')
        .order('full_name');
      if (!active) return;
      if (err) {
        setError(err.message);
        setLoading(false);
        return;
      }
      // Normalise default_sheds to a string[] (Postgres returns null for
      // legacy rows missing the column; we want an empty list everywhere).
      type RawEmp = Omit<Employee, 'default_sheds'> & { default_sheds: unknown };
      const all = ((data ?? []) as RawEmp[]).map((e): Employee => ({
        ...e,
        default_sheds: Array.isArray(e.default_sheds)
          ? e.default_sheds.filter((s): s is string => typeof s === 'string')
          : [],
      }));
      // attendance_required defaults to true; only hide ones explicitly false.
      setAllEmployees(all.filter((e) => e.attendance_required !== false));
    })();
    return () => {
      active = false;
    };
  }, [supabase]);

  // Load the attendance day + entries whenever date / shift / employees change.
  const loadDay = useCallback(async () => {
    if (employees.length === 0) return;
    setLoading(true);
    setError(null);
    setSavedMsg(null);
    setDayMarkedAt(null);

    const { data: day, error: dayErr } = await supabase
      .from('attendance_day')
      .select('id, is_working, reason, remark, marked_at')
      .eq('attendance_date', markDate)
      .eq('shift', shift)
      .maybeSingle();

    if (dayErr) {
      setError(dayErr.message);
      setLoading(false);
      return;
    }

    if (day && day.is_working === false) {
      setIsHoliday(true);
      setHolidayReason((day.reason ?? 'national_holiday') as NonWorkingReason);
      setHolidayRemark(day.remark ?? '');
      setStatusByEmp({});
      setLoading(false);
      return;
    }

    setIsHoliday(false);
    setHolidayRemark('');
    setDayMarkedAt(day?.marked_at ?? null);

    type EntryRow = {
      employee_id: number;
      status: AttendanceStatus;
      actual_in_time: string | null;
      actual_out_time: string | null;
      shed_no: string | null;
      shed_nos: string[] | null;
    };
    let entries: EntryRow[] = [];
    if (day) {
      const { data: ent, error: entErr } = await supabase
        .from('attendance_entry')
        .select('employee_id, status, actual_in_time, actual_out_time, shed_no, shed_nos')
        .eq('attendance_day_id', day.id)
        // One shift cannot hold more rows than the mill has employees, so
        // this can never truncate. The explicit cap says that out loud and
        // satisfies scripts/check-large-table-reads.mjs.
        .limit(500);
      if (entErr) {
        setError(entErr.message);
        setLoading(false);
        return;
      }
      // actual_in_time / actual_out_time were added in migration 029 after
      // the last database.types regen — cast through unknown until typegen
      // is re-run.
      entries = (ent ?? []) as unknown as EntryRow[];
    }
    setDayEmpKey(Array.from(new Set(entries.map((e) => Number(e.employee_id)))).sort((a, b) => a - b).join(','));

    // Cover answers already confirmed for this shift.
    const nextCover: Record<string, { outcome: 'covered' | 'wound_ahead'; coveredBy: number | null }> = {};
    if (day) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: cov } = await (supabase as any)
        .from('winder_cover')
        .select('absent_employee_id, shed_no, outcome, covered_by_employee_id')
        .eq('attendance_day_id', day.id);
      for (const c of ((cov ?? []) as unknown as Array<{
        absent_employee_id: number; shed_no: string;
        outcome: 'covered' | 'wound_ahead'; covered_by_employee_id: number | null;
      }>)) {
        nextCover[`${c.absent_employee_id}|${c.shed_no}`] = {
          outcome: c.outcome,
          coveredBy: c.covered_by_employee_id,
        };
      }
    }
    setCoverByEmpShed(nextCover);

    // Shed running/closed already stated for this shift (migration 275).
    const nextShedRun: Record<string, boolean> = {};
    if (day) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: ssr } = await (supabase as any)
        .from('shed_shift_status')
        .select('shed_no, is_running')
        .eq('attendance_day_id', day.id);
      for (const s of ((ssr ?? []) as unknown as Array<{
        shed_no: string; is_running: boolean;
      }>)) {
        nextShedRun[s.shed_no] = s.is_running === true;
      }
    }
    setShedRunByShed(nextShedRun);

    // Does the OTHER shift of this date exist at all?
    {
      const other = shift === 'morning' ? 'night' : 'morning';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: otherDay } = await (supabase as any)
        .from('attendance_day')
        .select('id')
        .eq('attendance_date', markDate)
        .eq('shift', other)
        .maybeSingle();
      // Only warn about days already past — tonight has not happened yet.
      const todayStr = new Date().toLocaleDateString('en-CA');
      setOtherShiftMissing(!otherDay && markDate < todayStr);
    }

    const statusMap = new Map<number, AttendanceStatus>();
    const inMap = new Map<number, string | null>();
    const outMap = new Map<number, string | null>();
    const shedMap = new Map<number, string | null>();
    const shedsMap = new Map<number, string[]>();
    for (const e of entries) {
      statusMap.set(e.employee_id, e.status);
      inMap.set(e.employee_id, e.actual_in_time);
      outMap.set(e.employee_id, e.actual_out_time);
      shedMap.set(e.employee_id, e.shed_no);
      const arr = Array.isArray(e.shed_nos) ? e.shed_nos.filter((s): s is string => typeof s === 'string') : [];
      if (arr.length > 0) {
        shedsMap.set(e.employee_id, arr);
      } else if (e.shed_no) {
        shedsMap.set(e.employee_id, [e.shed_no]);
      }
    }

    // Cross-shift default: when marking Night, anyone already saved as
    // 'present' on today's Morning shift should pre-default to 'none' on
    // Night (they already worked the day). The supervisor can still flip
    // them back if a weaver pulls a double shift.
    const morningPresent = new Set<number>();
    if (shift === 'night') {
      const { data: mDay } = await supabase
        .from('attendance_day')
        .select('id')
        .eq('attendance_date', markDate)
        .eq('shift', 'morning')
        .maybeSingle();
      if (mDay) {
        const { data: mEnt } = await supabase
          .from('attendance_entry')
          .select('employee_id, status')
          .eq('attendance_day_id', (mDay as { id: number }).id)
          .eq('status', 'present')
          // Bounded by headcount — see the note on the query above.
          .limit(500);
        for (const row of (mEnt ?? []) as { employee_id: number }[]) {
          morningPresent.add(row.employee_id);
        }
      }
    }

    // Fresh / unmarked employees start on 'present', except:
    //   - their default_shift doesn't match the picked shift  -> 'none'
    //   - on Night and they were Present in today's Morning   -> 'none'
    const nextStatus: Record<number, AttendanceStatus> = {};
    const nextIn: Record<number, string | null> = {};
    const nextOut: Record<number, string | null> = {};
    const nextShed: Record<number, string | null> = {};
    const nextSheds: Record<number, string[]> = {};
    for (const emp of employees) {
      const stored = statusMap.get(emp.id);
      if (stored !== undefined) {
        nextStatus[emp.id] = stored;
      } else if (shift === 'night' && morningPresent.has(emp.id)) {
        nextStatus[emp.id] = 'none' as AttendanceStatus;
      } else {
        nextStatus[emp.id] = defaultStatusFor(emp, shift);
      }
      nextIn[emp.id] = inMap.get(emp.id) ?? null;
      nextOut[emp.id] = outMap.get(emp.id) ?? null;
      // No saved attendance entry for this employee on this shift?
      // Fall back to the employee's default_sheds so the supervisor
      // doesn't have to re-tick the same coverage every shift.
      const savedSheds = shedsMap.get(emp.id);
      if (savedSheds !== undefined) {
        nextShed[emp.id] = shedMap.get(emp.id) ?? null;
        nextSheds[emp.id] = savedSheds;
      } else if (emp.default_sheds.length > 0) {
        nextSheds[emp.id] = [...emp.default_sheds];
        nextShed[emp.id] = emp.default_sheds[0] ?? null;
      } else {
        nextShed[emp.id] = shedMap.get(emp.id) ?? null;
        nextSheds[emp.id] = [];
      }
    }
    setStatusByEmp(nextStatus);
    setInTimeByEmp(nextIn);
    setOutTimeByEmp(nextOut);
    setShedByEmp(nextShed);
    setShedsByEmp(nextSheds);
    setLoading(false);
  }, [supabase, employees, markDate, shift]);

  useEffect(() => {
    void loadDay();
  }, [loadDay]);

  // Only show employees whose default_shift matches the picked shift.
  // 'morning' -> Morning screen only, 'night' -> Night screen only,
  // 'either' or null -> shown on both shifts. This keeps the supervisor's
  // list focused on the people who actually work that shift.
  const inThisShift = useCallback(
    (e: Employee): boolean => {
      const ds = e.default_shift;
      return !ds || ds === 'either' || ds === shift;
    },
    [shift],
  );

  const roles = Array.from(
    new Set(employees.filter(inThisShift).map((e) => e.role)),
  ).sort();
  const visible = employees.filter(
    (e) => inThisShift(e) && (roleFilter === 'all' || e.role === roleFilter),
  );

  // Sheds claimed by other workers on this (date, shift) that BLOCK the
  // current worker from picking the same shed. The rule is role-aware:
  //
  //   - Weaver  (selfRole = 'weaver') -> blocked only by OTHER WEAVERS.
  //     One weaver per shed/shift is enforced. Winders / fitters may also
  //     be in that shed (they cover the weaver's loom or service it), so
  //     winder / fitter picks are NOT counted as taken for a weaver.
  //
  //   - Winder / Fitter -> nothing is taken. Both roles cover multiple
  //     sheds in the same shift and freely share with each other and with
  //     weavers.
  //
  //   - Other roles -> fall back to weaver-style exclusion against other
  //     weavers, in case a future role gets a single-shed picker.
  //
  // A blocking weaver must be BOTH rostered on this shift AND in a worked
  // status. Neither test is enough alone: the first stops a night weaver
  // claiming a shed on the morning screen, the second stops a weaver who
  // did not turn up claiming one on their own shift.
  //
  // The current employee's own picks are never counted (so their own
  // selection stays visible in their dropdown).
  const shedsTakenByOthers = useCallback(
    (selfId: number, selfRole: string): Set<string> => {
      const taken = new Set<string>();
      // Winders and fitters can share any shed — nobody blocks them.
      if (selfRole === 'winder' || selfRole === 'fitter') return taken;
      // For weavers (and other single-shed roles), only OTHER WEAVERS
      // block. Winder / fitter picks never block.
      for (const e of employees) {
        if (e.id === selfId) continue;
        if (e.role.toLowerCase() !== 'weaver') continue;
        // Only weavers actually rostered on THIS shift can block a shed.
        // Without this check, a night-shift weaver's default shed (pre-filled
        // from employee.default_sheds so supervisors don't re-tick it every
        // shift) would falsely "claim" that shed on the Morning screen too,
        // even though that weaver never appears there.
        if (!inThisShift(e)) continue;
        // ...and only weavers who actually WORKED it. A weaver marked
        // Absent or None is not at a loom, so they cannot be holding a
        // shed against anyone.
        //
        // Without this, a weaver's default shed (pre-filled from
        // employee.default_sheds so nobody re-ticks it every shift) kept
        // reserving that shed on a shift they never worked — VIJI marked
        // None still holding Shed 2, so the weaver who actually wove Shed 2
        // could not be given it. The supervisor's only ways out were to
        // leave it blank, which reads downstream as "no weaver ran this
        // shed" and docks a winder, or to pick a different shed and
        // misattribute the cloth. PPK spotted it on 2026-09-04: "viji and
        // ashok is none but shed is selected".
        //
        // The shed stays visible on an Absent / None row on purpose — it
        // records which shed lost its weaver — it simply stops blocking.
        if (!WORKED_STATUSES.has(statusByEmp[e.id] ?? 'present')) continue;
        const shed = shedByEmp[e.id];
        if (shed) taken.add(shed);
      }
      return taken;
    },
    [employees, shedByEmp, statusByEmp, inThisShift],
  );

  /** Sheds the supervisor has said RAN this shift, or null when nobody has
   *  said anything either way.
   *
   *  null and "none of them" are different answers and must not collapse:
   *  an untouched grid means no statement has been made, so the weaver
   *  picker offers every shed exactly as it always did. Only once someone
   *  has ticked does the picker narrow. Same rule the wage calculation
   *  uses on the same data (migration 275) — a missing row defers to the
   *  old inference rather than asserting a closure. */
  const ranSheds = useMemo<Set<string> | null>(() => {
    const stated = SHEDS.filter((s) => shedRunByShed[s] !== undefined);
    if (stated.length === 0) return null;
    return new Set(stated.filter((s) => shedRunByShed[s] === true));
  }, [shedRunByShed],
  );

  function setStatus(empId: number, status: AttendanceStatus): void {
    setStatusByEmp((prev) => ({ ...prev, [empId]: status }));
    // Clear in/out times when the status no longer requires them.
    if (!TIME_STATUSES.has(status)) {
      setInTimeByEmp((prev) => ({ ...prev, [empId]: null }));
      setOutTimeByEmp((prev) => ({ ...prev, [empId]: null }));
    }
    // Shed selection is preserved across status changes — for absent / none
    // we still want to know which shed lost coverage so the running-shed
    // report stays accurate.
    setSavedMsg(null);
  }

  function setShed(empId: number, value: string): void {
    setShedByEmp((prev) => ({ ...prev, [empId]: value || null }));
    setShedsByEmp((prev) => ({ ...prev, [empId]: value ? [value] : [] }));
    setSavedMsg(null);
  }

  function toggleWinderShed(empId: number, shed: string): void {
    setShedsByEmp((prev) => {
      const cur = prev[empId] ?? [];
      const next = cur.includes(shed) ? cur.filter((s) => s !== shed) : [...cur, shed].sort();
      // Keep shed_no in sync with the first selected for backward compat.
      const first = next[0] ?? null;
      setShedByEmp((p) => ({ ...p, [empId]: first }));
      return { ...prev, [empId]: next };
    });
    setSavedMsg(null);
  }

  /** Winders who could have covered a shed this shift: on the floor, and
   *  not the absent woman herself. `none` cannot cover — it means she was
   *  not scheduled at all. */
  function availableCoverers(absentEmpId: number): Employee[] {
    return employees.filter((e) => {
      if (e.id === absentEmpId) return false;
      if (e.role.toLowerCase() !== 'winder') return false;
      const st = statusByEmp[e.id] ?? 'present';
      return st !== 'absent' && st !== 'none';
    });
  }

  /** What the wage calculation WOULD assume if nobody answers: the first
   *  present winder holding this shed. Shown pre-selected so the common
   *  case is one tap, but nothing is recorded until it IS tapped. */
  function guessedCoverer(absentEmpId: number, shed: string): number | null {
    for (const e of availableCoverers(absentEmpId)) {
      if ((shedsByEmp[e.id] ?? []).includes(shed)) return e.id;
    }
    return null;
  }

  /** Record the supervisor's answer for one absent winder's shed. */
  function setCover(absentEmpId: number, shed: string, value: string): void {
    const key = `${absentEmpId}|${shed}`;
    setCoverByEmpShed((prev) => {
      const next = { ...prev };
      if (value === '') {
        // Back to unanswered — the wage falls through to the old guess.
        delete next[key];
      } else if (value === 'wound_ahead') {
        next[key] = { outcome: 'wound_ahead', coveredBy: null };
      } else {
        next[key] = { outcome: 'covered', coveredBy: Number(value) };
      }
      return next;
    });
    setSavedMsg(null);
  }

  function setInTime(empId: number, value: string): void {
    setInTimeByEmp((prev) => ({ ...prev, [empId]: value || null }));
    setSavedMsg(null);
  }
  function setOutTime(empId: number, value: string): void {
    setOutTimeByEmp((prev) => ({ ...prev, [empId]: value || null }));
    setSavedMsg(null);
  }

  function markAllPresent(): void {
    setStatusByEmp((prev) => {
      const next = { ...prev };
      // Only flip employees who are actually scheduled this shift to present;
      // leave 'none' (off-shift) alone so the supervisor doesn't have to
      // re-mark them every time. Compare to 'present' (which is in the
      // generated enum) rather than 'none' (added in migration 029 — not in
      // database.types.ts until regen).
      for (const e of visible) {
        if (defaultStatusFor(e, shift) === 'present') next[e.id] = 'present';
      }
      return next;
    });
    setSavedMsg(null);
  }

  async function ensureDay(isWorking: boolean): Promise<number | null> {
    const { data: { user } } = await supabase.auth.getUser();
    const { data, error: err } = await supabase
      .from('attendance_day')
      .upsert(
        {
          attendance_date: markDate,
          shift,
          is_working: isWorking,
          reason: isWorking ? null : holidayReason,
          remark: isWorking ? null : holidayRemark.trim() || null,
          marked_by: user?.id ?? null,
          marked_at: new Date().toISOString(),
        },
        { onConflict: 'attendance_date,shift' },
      )
      .select('id')
      .single();
    if (err) {
      setError(err.message);
      return null;
    }
    return data.id;
  }

  // CORR-A7: if the browser is offline or Supabase fails, stash the payload
  // in localStorage. OfflineSync will replay it when the network returns.
  function stashOffline(reason: string): void {
    const entries = employees.map((emp) => {
      const status = statusByEmp[emp.id] ?? 'present';
      const wantsTime = TIME_STATUSES.has(status);
      const worked = WORKED_STATUSES.has(status);
      const role = emp.role.toLowerCase();
      const isWeaver = role === 'weaver';
      const isWinder = role === 'winder';
      const isFitter = role === 'fitter';
      // Save shed picks for every status (present, absent, none, ...) so
      // the running-shed report can detect which shed lost coverage.
      // `worked` still gates time fields above but no longer gates sheds.
      void worked;
      const sheds = (isWeaver || isWinder || isFitter) ? (shedsByEmp[emp.id] ?? []) : [];
      const firstShed = sheds[0] ?? null;
      return {
        employee_id: String(emp.id),
        status,
        day_weight: 1,
        actual_in_time: wantsTime ? (inTimeByEmp[emp.id] ?? null) : null,
        actual_out_time: wantsTime ? (outTimeByEmp[emp.id] ?? null) : null,
        shed_no: firstShed,
        shed_nos: sheds.length > 0 ? sheds : null,
      };
    });
    enqueueOffline({
      mark_date: markDate,
      shift,
      entries,
    });
    setPendingCount(queueCount());
    setOfflineMsg(
      `Saved on this device — ${entries.length} employees will sync when the connection returns. (${reason})`,
    );
    window.dispatchEvent(new Event('ppk:queue-changed'));
  }

  async function handleSaveAttendance(): Promise<void> {
    setError(null);
    setSavedMsg(null);
    setOfflineMsg(null);
    if (saveBlocked) {
      setError(editGate.reason);
      return;
    }

    // Shed-coverage check — every configured shed should have a working
    // weaver this shift. Any shed whose only assigned weaver(s) are NOT in
    // a worked status (Absent / None / etc.) or whose row is empty are
    // shown as "closed/off — no weaver" so the supervisor knows the loom
    // is intentionally idle today. The supervisor can confirm and save.
    const weaverShedsCovered = new Set<string>();
    for (const emp of employees) {
      if (emp.role.toLowerCase() !== 'weaver') continue;
      const status = statusByEmp[emp.id] ?? 'present';
      if (!WORKED_STATUSES.has(status)) continue;
      const shed = shedByEmp[emp.id];
      if (shed) weaverShedsCovered.add(shed);
    }
    const closedSheds = SHEDS.filter((s) => !weaverShedsCovered.has(s));

    if (closedSheds.length > 0) {
      const lines = closedSheds.map(
        (s) => `Shed ${s} is closed/off - no weaver.`,
      );
      const ok = (await appConfirm(
        `${shift === 'morning' ? 'Morning' : 'Night'} shift:\n\n` +
        lines.join('\n') +
        '\n\nSave anyway?',
      ));
      if (!ok) {
        return;
      }
    }

    setSaving(true);

    // Hard-offline path — don't even attempt the network call.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      stashOffline('phone is offline');
      setSaving(false);
      return;
    }

    try {
      const dayId = await ensureDay(true);
      if (dayId == null) {
        // ensureDay already surfaced the error. If it was a network problem
        // the user can retry; we don't auto-queue here because we have no
        // day_id yet.
        setSaving(false);
        return;
      }

      const { data: { user } } = await supabase.auth.getUser();
      const rows = employees.map((emp) => {
        const status = statusByEmp[emp.id] ?? 'present';
        const wantsTime = TIME_STATUSES.has(status);
        const role = emp.role.toLowerCase();
        const isWeaver = role === 'weaver';
        const isWinder = role === 'winder';
      const isFitter = role === 'fitter';
        // Save the shed picks for every status (present, absent, none, ...)
        // so the running-shed report and winder weaver-absent deduction can
        // attribute the lost coverage. The `worked` gate previously dropped
        // sheds on absent/none — leaving shed_no NULL in the DB.
        const sheds = (isWeaver || isWinder || isFitter) ? (shedsByEmp[emp.id] ?? []) : [];
        const firstShed = sheds[0] ?? null;
        return {
          attendance_day_id: dayId,
          employee_id: emp.id,
          status,
          actual_in_time: wantsTime ? (inTimeByEmp[emp.id] ?? null) : null,
          actual_out_time: wantsTime ? (outTimeByEmp[emp.id] ?? null) : null,
          shed_no: firstShed,
          shed_nos: sheds.length > 0 ? sheds : null,
          sync_source: 'online',
          marked_by: user?.id ?? null,
          marked_at: new Date().toISOString(),
        };
      });

      const { error: err } = await supabase
        .from('attendance_entry')
        .upsert(rows as never, { onConflict: 'attendance_day_id,employee_id' });

      setSaving(false);
      if (err) {
        setError(err.message);
        return;
      }

      // Cover answers for absent winders (migration 264). Only rows the
      // supervisor actually picked are written — an untouched prompt
      // stores nothing, so the wage calculation keeps inferring as before.
      //
      // Not carried on the offline path: a cover answer is a judgement,
      // not a reading, and re-asking beats replaying a stale guess.
      const coverRows = Object.entries(coverByEmpShed)
        .map(([key, v]) => {
          const [idPart, shedPart] = key.split('|');
          return { empId: Number(idPart ?? ''), shed: shedPart ?? '', v };
        })
        .filter((r) => r.shed !== '' && Number.isFinite(r.empId)
          && (statusByEmp[r.empId] ?? '') === 'absent')
        .map((r) => ({
          attendance_day_id: dayId,
          absent_employee_id: r.empId,
          shed_no: r.shed,
          outcome: r.v.outcome,
          covered_by_employee_id: r.v.coveredBy,
          updated_by: user?.id ?? null,
        }));

      if (coverRows.length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error: covErr } = await (supabase as any)
          .from('winder_cover')
          .upsert(coverRows as never, {
            onConflict: 'attendance_day_id,absent_employee_id,shed_no',
          });
        if (covErr) { setError(covErr.message); return; }
      }

      // Drop answers that were cleared, or whose winder is no longer
      // marked absent — otherwise a correction would leave the old answer
      // behind, still overriding the wage.
      const keep = new Set(coverRows.map((r) => `${r.absent_employee_id}|${r.shed_no}`));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: existing } = await (supabase as any)
        .from('winder_cover')
        .select('id, absent_employee_id, shed_no')
        .eq('attendance_day_id', dayId);
      const stale = ((existing ?? []) as unknown as Array<{
        id: number; absent_employee_id: number; shed_no: string;
      }>).filter((c) => !keep.has(`${c.absent_employee_id}|${c.shed_no}`)).map((c) => c.id);
      if (stale.length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase as any).from('winder_cover').delete().in('id', stale);
      }

      // Shed running/closed, where the supervisor said so (migration 275).
      // Written for every shed ticked either way; sheds left untouched are
      // deleted rather than defaulted, so "nobody said" stays distinct from
      // "somebody said it ran". Defaulting here would be the same mistake
      // as attendance_entry.shed_nos pre-filling from default_sheds — a
      // guess wearing the clothes of a fact.
      const shedRows = SHEDS
        .filter((s) => shedRunByShed[s] !== undefined)
        .map((s) => ({
          attendance_day_id: dayId,
          shed_no: s,
          is_running: shedRunByShed[s] === true,
          updated_by: user?.id ?? null,
        }));

      if (shedRows.length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { error: shedErr } = await (supabase as any)
          .from('shed_shift_status')
          .upsert(shedRows as never, { onConflict: 'attendance_day_id,shed_no' });
        if (shedErr) { setError(shedErr.message); return; }
      }

      // Widened to string: SHEDS is `as const`, so the inferred Set would be
      // of the literal union and could not be asked about a shed_no read
      // back from the database.
      const keepSheds = new Set<string>(shedRows.map((r) => r.shed_no));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: existingSheds } = await (supabase as any)
        .from('shed_shift_status')
        .select('id, shed_no')
        .eq('attendance_day_id', dayId);
      const staleSheds = ((existingSheds ?? []) as unknown as Array<{
        id: number; shed_no: string;
      }>).filter((s) => !keepSheds.has(s.shed_no)).map((s) => s.id);
      if (staleSheds.length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (supabase as any).from('shed_shift_status').delete().in('id', staleSheds);
      }

      setSavedMsg(`Saved attendance for ${rows.length} employees.`);

      // Never let the summary turn a successful save into the 'offline'
      // path below - it only reads what is already on screen.
      try {
        // Confirmation box: which weaver is on which shed this shift, so a
        // wrong shed pick is caught right after saving (PPK, 2026-10-06).
        const STATUS_NOTE: Partial<Record<AttendanceStatus, string>> = {
          half_day: ' (half day)', late: ' (late)', early_leave: ' (early leave)',
        };
        const shedLines = SHEDS.map((s) => {
          const names = employees
            .filter((emp) => emp.role.toLowerCase() === 'weaver')
            .filter((emp) => WORKED_STATUSES.has(statusByEmp[emp.id] ?? 'present'))
            .filter((emp) => (shedsByEmp[emp.id] ?? []).includes(s) || shedByEmp[emp.id] === s)
            .map((emp) => `${emp.full_name}${STATUS_NOTE[statusByEmp[emp.id] ?? 'present'] ?? ''}`);
          const ran = shedRunByShed[s];
          if (names.length > 0) return `Shed ${s}: ${names.join(', ')}`;
          return ran === false ? `Shed ${s}: closed` : `Shed ${s}: no weaver`;
        });
        await appAlert(
          shedLines.join('\n') +
          `\n\n${rows.length} employees saved.`,
          { title: `${shift === 'morning' ? 'Morning' : 'Night'} shift saved - ${formatDay(markDate)}` },
        );
      } catch { /* summary is optional */ }
    } catch {
      // Network-level failure (fetch threw). Treat as offline.
      stashOffline('network error');
      setSaving(false);
    }
  }

  async function handleClearHoliday(): Promise<void> {
    setError(null);
    setSavedMsg(null);
    setSaving(true);
    const dayId = await ensureDay(true);
    setSaving(false);
    if (dayId == null) return;
    setIsHoliday(false);
    await loadDay();
  }

  const summary = STATUSES.map((s) => ({
    ...s,
    count: visible.filter((e) => statusByEmp[e.id] === s.value).length,
  }));

  // Edit-window gate. A day not yet marked (dayMarkedAt == null) is freely
  // editable. Once marked: free < 24h, owner/manager-only 24-168h, locked
  // after 7 days.
  const editGate = canEdit({
    markedAt: dayMarkedAt ?? new Date().toISOString(),
    role: userRole ?? 'floor_operator',
  });
  const editingExisting = dayMarkedAt !== null;
  const saveBlocked = editingExisting && !editGate.allowed;

  return (
    <div>
      <PageHeader
        title="Mark Attendance"
        subtitle="Record who worked each shift. A new day starts everyone on Present — just change the exceptions."
        crumbs={[{ label: 'Attendance', href: '/app/attendance' }, { label: 'Mark' }]}
      />

      <div className="card p-4 space-y-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="label" htmlFor="mark-date">
              Date
            </label>
            <input
              id="mark-date"
              type="date"
              className="input"
              value={markDate}
              max={today()}
              onChange={(e) => setMarkDate(e.target.value)}
            />
          </div>
          <div>
            <span className="label">Shift</span>
            <div className="flex gap-2">
              {(['morning', 'night'] as ShiftCode[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setShift(s)}
                  className={
                    'capitalize min-h-[44px] ' +
                    (shift === s ? 'btn-primary' : 'btn-ghost')
                  }
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="label" htmlFor="role-filter">
              Role
            </label>
            <select
              id="role-filter"
              className="input capitalize"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
            >
              <option value="all">All roles</option>
              {roles.map((r) => (
                <option key={r} value={r} className="capitalize">
                  {r}
                </option>
              ))}
            </select>
          </div>
        </div>

        {otherShiftMissing && (
          <div className="rounded-md border-2 border-rose-300 bg-rose-50 p-3">
            <div className="text-sm font-semibold text-rose-900">
              The {shift === 'morning' ? 'night' : 'morning'} shift of this day
              was never recorded
            </div>
            <div className="mt-1 text-xs text-rose-800">
              A shift with no attendance is neither worked nor a holiday, so it
              drops out of the week and quietly changes wages. Switch to it and
              either mark attendance or set it as a holiday.
            </div>
            <button
              type="button"
              onClick={() => setShift(shift === 'morning' ? 'night' : 'morning')}
              className="mt-2 rounded-md border border-rose-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
            >
              Go to the {shift === 'morning' ? 'night' : 'morning'} shift &rarr;
            </button>
          </div>
        )}

        {/* Which sheds ran this shift (migration 275).
            Placed above the employee list because it is a fact about the
            shift, not about any one person — and because the winders' pay
            divides by it. Untouched leaves the old inference in charge, so
            there is no penalty for skipping it on a busy morning. */}
        <div className="rounded-md border border-line bg-cloud/40 p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <span className="text-sm font-semibold">Which sheds ran this shift?</span>
            <span className="text-[11px] text-ink-mute">
              Winder pay divides by shed-slots that ran. Leave blank to let the
              system work it out from the weavers.
            </span>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {SHEDS.map((s) => {
              const v = shedRunByShed[s];
              const set = (next: boolean | undefined): void => {
                setShedRunByShed((prev) => {
                  const copy = { ...prev };
                  if (next === undefined) delete copy[s];
                  else copy[s] = next;
                  return copy;
                });
              };
              return (
                <div key={s} className="rounded-md border border-line bg-white p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">Shed {s}</span>
                    {v !== undefined && (
                      <button
                        type="button"
                        onClick={() => set(undefined)}
                        className="text-[10px] text-ink-mute hover:text-ink underline"
                      >
                        clear
                      </button>
                    )}
                  </div>
                  <div className="mt-1.5 flex gap-1">
                    <button
                      type="button"
                      onClick={() => set(true)}
                      className={`flex-1 rounded px-2 py-1 text-[11px] font-semibold border ${
                        v === true
                          ? 'border-emerald-400 bg-emerald-50 text-emerald-800'
                          : 'border-line bg-white text-ink-soft hover:bg-cloud'
                      }`}
                    >
                      Ran
                    </button>
                    <button
                      type="button"
                      onClick={() => set(false)}
                      className={`flex-1 rounded px-2 py-1 text-[11px] font-semibold border ${
                        v === false
                          ? 'border-rose-400 bg-rose-50 text-rose-800'
                          : 'border-line bg-white text-ink-soft hover:bg-cloud'
                      }`}
                    >
                      Closed
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {error && <p className="text-sm text-err">{error}</p>}
        {savedMsg && (
          <p className="flex items-center gap-1.5 text-sm text-green-600">
            <CheckCircle2 className="h-4 w-4" />
            {savedMsg}
          </p>
        )}
        {offlineMsg && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{offlineMsg}</span>
          </div>
        )}
        {pendingCount > 0 && !offlineMsg && (
          <p className="flex items-center gap-1.5 text-xs text-amber-700">
            <WifiOff className="h-3.5 w-3.5" />
            {pendingCount} pending save{pendingCount === 1 ? '' : 's'} waiting to sync.
          </p>
        )}

        {loading ? (
          <div className="flex items-center gap-2 py-8 text-ink-mute">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading employees...
          </div>
        ) : isHoliday ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-3">
            <div className="flex items-center gap-2 font-semibold text-amber-800">
              <CalendarOff className="h-5 w-5" />
              This {shift} shift is marked as a holiday.
            </div>
            <p className="text-sm text-amber-700">
              Reason: {HOLIDAY_REASONS.find((r) => r.value === holidayReason)?.label}
              {holidayRemark ? ` — ${holidayRemark}` : ''}
            </p>
            <button
              type="button"
              className="btn-ghost flex items-center gap-1.5 min-h-[44px]"
              onClick={handleClearHoliday}
              disabled={saving}
            >
              <Undo2 className="h-4 w-4" />
              This was not a holiday — mark attendance instead
            </button>
          </div>
        ) : (
          <>
            {/* Edit-window banner (CORR-A4) */}
            {editingExisting && editGate.window !== 'free' && (
              <div
                className={
                  'flex items-start gap-2 rounded-lg border p-3 text-sm ' +
                  (editGate.allowed
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : 'border-rose-200 bg-rose-50 text-rose-800')
                }
              >
                <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{editGate.reason}</span>
              </div>
            )}

            {/* Summary chips */}
            <div className="flex flex-wrap gap-2 text-xs">
              {summary.map((s) => (
                <span
                  key={s.value}
                  className="rounded-full bg-slate-100 px-2.5 py-1 font-medium text-ink-soft"
                >
                  {s.label}: <span className="num">{s.count}</span>
                </span>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                className="btn-ghost min-h-[44px]"
                onClick={markAllPresent}
              >
                Mark all present
              </button>
              <button
                type="button"
                className="btn-ghost flex items-center gap-1.5 min-h-[44px]"
                onClick={() => setHolidayModalOpen(true)}
                disabled={saving}
              >
                <CalendarOff className="h-4 w-4" />
                Mark day as holiday
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line/60 text-left text-ink-mute">
                    <th className="py-2 pr-3">Employee</th>
                    <th className="py-2 pr-3">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.length === 0 && (
                    <tr>
                      <td colSpan={2} className="py-6 text-center text-ink-soft">
                        No employees for this role.
                      </td>
                    </tr>
                  )}
                  {visible.map((emp) => {
                    const empStatus = statusByEmp[emp.id] ?? 'present';
                    const showTimes = TIME_STATUSES.has(empStatus);
                    // Shed matters for weavers (wage allocation against loom
                    // production) and winders (multi-shed coverage drives the
                    // weekly winder pro-rate via migration 038).
                    const empRole = emp.role.toLowerCase();
                    const isWeaver = empRole === 'weaver';
                    const isWinder = empRole === 'winder';
                    const isFitter = empRole === 'fitter';
                    // Shed picker is now visible for ALL statuses (including
                    // absent / none) so the supervisor can flag which shed
                    // lost coverage. Only required (i.e. error-flagged) when
                    // the employee actually worked.
                    const showShed = isWeaver;
                    // Fitter uses the same multi-shed pill picker as winder
                    // (both cover several sheds in a shift and share with
                    // each other - they don't block each other's picks).
                    const showWinderSheds = isWinder || isFitter;
                    const winderShedsPicked = shedsByEmp[emp.id] ?? [];
                    const empWorked = WORKED_STATUSES.has(empStatus);
                    const shedMissing = showShed && empWorked && !shedByEmp[emp.id];
                    const winderShedMissing = showWinderSheds && empWorked && winderShedsPicked.length === 0;
                    const takenForEmp = (isWeaver || isWinder || isFitter) ? shedsTakenByOthers(emp.id, empRole) : new Set<string>();
                    return (
                      <tr key={emp.id} className="border-b border-line/60">
                        <td className="py-2 pr-3">
                          <div className="font-medium">{emp.full_name}</div>
                          <div className="text-xs text-ink-mute capitalize">
                            {emp.code} &middot; {emp.role}
                          </div>
                        </td>
                        <td className="py-2 pr-3">
                          <div className="flex flex-wrap gap-1.5">
                            {STATUSES.map((s) => {
                              const active = empStatus === s.value;
                              return (
                                <button
                                  key={s.value}
                                  type="button"
                                  onClick={() => setStatus(emp.id, s.value)}
                                  className={
                                    'min-h-[44px] rounded-md border border-line px-3 text-xs font-semibold transition ' +
                                    (active ? s.on + ' border-transparent' : 'bg-white ' + s.off)
                                  }
                                >
                                  {s.label}
                                </button>
                              );
                            })}
                          </div>

                          {showWinderSheds && (
                            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-mute">
                              <span>Sheds covered</span>
                              {SHEDS.map((s) => {
                                const active = winderShedsPicked.includes(s);
                                const taken = takenForEmp.has(s) && !active;
                                return (
                                  <button
                                    key={s}
                                    type="button"
                                    onClick={() => toggleWinderShed(emp.id, s)}
                                    disabled={taken}
                                    title={taken ? 'Already claimed by another worker this shift' : undefined}
                                    className={
                                      'min-h-[36px] rounded-full border px-3 text-xs font-semibold transition ' +
                                      (active
                                        ? 'border-transparent bg-indigo-600 text-white'
                                        : taken
                                          ? 'border-line bg-cloud/40 text-ink-mute opacity-40 cursor-not-allowed'
                                          : 'border-line bg-white text-ink-soft hover:bg-haze/60')
                                    }
                                  >
                                    Shed {s}
                                  </button>
                                );
                              })}
                              {winderShedMissing && (
                                <span className="text-[10px] text-rose-600">
                                  Pick at least one shed
                                </span>
                              )}
                            </div>
                          )}

                          {isWinder && empStatus === 'absent' && emp.default_sheds.length > 0 && (
                            <div className="mt-2 rounded-md border border-amber-200 bg-amber-50/60 p-2">
                              <div className="text-[11px] font-semibold text-amber-900">
                                Who wound her sheds this shift?
                              </div>
                              <div className="mt-0.5 text-[10px] text-amber-800">
                                Leave a line alone and the wage is worked out the old way.
                              </div>
                              {emp.default_sheds.map((shed) => {
                                const key = `${emp.id}|${shed}`;
                                const answer = coverByEmpShed[key];
                                const guess = guessedCoverer(emp.id, shed);
                                const value = answer
                                  ? (answer.outcome === 'wound_ahead' ? 'wound_ahead' : String(answer.coveredBy))
                                  : (guess !== null ? String(guess) : '');
                                return (
                                  <div key={shed} className="mt-1.5 flex flex-wrap items-center gap-2">
                                    <span className="w-14 text-xs text-ink-soft">Shed {shed}</span>
                                    <select
                                      className={
                                        'input h-9 min-w-[13rem] text-xs ' +
                                        (answer ? '' : 'text-ink-mute')
                                      }
                                      value={value}
                                      onChange={(e) => setCover(emp.id, shed, e.target.value)}
                                    >
                                      <option value="">— not answered —</option>
                                      <option value="wound_ahead">She wound ahead (overtime)</option>
                                      {availableCoverers(emp.id).map((c) => (
                                        <option key={c.id} value={c.id}>{c.full_name}</option>
                                      ))}
                                    </select>
                                    {answer ? (
                                      <span className="text-[10px] font-semibold text-emerald-700">Confirmed</span>
                                    ) : (
                                      <span className="text-[10px] text-amber-800">
                                        {guess !== null ? 'Suggested — tap to confirm' : 'Not answered'}
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {showShed && (
                            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-mute">
                              <label className="flex items-center gap-1.5">
                                Shed
                                <select
                                  className={
                                    'input h-9 w-24 text-xs ' +
                                    (shedMissing
                                      ? 'border-rose-300 bg-rose-50 text-rose-700'
                                      : '')
                                  }
                                  value={shedByEmp[emp.id] ?? ''}
                                  onChange={(e) => setShed(emp.id, e.target.value)}
                                >
                                  <option value="">— pick —</option>
                                  {SHEDS.filter((s) => {
                                    // This employee's own current pick always
                                    // stays listed, whatever the rules below
                                    // say. Dropping it would silently change
                                    // a saved answer to blank.
                                    if (shedByEmp[emp.id] === s) return true;
                                    // Available = not claimed by any OTHER
                                    // employee (weaver or winder) on this
                                    // (date, shift).
                                    if (takenForEmp.has(s)) return false;
                                    // A shed that did not run has no cloth to
                                    // weave, so it is not on offer. Only once
                                    // the grid above has been filled in —
                                    // ranSheds is null while it is untouched.
                                    if (ranSheds && !ranSheds.has(s)) return false;
                                    return true;
                                  }).map((s) => (
                                    <option key={s} value={s}>
                                      Shed {s}
                                      {/* Kept only because it is already
                                          picked; flagged so the contradiction
                                          is visible rather than silent. */}
                                      {ranSheds && !ranSheds.has(s) ? ' (closed)' : ''}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              {shedMissing && (
                                <span className="text-[10px] text-rose-600">
                                  Required for wage allocation
                                </span>
                              )}
                              {/* Picked a shed, then that shed was marked
                                  closed above. Both cannot be true, and the
                                  wage calculation reads the grid — so say so
                                  here rather than let it be found later in a
                                  winder's pay. */}
                              {shedByEmp[emp.id] && ranSheds && !ranSheds.has(shedByEmp[emp.id]!) && (
                                <span className="text-[10px] text-amber-700">
                                  Shed {shedByEmp[emp.id]} is marked closed above
                                </span>
                              )}
                            </div>
                          )}

                          {showTimes && (
                            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-mute">
                              <label className="flex items-center gap-1.5">
                                In
                                <input
                                  type="time"
                                  className="input h-9 w-28 text-xs"
                                  value={inTimeByEmp[emp.id] ?? ''}
                                  onChange={(e) => setInTime(emp.id, e.target.value)}
                                />
                              </label>
                              <label className="flex items-center gap-1.5">
                                Out
                                <input
                                  type="time"
                                  className="input h-9 w-28 text-xs"
                                  value={outTimeByEmp[emp.id] ?? ''}
                                  onChange={(e) => setOutTime(emp.id, e.target.value)}
                                />
                              </label>
                              <span className="text-[10px] text-ink-mute">
                                {empStatus === 'late' && 'Actual arrival time'}
                                {empStatus === 'early_leave' && 'Actual leave time'}
                                {empStatus === 'half_day' && 'Half-shift in/out'}
                              </span>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex items-center gap-3 pt-1 sticky bottom-0 z-20 -mx-1 px-1 py-3 bg-paper/95 backdrop-blur border-t border-line/60 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:static md:mx-0 md:px-0 md:py-0 md:pb-0 md:bg-transparent md:backdrop-blur-none md:border-0">
              <button
                type="button"
                className="btn-primary flex items-center gap-1.5 min-h-[44px] px-6"
                onClick={handleSaveAttendance}
                disabled={saving || loading || saveBlocked}
              >
                {saving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                Save attendance
              </button>
              <span className="text-xs text-ink-mute">
                {saveBlocked
                  ? 'Editing is closed for this date and shift.'
                  : 'Saving again overwrites the earlier entry for this date and shift.'}
              </span>
            </div>
          </>
        )}
      </div>

      <HolidayModal
        open={holidayModalOpen}
        date={markDate}
        defaultShift={shift}
        onClose={() => setHolidayModalOpen(false)}
        onSaved={() => {
          setHolidayModalOpen(false);
          setSavedMsg('Day marked as a holiday.');
          void loadDay();
        }}
      />
    </div>
  );
}
