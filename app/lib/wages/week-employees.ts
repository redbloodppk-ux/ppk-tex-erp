/**
 * Who counts as being "in" a given wage week.
 *
 * Extracted from buildWeeklyWageData so the Weekly Wage Summary and the
 * wage entry form agree on the roster. It matters more than it looks: the
 * winder allocation moves money BETWEEN winders, so a screen that computes
 * it over a different set of winders gets a different answer for the same
 * person in the same week.
 *
 * THE RULE (migration 343)
 * Everyone active at the END of the week (employee_rate_history, falling
 * back to employee.status), PLUS anyone inactive who WORKED inside this
 * week (attendance other than absent/none) or whose wage entry covers it.
 * Salary and sheds are also taken as they stood at the end of the week.
 *
 * The second half is not tidiness. employee.status has no date, so marking
 * a leaver inactive used to erase her from every past week as well - and
 * with her, any wages still owed. PACHAIYAMAAL (EMP-0022) worked 22-23 Jul
 * 2026, was marked inactive, and silently vanished from the week she was
 * never settled for. Nothing on the page could have reminded PPK she was
 * owed anything. A leaver stays visible in the weeks she actually worked
 * and disappears from the weeks after, which is right.
 *
 * The clean fix is an employee.exit_date. That needs a backfill nobody has
 * the dates for, so this derives presence from activity instead.
 */
import { fetchAll } from '@/lib/supabase/fetch-all';

export interface WeekEmployeeRow {
  id: number;
  full_name: string;
  code: string;
  role: string;
  wage_alloc_basis: 'metres' | 'loom_shifts' | 'weekly';
  weekly_salary: number | string | null;
  default_sheds: string[] | null;
}

export const WEEK_EMPLOYEE_COLS =
  'id, full_name, code, role, wage_alloc_basis, weekly_salary, default_sheds';

/**
 * Load every employee who belongs to the week, sorted by name.
 *
 * @param supabase  A Supabase client (server or browser).
 * @param weekStart YYYY-MM-DD Monday.
 * @param weekEnd   YYYY-MM-DD Sunday.
 */
export async function loadWeekEmployees(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  weekStart: string,
  weekEnd: string,
): Promise<WeekEmployeeRow[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sbEmp = supabase as any;
  const [allRes, histRes, weekAttRes, weekWageRes] = await Promise.all([
    sbEmp.from('employee').select(`${WEEK_EMPLOYEE_COLS}, status`).order('full_name').limit(5000),
    // Salary / sheds / active as they stood at the END of this week
    // (migration 343). Changing an employee no longer rewrites old weeks.
    sbEmp.from('employee_rate_history')
      .select('employee_id, effective_from, weekly_salary, default_sheds, active')
      .lte('effective_from', weekEnd)
      .order('effective_from', { ascending: true })
      .limit(20000),
    fetchAll<{ employee_id: number; status: string }>((lo, hi) => sbEmp
      .from('attendance_entry')
      .select('id, employee_id, status, attendance_day:attendance_day_id!inner ( attendance_date )')
      .gte('attendance_day.attendance_date', weekStart)
      .lte('attendance_day.attendance_date', weekEnd)
      .order('id', { ascending: true })
      .range(lo, hi)),
    sbEmp
      .from('wage_entry')
      .select('employee_id, period_start, period_end, pay_date')
      .or(
        `and(pay_date.gte.${weekStart},pay_date.lte.${weekEnd}),` +
        `and(period_start.lte.${weekEnd},period_end.gte.${weekStart})`,
      ),
  ]);

  const all = (allRes?.data ?? []) as Array<WeekEmployeeRow & { status: string | null }>;
  const asOf = new Map<number, { weekly_salary: number | string | null; default_sheds: string[] | null; active: boolean }>();
  for (const h of (histRes?.data ?? []) as Array<{ employee_id: number; weekly_salary: number | string | null; default_sheds: string[] | null; active: boolean }>) {
    asOf.set(Number(h.employee_id), h); // ascending order: the last one wins
  }

  // A leaver still belongs to a week she actually WORKED in (present, late,
  // half day...) or that a wage entry covers. Absent-only rows do not count:
  // PACHAIYAMAAL left on 8-Dec-2026 and was only marked absent that week.
  const touchedIds = new Set<number>();
  for (const r of (weekAttRes?.rows ?? []) as Array<{ employee_id: number; status: string }>) {
    if (r.status !== 'absent' && r.status !== 'none') touchedIds.add(Number(r.employee_id));
  }
  for (const r of (weekWageRes?.data ?? []) as Array<{ employee_id: number; period_start: string | null; period_end: string | null; pay_date: string | null }>) {
    const covers = r.period_start && r.period_end
      ? r.period_start <= weekEnd && r.period_end >= weekStart
      : !!r.pay_date && r.pay_date >= weekStart && r.pay_date <= weekEnd;
    if (covers) touchedIds.add(Number(r.employee_id));
  }

  const out: WeekEmployeeRow[] = [];
  for (const e of all) {
    const h = asOf.get(Number(e.id));
    const active = h ? h.active : e.status === 'active';
    if (!active && !touchedIds.has(Number(e.id))) continue;
    const { status: _status, ...row } = e; // eslint-disable-line @typescript-eslint/no-unused-vars
    out.push(h ? { ...row, weekly_salary: h.weekly_salary, default_sheds: h.default_sheds } : row);
  }
  return out.sort((a, b) => (a.full_name ?? '').localeCompare(b.full_name ?? ''));
}
