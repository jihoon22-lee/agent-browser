//! Zero-dependency 5-field cron, fixed interval (`every`), and one-shot (`at`) schedule evaluator.
use super::store::invalid;
use crate::rpc::RpcError;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ScheduleTrigger {
    Every {
        minutes: u32,
    },
    Cron {
        expr: String,
        /// Offset from UTC in minutes (e.g. Asia/Seoul = +540).
        #[serde(default, alias = "tz_offset_minutes")]
        tz_offset_minutes: i32,
    },
    At {
        #[serde(alias = "at_ms")]
        at_ms: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CronExpr {
    minutes: [bool; 60],
    hours: [bool; 24],
    dom: [bool; 32],    // 1..=31
    months: [bool; 13], // 1..=12
    dow: [bool; 7],     // 0=Sun..=6=Sat
    dom_any: bool,
    dow_any: bool,
}

fn parse_field<const N: usize>(
    raw: &str,
    min: usize,
    max: usize,
    wrap_seven_to_zero: bool,
) -> Result<([bool; N], bool), RpcError> {
    let mut mask = [false; N];
    let trimmed = raw.trim();
    if trimmed == "*" {
        for slot in mask.iter_mut().take(max + 1).skip(min) {
            *slot = true;
        }
        return Ok((mask, true));
    }
    let upper_bound = if wrap_seven_to_zero { max + 1 } else { max };
    for part in trimmed.split(',') {
        let part = part.trim();
        if part.is_empty() {
            return Err(invalid("empty cron list item"));
        }
        let (range_part, step, has_step) = match part.split_once('/') {
            Some((lhs, rhs)) => {
                let s: usize = rhs
                    .parse()
                    .ok()
                    .filter(|v| *v >= 1 && *v <= upper_bound.max(1))
                    .ok_or_else(|| invalid(format!("invalid cron step: {rhs}")))?;
                (lhs, s, true)
            }
            None => (part, 1, false),
        };
        let (start, end) = if range_part == "*" {
            (min, max)
        } else if let Some((a, b)) = range_part.split_once('-') {
            let sa: usize = a
                .parse()
                .map_err(|_| invalid(format!("invalid cron range start: {a}")))?;
            let sb: usize = b
                .parse()
                .map_err(|_| invalid(format!("invalid cron range end: {b}")))?;
            if sa > sb {
                return Err(invalid(format!("cron range start > end: {range_part}")));
            }
            (sa, sb)
        } else {
            let single: usize = range_part
                .parse()
                .map_err(|_| invalid(format!("invalid cron number: {range_part}")))?;
            // Standard cron `N/S` means starting at N through max by step S.
            if has_step {
                (single, max)
            } else {
                (single, single)
            }
        };
        if start < min || end > upper_bound || start > end {
            return Err(invalid(format!(
                "cron value out of range {min}..={max}: {part}"
            )));
        }
        let mut cur = start;
        while cur <= end {
            let slot = if wrap_seven_to_zero && cur == 7 {
                0
            } else {
                cur
            };
            mask[slot] = true;
            cur = cur.saturating_add(step);
            if cur == usize::MAX {
                break;
            }
        }
    }
    Ok((mask, false))
}

fn max_days_in_month(month: usize) -> usize {
    match month {
        2 => 29,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn parse_cron(expr: &str) -> Result<CronExpr, RpcError> {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    if fields.len() != 5 {
        return Err(invalid(
            "cron expression must have 5 fields: minute hour day month weekday",
        ));
    }
    let (minutes, _) = parse_field::<60>(fields[0], 0, 59, false)?;
    let (hours, _) = parse_field::<24>(fields[1], 0, 23, false)?;
    let (dom, dom_any) = parse_field::<32>(fields[2], 1, 31, false)?;
    let (months, _) = parse_field::<13>(fields[3], 1, 12, false)?;
    let (dow, dow_any) = parse_field::<7>(fields[4], 0, 6, true)?;
    if !dom_any && dow_any {
        let possible = (1..=12).any(|m| months[m] && (1..=max_days_in_month(m)).any(|d| dom[d]));
        if !possible {
            return Err(invalid(
                "cron expression names a calendar date that never occurs (e.g. Feb 31)",
            ));
        }
    }
    Ok(CronExpr {
        minutes,
        hours,
        dom,
        months,
        dow,
        dom_any,
        dow_any,
    })
}

/// Converts days since 1970-01-01 into (year, month 1..=12, day 1..=31, weekday 0=Sun..=6=Sat).
/// Uses Howard Hinnant's civil-from-days algorithm.
fn civil_from_days(z: i64) -> (i32, usize, usize, usize) {
    let dow = ((z + 4).rem_euclid(7)) as usize;
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = (y + i64::from(m <= 2)) as i32;
    (year, m as usize, d as usize, dow)
}

impl CronExpr {
    fn day_matches(&self, day: i64) -> bool {
        let (_year, month, dom, dow) = civil_from_days(day);
        if !self.months[month] {
            return false;
        }
        match (self.dom_any, self.dow_any) {
            (true, true) => true,
            (false, true) => self.dom[dom],
            (true, false) => self.dow[dow],
            (false, false) => self.dom[dom] || self.dow[dow],
        }
    }
}

pub fn validate_trigger(trigger: &ScheduleTrigger) -> Result<(), RpcError> {
    match trigger {
        ScheduleTrigger::Every { minutes } => {
            if *minutes == 0 || *minutes > 60 * 24 * 30 {
                return Err(invalid("every.minutes must be between 1 and 43200"));
            }
            Ok(())
        }
        ScheduleTrigger::Cron {
            expr,
            tz_offset_minutes,
        } => {
            if !(-720..=840).contains(tz_offset_minutes) {
                return Err(invalid("tzOffsetMinutes must be within -720..=840"));
            }
            parse_cron(expr)?;
            Ok(())
        }
        ScheduleTrigger::At { at_ms } => {
            if *at_ms == 0 {
                return Err(invalid("atMs must be a positive timestamp"));
            }
            Ok(())
        }
    }
}

/// Computes the next UTC epoch millisecond strictly after `after_ms`.
/// Jumps day-by-day up to 8 years ahead so leap-year Feb 29 schedules resolve in microseconds.
pub fn next_due_ms(trigger: &ScheduleTrigger, after_ms: u64) -> Result<Option<u64>, RpcError> {
    validate_trigger(trigger)?;
    match trigger {
        ScheduleTrigger::Every { minutes } => {
            Ok(Some(after_ms.saturating_add(u64::from(*minutes) * 60_000)))
        }
        ScheduleTrigger::At { at_ms } => {
            if *at_ms > after_ms {
                Ok(Some(*at_ms))
            } else {
                Ok(None)
            }
        }
        ScheduleTrigger::Cron {
            expr,
            tz_offset_minutes,
        } => {
            let parsed = parse_cron(expr)?;
            let start_utc_min = (after_ms / 60_000) as i64 + 1;
            let offset = i64::from(*tz_offset_minutes);
            let start_local_min = start_utc_min + offset;
            let start_day = start_local_min.div_euclid(1440);
            let first_min_of_day = start_local_min.rem_euclid(1440) as usize;
            const MAX_SCAN_DAYS: i64 = 366 * 8;
            for day_delta in 0..MAX_SCAN_DAYS {
                let day = start_day + day_delta;
                if !parsed.day_matches(day) {
                    continue;
                }
                let min_start = if day_delta == 0 { first_min_of_day } else { 0 };
                let hour_start = min_start / 60;
                for hour in hour_start..24 {
                    if !parsed.hours[hour] {
                        continue;
                    }
                    let m_from = if hour == hour_start {
                        min_start % 60
                    } else {
                        0
                    };
                    for minute in m_from..60 {
                        if parsed.minutes[minute] {
                            let local_min = day * 1440 + (hour as i64) * 60 + (minute as i64);
                            let utc_min = local_min - offset;
                            if utc_min >= start_utc_min {
                                return Ok(Some((utc_min as u64) * 60_000));
                            }
                        }
                    }
                }
            }
            Ok(None)
        }
    }
}
