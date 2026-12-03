//! Human-like pointer trajectory synthesis shared by the macOS and Windows
//! computer-use backends.
//!
//! Instead of teleporting the real cursor to a click or scroll target, we move
//! from the live pointer position along a subtle quadratic Bézier arc paced by
//! a minimum-jerk (5th-order smoothstep) velocity curve — fast through the
//! middle, smoothly accelerating from rest and decelerating into the target.
//! Drags keep a straight path with the same smooth velocity profile so sliders,
//! scrollbars, and text selections stay aligned.

/// One intermediate pointer position and the pause after posting it.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct MouseWaypoint {
    pub x: f64,
    pub y: f64,
    pub delay_ms: u64,
}

/// Natural pause durations (milliseconds) around mouse clicks and drags.
pub(crate) const SETTLE_BEFORE_CLICK_MS: u64 = 24;
pub(crate) const CLICK_HOLD_MS: u64 = 28;
pub(crate) const DOUBLE_CLICK_GAP_MS: u64 = 65;
pub(crate) const DRAG_HOLD_BEFORE_MOVE_MS: u64 = 32;
pub(crate) const SETTLE_BEFORE_RELEASE_MS: u64 = 24;
pub(crate) const SETTLE_BEFORE_SCROLL_MS: u64 = 20;

/// Minimum-jerk 5th-order easing: `0` velocity and `0` acceleration at both
/// endpoints, matching human reaching kinematics.
#[inline]
fn minimum_jerk(u: f64) -> f64 {
    let clamped = u.clamp(0.0, 1.0);
    clamped * clamped * clamped * (10.0 - 15.0 * clamped + 6.0 * clamped * clamped)
}

/// Plan a smooth, subtly curved human-like cursor movement from `from` to `to`.
pub(crate) fn plan_human_move(from: (f64, f64), to: (f64, f64)) -> Vec<MouseWaypoint> {
    let (x0, y0) = from;
    let (x1, y1) = to;
    if !x0.is_finite() || !y0.is_finite() || !x1.is_finite() || !y1.is_finite() {
        return vec![MouseWaypoint {
            x: x1,
            y: y1,
            delay_ms: 0,
        }];
    }
    let dx = x1 - x0;
    let dy = y1 - y0;
    let dist = dx.hypot(dy);
    if !dist.is_finite() || dist < 3.0 {
        return vec![MouseWaypoint {
            x: x1,
            y: y1,
            delay_ms: 0,
        }];
    }

    // Distance-adaptive duration (~110ms for short nudges, capped at ~420ms across
    // wide monitors) sampled at ~10ms per frame so motion reads smoothly on
    // 60–120Hz displays without feeling sluggish.
    let total_ms = (80.0 + 14.0 * dist.sqrt()).clamp(110.0, 420.0);
    let steps = ((total_ms / 10.0).round() as usize).clamp(10, 42);
    let step_ms = (total_ms / steps as f64).round().max(6.0) as u64;

    // Gentle perpendicular bow proportional to travel distance, disabled for
    // short nudges so fine targeting stays crisp.
    let arc = if dist < 24.0 {
        0.0
    } else {
        (dist * 0.08).clamp(0.0, 30.0)
    };
    let hash = (x0.round() as i64)
        .wrapping_mul(31)
        .wrapping_add(y0.round() as i64)
        .wrapping_mul(17)
        .wrapping_add(x1.round() as i64)
        .wrapping_add(y1.round() as i64);
    let side = if hash & 1 == 0 { 1.0 } else { -1.0 };
    // Slightly off-center control point (0.43..0.57) keeps the arc organic.
    let along = 0.43 + ((hash.unsigned_abs() % 15) as f64) * 0.01;
    let perp_x = -dy / dist;
    let perp_y = dx / dist;
    let cx = x0 + dx * along + perp_x * arc * side;
    let cy = y0 + dy * along + perp_y * arc * side;

    let mut path = Vec::with_capacity(steps);
    for step in 1..=steps {
        if step == steps {
            path.push(MouseWaypoint {
                x: x1,
                y: y1,
                delay_ms: 0,
            });
            break;
        }
        let t = minimum_jerk((step as f64) / (steps as f64));
        let omt = 1.0 - t;
        let x = omt * omt * x0 + 2.0 * omt * t * cx + t * t * x1;
        let y = omt * omt * y0 + 2.0 * omt * t * cy + t * t * y1;
        path.push(MouseWaypoint {
            x,
            y,
            delay_ms: step_ms,
        });
    }
    path
}

/// Plan a smooth straight-line drag from `from` to `to` with minimum-jerk
/// velocity pacing so sliders, scrollbars, and text selections track cleanly.
pub(crate) fn plan_human_drag(from: (f64, f64), to: (f64, f64)) -> Vec<MouseWaypoint> {
    let (x0, y0) = from;
    let (x1, y1) = to;
    if !x0.is_finite() || !y0.is_finite() || !x1.is_finite() || !y1.is_finite() {
        return vec![MouseWaypoint {
            x: x1,
            y: y1,
            delay_ms: 0,
        }];
    }
    let dx = x1 - x0;
    let dy = y1 - y0;
    let dist = dx.hypot(dy);
    if !dist.is_finite() || dist < 1.0 {
        return vec![MouseWaypoint {
            x: x1,
            y: y1,
            delay_ms: 0,
        }];
    }

    let total_ms = (150.0 + 12.0 * dist.sqrt()).clamp(180.0, 440.0);
    let steps = ((total_ms / 10.0).round() as usize).clamp(14, 42);
    let step_ms = (total_ms / steps as f64).round().max(6.0) as u64;

    let mut path = Vec::with_capacity(steps);
    for step in 1..=steps {
        if step == steps {
            path.push(MouseWaypoint {
                x: x1,
                y: y1,
                delay_ms: 0,
            });
            break;
        }
        let t = minimum_jerk((step as f64) / (steps as f64));
        path.push(MouseWaypoint {
            x: x0 + dx * t,
            y: y0 + dy * t,
            delay_ms: step_ms,
        });
    }
    path
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiny_or_invalid_move_collapses_to_exact_endpoint() {
        let tiny = plan_human_move((100.0, 200.0), (101.0, 200.5));
        assert_eq!(tiny.len(), 1);
        assert_eq!((tiny[0].x, tiny[0].y, tiny[0].delay_ms), (101.0, 200.5, 0));

        let nan = plan_human_move((f64::NAN, 0.0), (50.0, 60.0));
        assert_eq!(nan.len(), 1);
        assert_eq!((nan[0].x, nan[0].y), (50.0, 60.0));
    }

    #[test]
    fn medium_move_follows_smooth_curved_path_ending_at_target() {
        let path = plan_human_move((100.0, 100.0), (500.0, 100.0));
        assert!(path.len() >= 20 && path.len() <= 42, "steps={}", path.len());
        let last = path.last().expect("endpoint");
        assert_eq!((last.x, last.y, last.delay_ms), (500.0, 100.0, 0));

        // Curve bows gently off the straight horizontal line, never wildly.
        let max_dev = path
            .iter()
            .map(|p| (p.y - 100.0).abs())
            .fold(0.0_f64, f64::max);
        assert!(max_dev > 4.0 && max_dev <= 20.0, "max_dev={max_dev}");

        // Minimum-jerk pacing: first and last displacement smaller than middle.
        let d_start = (path[0].x - 100.0).abs();
        let mid = path.len() / 2;
        let d_mid = (path[mid].x - path[mid - 1].x).abs();
        let d_end = (path[path.len() - 1].x - path[path.len() - 2].x).abs();
        assert!(d_mid > d_start * 3.0, "d_start={d_start} d_mid={d_mid}");
        assert!(d_mid > d_end * 3.0, "d_end={d_end} d_mid={d_mid}");
    }

    #[test]
    fn drag_path_stays_straight_and_eased() {
        let path = plan_human_drag((10.0, 20.0), (310.0, 20.0));
        assert!(path.len() >= 14);
        for wp in &path {
            assert!((wp.y - 20.0).abs() < 1e-9, "drag deviated vertically: {}", wp.y);
        }
        let last = path.last().expect("endpoint");
        assert_eq!((last.x, last.y, last.delay_ms), (310.0, 20.0, 0));
    }
}
