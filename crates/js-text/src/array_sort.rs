//! V8's `Array.prototype.sort` TimSort (`third_party/v8/builtins/array-sort.tq`,
//! pinned to V8 tag `13.6.233.17`).
//!
//! Callers with inconsistent comparators (such as overlapping bounding-box
//! reading order) depend on the exact sequence of comparisons, reversals and
//! merges that V8 produces; Rust's `sort_by` produces a different order and can
//! panic when a comparator violates strict weak ordering.

const MIN_GALLOP_WINS: isize = 7;

/// Normalizes a JS comparison callback return value the way V8's
/// `SortCompare` does: `NaN` becomes `+0.0`.
#[inline]
fn sort_compare<T>(a: &T, b: &T, compare: &impl Fn(&T, &T) -> f64) -> f64 {
    let result = compare(a, b);
    if result.is_nan() { 0.0 } else { result }
}

fn compute_min_run_length(mut n: usize) -> usize {
    let mut r = 0usize;
    while n >= 64 {
        r |= n & 1;
        n >>= 1;
    }
    n + r
}

fn count_and_make_run<T>(
    work: &mut [T],
    low: usize,
    high: usize,
    compare: &impl Fn(&T, &T) -> f64,
) -> usize {
    debug_assert!(low < high);
    let low_next = low + 1;
    if low_next == high {
        return 1;
    }
    let mut run_length = 2usize;
    let is_descending = sort_compare(&work[low_next], &work[low], compare) < 0.0;
    for i in (low_next + 1)..high {
        let order = sort_compare(&work[i], &work[i - 1], compare);
        if (is_descending && order >= 0.0) || (!is_descending && order < 0.0) {
            break;
        }
        run_length += 1;
    }
    if is_descending {
        work[low..low + run_length].reverse();
    }
    run_length
}

fn binary_insertion_sort<T: Copy>(
    work: &mut [T],
    low: usize,
    start_arg: usize,
    high: usize,
    compare: &impl Fn(&T, &T) -> f64,
) {
    let start = if low == start_arg {
        start_arg + 1
    } else {
        start_arg
    };
    for i in start..high {
        let pivot = work[i];
        let mut left = low;
        let mut right = i;
        while left < right {
            let mid = left + ((right - left) >> 1);
            if sort_compare(&pivot, &work[mid], compare) < 0.0 {
                right = mid;
            } else {
                left = mid + 1;
            }
        }
        work.copy_within(left..i, left + 1);
        work[left] = pivot;
    }
}

/// Finds the index into `slice[base..base + len]` where `key` should be
/// inserted after any elements equal to `key`, starting from `hint`.
fn gallop_right<T>(
    key: &T,
    slice: &[T],
    base: usize,
    len: usize,
    hint: usize,
    compare: &impl Fn(&T, &T) -> f64,
) -> usize {
    debug_assert!(len > 0 && hint < len);
    let mut ofs = 1usize;
    let mut last_ofs = 0usize;
    let (lo, mut hi): (isize, usize) = if sort_compare(key, &slice[base + hint], compare) < 0.0 {
        let max_ofs = hint + 1;
        while ofs < max_ofs && sort_compare(key, &slice[base + hint - ofs], compare) < 0.0 {
            last_ofs = ofs;
            ofs = (ofs << 1) + 1;
            if ofs <= last_ofs {
                ofs = max_ofs;
            }
        }
        if ofs > max_ofs {
            ofs = max_ofs;
        }
        (hint as isize - ofs as isize, hint - last_ofs)
    } else {
        let max_ofs = len - hint;
        while ofs < max_ofs && sort_compare(key, &slice[base + hint + ofs], compare) >= 0.0 {
            last_ofs = ofs;
            ofs = (ofs << 1) + 1;
            if ofs <= last_ofs {
                ofs = max_ofs;
            }
        }
        if ofs > max_ofs {
            ofs = max_ofs;
        }
        ((last_ofs + hint) as isize, ofs + hint)
    };

    let mut left = (lo + 1) as usize;
    while left < hi {
        let m = left + ((hi - left) >> 1);
        if sort_compare(key, &slice[base + m], compare) < 0.0 {
            hi = m;
        } else {
            left = m + 1;
        }
    }
    hi
}

/// Finds the index into `slice[base..base + len]` where `key` should be
/// inserted before any elements equal to `key`, starting from `hint`.
fn gallop_left<T>(
    key: &T,
    slice: &[T],
    base: usize,
    len: usize,
    hint: usize,
    compare: &impl Fn(&T, &T) -> f64,
) -> usize {
    debug_assert!(len > 0 && hint < len);
    let mut ofs = 1usize;
    let mut last_ofs = 0usize;
    let (lo, mut hi): (isize, usize) = if sort_compare(&slice[base + hint], key, compare) < 0.0 {
        let max_ofs = len - hint;
        while ofs < max_ofs && sort_compare(&slice[base + hint + ofs], key, compare) < 0.0 {
            last_ofs = ofs;
            ofs = (ofs << 1) + 1;
            if ofs <= last_ofs {
                ofs = max_ofs;
            }
        }
        if ofs > max_ofs {
            ofs = max_ofs;
        }
        ((last_ofs + hint) as isize, ofs + hint)
    } else {
        let max_ofs = hint + 1;
        while ofs < max_ofs && sort_compare(&slice[base + hint - ofs], key, compare) >= 0.0 {
            last_ofs = ofs;
            ofs = (ofs << 1) + 1;
            if ofs <= last_ofs {
                ofs = max_ofs;
            }
        }
        if ofs > max_ofs {
            ofs = max_ofs;
        }
        (hint as isize - ofs as isize, hint - last_ofs)
    };

    let mut left = (lo + 1) as usize;
    while left < hi {
        let m = left + ((hi - left) >> 1);
        if sort_compare(&slice[base + m], key, compare) < 0.0 {
            left = m + 1;
        } else {
            hi = m;
        }
    }
    hi
}

fn merge_low<T: Copy>(
    work: &mut [T],
    base_a: usize,
    mut len_a: usize,
    base_b: usize,
    mut len_b: usize,
    sort_state_min_gallop: &mut isize,
    compare: &impl Fn(&T, &T) -> f64,
) {
    debug_assert!(len_a > 0 && len_b > 0 && base_a + len_a == base_b);
    let temp: Vec<T> = work[base_a..base_a + len_a].to_vec();
    let mut cursor_temp = 0usize;
    let mut cursor_b = base_b;
    let mut dest = base_a;

    work[dest] = work[cursor_b];
    dest += 1;
    cursor_b += 1;
    len_b -= 1;

    if len_b == 0 {
        if len_a > 0 {
            work[dest..dest + len_a].copy_from_slice(&temp[cursor_temp..cursor_temp + len_a]);
        }
        return;
    }
    if len_a == 1 {
        work.copy_within(cursor_b..cursor_b + len_b, dest);
        work[dest + len_b] = temp[cursor_temp];
        return;
    }

    let mut min_gallop = *sort_state_min_gallop;
    enum Exit {
        Succeed,
        CopyB,
    }
    let exit = 'outer: loop {
        let mut nof_wins_a = 0isize;
        let mut nof_wins_b = 0isize;
        loop {
            debug_assert!(len_a > 1 && len_b > 0);
            if sort_compare(&work[cursor_b], &temp[cursor_temp], compare) < 0.0 {
                work[dest] = work[cursor_b];
                dest += 1;
                cursor_b += 1;
                nof_wins_b += 1;
                len_b -= 1;
                nof_wins_a = 0;
                if len_b == 0 {
                    break 'outer Exit::Succeed;
                }
                if nof_wins_b >= min_gallop {
                    break;
                }
            } else {
                work[dest] = temp[cursor_temp];
                dest += 1;
                cursor_temp += 1;
                nof_wins_a += 1;
                len_a -= 1;
                nof_wins_b = 0;
                if len_a == 1 {
                    break 'outer Exit::CopyB;
                }
                if nof_wins_a >= min_gallop {
                    break;
                }
            }
        }

        min_gallop += 1;
        let mut first_iteration = true;
        while nof_wins_a >= MIN_GALLOP_WINS || nof_wins_b >= MIN_GALLOP_WINS || first_iteration {
            first_iteration = false;
            debug_assert!(len_a > 1 && len_b > 0);

            min_gallop = (min_gallop - 1).max(1);
            *sort_state_min_gallop = min_gallop;

            let k_a = gallop_right(&work[cursor_b], &temp, cursor_temp, len_a, 0, compare);
            nof_wins_a = k_a as isize;
            if k_a > 0 {
                work[dest..dest + k_a].copy_from_slice(&temp[cursor_temp..cursor_temp + k_a]);
                dest += k_a;
                cursor_temp += k_a;
                len_a -= k_a;
                if len_a == 1 {
                    break 'outer Exit::CopyB;
                }
                if len_a == 0 {
                    break 'outer Exit::Succeed;
                }
            }
            work[dest] = work[cursor_b];
            dest += 1;
            cursor_b += 1;
            len_b -= 1;
            if len_b == 0 {
                break 'outer Exit::Succeed;
            }

            let k_b = gallop_left(&temp[cursor_temp], work, cursor_b, len_b, 0, compare);
            nof_wins_b = k_b as isize;
            if k_b > 0 {
                work.copy_within(cursor_b..cursor_b + k_b, dest);
                dest += k_b;
                cursor_b += k_b;
                len_b -= k_b;
                if len_b == 0 {
                    break 'outer Exit::Succeed;
                }
            }
            work[dest] = temp[cursor_temp];
            dest += 1;
            cursor_temp += 1;
            len_a -= 1;
            if len_a == 1 {
                break 'outer Exit::CopyB;
            }
        }
        min_gallop += 1;
        *sort_state_min_gallop = min_gallop;
    };

    match exit {
        Exit::Succeed => {
            if len_a > 0 {
                work[dest..dest + len_a].copy_from_slice(&temp[cursor_temp..cursor_temp + len_a]);
            }
        }
        Exit::CopyB => {
            debug_assert!(len_a == 1 && len_b > 0);
            work.copy_within(cursor_b..cursor_b + len_b, dest);
            work[dest + len_b] = temp[cursor_temp];
        }
    }
}

fn merge_high<T: Copy>(
    work: &mut [T],
    base_a: usize,
    mut len_a: usize,
    base_b: usize,
    mut len_b: usize,
    sort_state_min_gallop: &mut isize,
    compare: &impl Fn(&T, &T) -> f64,
) {
    debug_assert!(len_a > 0 && len_b > 0 && base_a + len_a == base_b);
    let temp: Vec<T> = work[base_b..base_b + len_b].to_vec();
    let mut dest_end = base_b + len_b;

    dest_end -= 1;
    work[dest_end] = work[base_a + len_a - 1];
    len_a -= 1;

    if len_a == 0 {
        if len_b > 0 {
            work[dest_end - len_b..dest_end].copy_from_slice(&temp[..len_b]);
        }
        return;
    }
    if len_b == 1 {
        work.copy_within(base_a..base_a + len_a, dest_end - len_a);
        work[dest_end - len_a - 1] = temp[0];
        return;
    }

    let mut min_gallop = *sort_state_min_gallop;
    enum Exit {
        Succeed,
        CopyA,
    }
    let exit = 'outer: loop {
        let mut nof_wins_a = 0isize;
        let mut nof_wins_b = 0isize;
        loop {
            debug_assert!(len_a > 0 && len_b > 1);
            if sort_compare(&temp[len_b - 1], &work[base_a + len_a - 1], compare) < 0.0 {
                dest_end -= 1;
                work[dest_end] = work[base_a + len_a - 1];
                nof_wins_a += 1;
                len_a -= 1;
                nof_wins_b = 0;
                if len_a == 0 {
                    break 'outer Exit::Succeed;
                }
                if nof_wins_a >= min_gallop {
                    break;
                }
            } else {
                dest_end -= 1;
                work[dest_end] = temp[len_b - 1];
                nof_wins_b += 1;
                len_b -= 1;
                nof_wins_a = 0;
                if len_b == 1 {
                    break 'outer Exit::CopyA;
                }
                if nof_wins_b >= min_gallop {
                    break;
                }
            }
        }

        min_gallop += 1;
        let mut first_iteration = true;
        while nof_wins_a >= MIN_GALLOP_WINS || nof_wins_b >= MIN_GALLOP_WINS || first_iteration {
            first_iteration = false;
            debug_assert!(len_a > 0 && len_b > 1);

            min_gallop = (min_gallop - 1).max(1);
            *sort_state_min_gallop = min_gallop;

            let k_a = gallop_right(&temp[len_b - 1], work, base_a, len_a, len_a - 1, compare);
            let moved_a = len_a - k_a;
            nof_wins_a = moved_a as isize;
            if moved_a > 0 {
                dest_end -= moved_a;
                work.copy_within(base_a + k_a..base_a + len_a, dest_end);
                len_a -= moved_a;
                if len_a == 0 {
                    break 'outer Exit::Succeed;
                }
            }
            dest_end -= 1;
            work[dest_end] = temp[len_b - 1];
            len_b -= 1;
            if len_b == 1 {
                break 'outer Exit::CopyA;
            }

            let k_b = gallop_left(
                &work[base_a + len_a - 1],
                &temp,
                0,
                len_b,
                len_b - 1,
                compare,
            );
            let moved_b = len_b - k_b;
            nof_wins_b = moved_b as isize;
            if moved_b > 0 {
                dest_end -= moved_b;
                work[dest_end..dest_end + moved_b].copy_from_slice(&temp[k_b..len_b]);
                len_b -= moved_b;
                if len_b == 1 {
                    break 'outer Exit::CopyA;
                }
                if len_b == 0 {
                    break 'outer Exit::Succeed;
                }
            }
            dest_end -= 1;
            work[dest_end] = work[base_a + len_a - 1];
            len_a -= 1;
            if len_a == 0 {
                break 'outer Exit::Succeed;
            }
        }
        min_gallop += 1;
        *sort_state_min_gallop = min_gallop;
    };

    match exit {
        Exit::Succeed => {
            if len_b > 0 {
                debug_assert!(len_a == 0);
                work[dest_end - len_b..dest_end].copy_from_slice(&temp[..len_b]);
            }
        }
        Exit::CopyA => {
            debug_assert!(len_b == 1 && len_a > 0);
            work.copy_within(base_a..base_a + len_a, dest_end - len_a);
            work[dest_end - len_a - 1] = temp[0];
        }
    }
}

fn merge_at<T: Copy>(
    work: &mut [T],
    pending_runs: &mut Vec<(usize, usize)>,
    i: usize,
    min_gallop: &mut isize,
    compare: &impl Fn(&T, &T) -> f64,
) {
    let (mut base_a, mut len_a) = pending_runs[i];
    let (base_b, mut len_b) = pending_runs[i + 1];
    debug_assert!(len_a > 0 && len_b > 0 && base_a + len_a == base_b);

    pending_runs[i] = (base_a, len_a + len_b);
    if i + 3 == pending_runs.len() {
        pending_runs[i + 1] = pending_runs[i + 2];
    }
    pending_runs.pop();

    let k = gallop_right(&work[base_b], work, base_a, len_a, 0, compare);
    base_a += k;
    len_a -= k;
    if len_a == 0 {
        return;
    }

    len_b = gallop_left(
        &work[base_a + len_a - 1],
        work,
        base_b,
        len_b,
        len_b - 1,
        compare,
    );
    if len_b == 0 {
        return;
    }

    if len_a <= len_b {
        merge_low(work, base_a, len_a, base_b, len_b, min_gallop, compare);
    } else {
        merge_high(work, base_a, len_a, base_b, len_b, min_gallop, compare);
    }
}

fn run_invariant_established(pending_runs: &[(usize, usize)], n: usize) -> bool {
    if n < 2 {
        return true;
    }
    let run_length_n = pending_runs[n].1;
    let run_length_nm1 = pending_runs[n - 1].1;
    let run_length_nm2 = pending_runs[n - 2].1;
    run_length_nm2 > run_length_nm1 + run_length_n
}

fn merge_collapse<T: Copy>(
    work: &mut [T],
    pending_runs: &mut Vec<(usize, usize)>,
    min_gallop: &mut isize,
    compare: &impl Fn(&T, &T) -> f64,
) {
    while pending_runs.len() > 1 {
        let mut n = pending_runs.len() - 2;
        if !run_invariant_established(pending_runs, n + 1)
            || !run_invariant_established(pending_runs, n)
        {
            if n > 0 && pending_runs[n - 1].1 < pending_runs[n + 1].1 {
                n -= 1;
            }
            merge_at(work, pending_runs, n, min_gallop, compare);
        } else if pending_runs[n].1 <= pending_runs[n + 1].1 {
            merge_at(work, pending_runs, n, min_gallop, compare);
        } else {
            break;
        }
    }
}

fn merge_force_collapse<T: Copy>(
    work: &mut [T],
    pending_runs: &mut Vec<(usize, usize)>,
    min_gallop: &mut isize,
    compare: &impl Fn(&T, &T) -> f64,
) {
    while pending_runs.len() > 1 {
        let mut n = pending_runs.len() - 2;
        if n > 0 && pending_runs[n - 1].1 < pending_runs[n + 1].1 {
            n -= 1;
        }
        merge_at(work, pending_runs, n, min_gallop, compare);
    }
}

/// Sorts `items` using V8's TimSort with the exact comparison sequence of
/// JavaScript's `Array.prototype.sort`.
pub fn v8_sort<T: Copy>(items: &mut [T], compare: impl Fn(&T, &T) -> f64) {
    let high = items.len();
    if high < 2 {
        return;
    }
    let mut low = 0usize;
    let mut remaining = high;
    let min_run = compute_min_run_length(remaining);
    let mut pending_runs: Vec<(usize, usize)> = Vec::new();
    let mut min_gallop = MIN_GALLOP_WINS;

    while remaining != 0 {
        let mut current_run_length = count_and_make_run(items, low, high, &compare);
        if current_run_length < min_run {
            let forced_run_length = remaining.min(min_run);
            binary_insertion_sort(
                items,
                low,
                low + current_run_length,
                low + forced_run_length,
                &compare,
            );
            current_run_length = forced_run_length;
        }
        pending_runs.push((low, current_run_length));
        merge_collapse(items, &mut pending_runs, &mut min_gallop, &compare);
        low += current_run_length;
        remaining -= current_run_length;
    }

    merge_force_collapse(items, &mut pending_runs, &mut min_gallop, &compare);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn min_run_matches_v8() {
        assert_eq!(compute_min_run_length(0), 0);
        assert_eq!(compute_min_run_length(63), 63);
        assert_eq!(compute_min_run_length(64), 32);
        assert_eq!(compute_min_run_length(65), 33);
        assert_eq!(compute_min_run_length(512), 32);
        assert_eq!(compute_min_run_length(513), 33);
    }

    #[test]
    fn nan_comparisons_behave_as_zero_ties() {
        let mut items = [(0, 1.0), (1, f64::NAN), (2, 0.0)];
        v8_sort(&mut items, |a, b| a.1 - b.1);
        assert_eq!(items.map(|x| x.0), [0, 1, 2]);
    }
}
