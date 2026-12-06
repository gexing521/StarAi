//! Every computer-use refusal, and the grant lifecycle that enforces them.
//!
//! The rules here are deliberately mechanical: a request carries no identity
//! the host trusts, so each one is re-checked against the live grant and a
//! fresh measurement of the target. Nothing in this file consults a permission
//! mode — the mode decides whether a grant may be minted and whether an input
//! step needs a card, and both of those happen before a request arrives here.

use std::collections::HashSet;
use std::thread;
use std::time::{Duration, Instant};

use super::backend::{Desktop, Measured, RawTarget};
use super::windows_logic;
use super::{
    ActResult, Action, ActionKind, Basis, CaptureMode, ComputerResult, Grant, GrantScope,
    GrantState, InputPolicy, Inspection, LaunchableApp, Node, OpenAppResult, Rect, Refusal,
    Target, TargetRefusal, MAX_IDLE_EXPIRY, MAX_NODES, MAX_TEXT_CHARS, MIN_IDLE_EXPIRY,
};

/// Application identifiers that may never be targeted, whatever the user
/// configures. These are credential surfaces: driving them with synthetic
/// input is indistinguishable from the user approving a secret release.
pub fn built_in_denylist() -> &'static [&'static str] {
    &[
        // macOS
        "com.apple.keychainaccess",
        "com.apple.SecurityAgent",
        "com.apple.systempreferences.securityagent",
        "com.apple.loginwindow",
        // Windows
        "credentialuibroker.exe",
        "consent.exe",
        "lsass.exe",
        "winlogon.exe",
        // Linux
        "polkit-gnome-authentication-agent-1",
        "gnome-keyring-prompt",
        "kwalletd5",
        "kwalletd6",
        "ksshaskpass",
        // Cross-platform password managers, by the names their windows expose.
        "1password",
        "com.1password.1password",
        "bitwarden",
        "com.bitwarden.desktop",
        "keepassxc",
        "org.keepassxc.keepassxc",
    ]
}

/// The denylist in force: the built-in credential surfaces, which cannot be
/// removed, plus whatever the user added.
#[derive(Debug, Clone, Default)]
pub struct Denylist {
    user: Vec<String>,
}

impl Denylist {
    pub fn new(user_entries: &[String]) -> Self {
        Self {
            user: user_entries
                .iter()
                .map(|entry| entry.trim().to_ascii_lowercase())
                .filter(|entry| !entry.is_empty())
                .collect(),
        }
    }

    pub fn refuses(&self, app_key: &str, app_name: &str) -> bool {
        let key = app_key.trim().to_ascii_lowercase();
        let name = app_name.trim().to_ascii_lowercase();
        let hits = |entry: &str| !entry.is_empty() && (key.contains(entry) || name.contains(entry));
        built_in_denylist().iter().any(|entry| hits(entry))
            || self.user.iter().any(|entry| hits(entry))
    }
}

/// Our own bundle identifiers. `own_pid` is the real check; these catch helper
/// processes that run under a different pid but still draw our windows.
const SELF_APP_KEYS: &[&str] = &[
    "pi-desktop",
    "pi desktop",
    "com.pi-desktop",
    "pi-desktop-host-core",
    "starai",
    "starai.exe",
    "com.starailink.desktop",
];

/// Why this window cannot be picked, or `None` when it can.
///
/// The self-target check comes first and is unconditional: a PI-Desktop window
/// is refused even if the user added it to an allowlist, because synthetic
/// input into our own approval cards bypasses the permission broker entirely.
pub fn refusal_for_target(
    raw: &RawTarget,
    self_pids: &[i32],
    denylist: &Denylist,
) -> Option<TargetRefusal> {
    if self_pids.contains(&raw.target.pid) {
        return Some(TargetRefusal::SelfTarget);
    }
    let key = raw.target.app_key.trim().to_ascii_lowercase();
    if SELF_APP_KEYS
        .iter()
        .any(|entry| key == *entry || key.starts_with(entry))
    {
        return Some(TargetRefusal::SelfTarget);
    }
    if denylist.refuses(&raw.target.app_key, &raw.app_name) {
        return Some(TargetRefusal::Denylisted);
    }
    if raw.elevated {
        return Some(TargetRefusal::Elevated);
    }
    None
}

/// Usable and refused targets, with reasons. Refused entries stay in the list
/// so a caller can explain itself instead of appearing to lose windows — the
/// loop shows them to the model as "this one is refused", which is how a
/// desktop grant avoids spending steps retrying a window it can never have.
pub fn list_targets(desktop: &dyn Desktop, denylist: &Denylist) -> ComputerResult<Vec<Target>> {
    let self_pids = desktop.self_pids();
    let raw = desktop.list_targets().map_err(Refusal::from)?;
    Ok(raw
        .into_iter()
        .map(|item| {
            let refused_reason = refusal_for_target(&item, &self_pids, denylist);
            Target {
                target_id: item.target.target_id.clone(),
                app_name: super::truncate_label(&item.app_name),
                title: super::truncate_label(&item.title),
                app_key: item.target.app_key.clone(),
                bounds: item.bounds,
                minimized: item.minimized,
                refused_reason,
            }
        })
        .collect())
}

fn is_self_app_text(text: &str) -> bool {
    let lower = text.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    let base = lower
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(&lower)
        .strip_suffix(".lnk")
        .or_else(|| lower.rsplit(['\\', '/']).next().unwrap_or(&lower).strip_suffix(".exe"))
        .or_else(|| lower.rsplit(['\\', '/']).next().unwrap_or(&lower).strip_suffix(".app"))
        .unwrap_or(lower.rsplit(['\\', '/']).next().unwrap_or(&lower));
    SELF_APP_KEYS
        .iter()
        .any(|entry| lower == *entry || base == *entry || base.starts_with(entry))
}

/// Discovered desktop shortcuts, Start Menu items, and installed apps with
/// self-targets and credential surfaces stripped out.
pub fn list_apps(desktop: &dyn Desktop, denylist: &Denylist) -> ComputerResult<Vec<LaunchableApp>> {
    let raw = desktop.list_apps().map_err(Refusal::from)?;
    Ok(raw
        .into_iter()
        .filter(|app| {
            !is_self_app_text(&app.name)
                && !is_self_app_text(&app.target)
                && !denylist.refuses(&app.target, &app.name)
        })
        .collect())
}

/// Launch or focus an application by name or desktop shortcut, working even
/// when multiple windows cover the desktop or the app is minimized.
pub fn open_app(
    desktop: &dyn Desktop,
    denylist: &Denylist,
    query: &str,
) -> ComputerResult<OpenAppResult> {
    open_app_with_poll(desktop, denylist, query, 12, Duration::from_millis(250))
}

pub fn open_app_with_poll(
    desktop: &dyn Desktop,
    denylist: &Denylist,
    query: &str,
    poll_attempts: usize,
    poll_interval: Duration,
) -> ComputerResult<OpenAppResult> {
    let trimmed = query.trim();
    if trimmed.is_empty() || trimmed.len() > 256 {
        return Err(Refusal::ActionRejected("app name is required".into()));
    }
    if is_self_app_text(trimmed) {
        return Err(Refusal::SelfTargetRefused);
    }
    if denylist.refuses(trimmed, trimmed) {
        return Err(Refusal::TargetDenylisted);
    }

    let self_pids = desktop.self_pids();
    let before_targets = desktop.list_targets().map_err(Refusal::from)?;

    // 1. If a matching window is already running (even minimized or occluded),
    // restore and bring it to the foreground directly.
    if let Some((best_running, _score)) = before_targets
        .iter()
        .map(|item| {
            let score = windows_logic::score_app_match(
                trimmed,
                &item.app_name,
                &item.target.app_key,
                &item.title,
                "running",
            );
            (item, score)
        })
        .filter(|(_, score)| *score >= 60)
        .max_by_key(|(item, score)| (*score, !item.minimized))
    {
        if let Some(reason) = refusal_for_target(best_running, &self_pids, denylist) {
            return Err(refusal_error(reason));
        }
        let _ = desktop.focus_target(&best_running.target);
        return Ok(OpenAppResult {
            launched: false,
            already_running: true,
            app_name: super::truncate_label(&best_running.app_name),
            target_id: Some(best_running.target.target_id.clone()),
            title: (!best_running.title.trim().is_empty())
                .then(|| super::truncate_label(&best_running.title)),
            pending: false,
        });
    }

    // 2. Otherwise match against Desktop shortcuts, Start Menu, Registry, or
    // platform-native application directories.
    let discovered = desktop.list_apps().unwrap_or_default();
    let matched_app = discovered
        .iter()
        .map(|app| {
            let score = windows_logic::score_app_match(
                trimmed,
                &app.name,
                &app.target,
                "",
                &app.source,
            );
            (app, score)
        })
        .filter(|(_, score)| *score >= 50)
        .max_by_key(|(_, score)| *score)
        .map(|(app, _)| app.clone());

    let (display_name, launch_spec) = if let Some(app) = matched_app {
        if is_self_app_text(&app.name) || is_self_app_text(&app.target) {
            return Err(Refusal::SelfTargetRefused);
        }
        if denylist.refuses(&app.target, &app.name) {
            return Err(Refusal::TargetDenylisted);
        }
        (app.name, app.target)
    } else if let Some(builtin) = windows_logic::builtin_windows_launch_target(trimmed) {
        if denylist.refuses(builtin, trimmed) {
            return Err(Refusal::TargetDenylisted);
        }
        (trimmed.to_string(), builtin.to_string())
    } else {
        let (cleaned, _) = windows_logic::clean_app_query(trimmed);
        let candidate = if cleaned.is_empty() {
            trimmed.to_string()
        } else {
            cleaned
        };
        if !windows_logic::is_safe_launch_target(&candidate) {
            return Err(Refusal::ActionRejected("unsafe application name".into()));
        }
        if is_self_app_text(&candidate) {
            return Err(Refusal::SelfTargetRefused);
        }
        if denylist.refuses(&candidate, &candidate) {
            return Err(Refusal::TargetDenylisted);
        }
        (trimmed.to_string(), candidate)
    };

    let existing_ids: HashSet<String> = before_targets
        .iter()
        .map(|item| item.target.target_id.clone())
        .collect();

    desktop.launch_target(&launch_spec).map_err(Refusal::from)?;

    // 3. Poll briefly until the newly launched window appears and bind/focus it.
    for attempt in 0..poll_attempts {
        if attempt > 0 && !poll_interval.is_zero() {
            thread::sleep(poll_interval);
        } else if !poll_interval.is_zero() {
            thread::sleep(Duration::from_millis(150).min(poll_interval));
        }
        let Ok(current) = desktop.list_targets() else {
            continue;
        };
        let mut best_candidate: Option<(&RawTarget, u32, bool)> = None;
        for item in &current {
            if refusal_for_target(item, &self_pids, denylist).is_some() {
                continue;
            }
            let is_new = !existing_ids.contains(&item.target.target_id);
            let score = windows_logic::score_app_match(
                trimmed,
                &item.app_name,
                &item.target.app_key,
                &item.title,
                "running",
            )
            .max(windows_logic::score_app_match(
                &display_name,
                &item.app_name,
                &item.target.app_key,
                &item.title,
                "running",
            ));
            let effective = if is_new { score.saturating_add(40) } else { score };
            if effective >= 60 || is_new {
                let better = match best_candidate {
                    None => true,
                    Some((_, prev_score, prev_new)) => {
                        (effective, is_new, !item.minimized) > (prev_score, prev_new, true)
                    }
                };
                if better {
                    best_candidate = Some((item, effective, is_new));
                }
            }
        }
        if let Some((found, _, _)) = best_candidate {
            let _ = desktop.focus_target(&found.target);
            return Ok(OpenAppResult {
                launched: true,
                already_running: false,
                app_name: super::truncate_label(&found.app_name),
                target_id: Some(found.target.target_id.clone()),
                title: (!found.title.trim().is_empty())
                    .then(|| super::truncate_label(&found.title)),
                pending: false,
            });
        }
    }

    Ok(OpenAppResult {
        launched: true,
        already_running: false,
        app_name: super::truncate_label(&display_name),
        target_id: None,
        title: None,
        pending: true,
    })
}

/// Open an `http://` or `https://` URL in the default browser and locate its window.
pub fn open_url(
    desktop: &dyn Desktop,
    denylist: &Denylist,
    url: &str,
) -> ComputerResult<OpenAppResult> {
    open_url_with_poll(desktop, denylist, url, 8, Duration::from_millis(250))
}

pub fn open_url_with_poll(
    desktop: &dyn Desktop,
    denylist: &Denylist,
    url: &str,
    poll_attempts: usize,
    poll_interval: Duration,
) -> ComputerResult<OpenAppResult> {
    let trimmed = url.trim();
    if !windows_logic::is_safe_http_url(trimmed) {
        return Err(Refusal::ActionRejected(
            "open_url requires an http or https URL".into(),
        ));
    }
    let self_pids = desktop.self_pids();
    desktop.open_url(trimmed).map_err(Refusal::from)?;

    let browser_keys = ["chrome", "msedge", "firefox", "safari", "brave", "arc", "opera"];
    for _ in 0..poll_attempts {
        if !poll_interval.is_zero() {
            thread::sleep(poll_interval);
        }
        if let Ok(targets) = desktop.list_targets() {
            if let Some(found) = targets.iter().find(|item| {
                refusal_for_target(item, &self_pids, denylist).is_none()
                    && !item.minimized
                    && browser_keys
                        .iter()
                        .any(|key| item.target.app_key.to_ascii_lowercase().contains(key))
            }) {
                let _ = desktop.focus_target(&found.target);
                return Ok(OpenAppResult {
                    launched: true,
                    already_running: false,
                    app_name: super::truncate_label(&found.app_name),
                    target_id: Some(found.target.target_id.clone()),
                    title: (!found.title.trim().is_empty())
                        .then(|| super::truncate_label(&found.title)),
                    pending: false,
                });
            }
        }
    }

    Ok(OpenAppResult {
        launched: true,
        already_running: false,
        app_name: "Browser".into(),
        target_id: None,
        title: None,
        pending: true,
    })
}

pub struct GrantRequest {
    /// `None` mints a desktop-scope grant bound to the frontmost usable window
    /// (ADR 0344); `Some` pins that one window and refuses to move.
    pub target_id: Option<String>,
    pub session_id: String,
    pub input_policy: InputPolicy,
    pub capture: CaptureMode,
    /// `None` means unlimited input actions for this grant.
    pub action_budget: Option<u32>,
    pub idle_expiry: Duration,
}

/// Map a target refusal onto the request-level refusal that reports it.
fn refusal_error(reason: TargetRefusal) -> Refusal {
    match reason {
        TargetRefusal::SelfTarget => Refusal::SelfTargetRefused,
        TargetRefusal::Denylisted => Refusal::TargetDenylisted,
        TargetRefusal::Elevated => Refusal::TargetElevated,
        TargetRefusal::NoAccessibility => Refusal::OsPermissionMissing,
    }
}

/// The label a grant shows for the window it is bound to.
fn target_label(raw: &RawTarget) -> String {
    if raw.title.trim().is_empty() {
        super::truncate_label(&raw.app_name)
    } else {
        format!(
            "{} — {}",
            super::truncate_label(&raw.app_name),
            super::truncate_label(&raw.title)
        )
    }
}

/// The frontmost window this module does not refuse.
///
/// Backends enumerate front-to-back, so the first survivor is the window the
/// user is looking at. Our own windows and the denylist drop out here, which is
/// why "the frontmost window" can never be PI-Desktop's approval card even when
/// that is literally what is in front.
fn frontmost_usable(
    desktop: &dyn Desktop,
    self_pids: &[i32],
    denylist: &Denylist,
) -> ComputerResult<RawTarget> {
    let raw = desktop.list_targets().map_err(Refusal::from)?;
    let allowed = raw
        .into_iter()
        .filter(|item| refusal_for_target(item, self_pids, denylist).is_none())
        .collect::<Vec<_>>();
    // Prefer a visible (non-minimized) window whose tree can actually be read,
    // then any visible allowed window, then a minimized window (which will be
    // restored on inspection).
    allowed
        .iter()
        .find(|item| !item.minimized && desktop.can_open(&item.target))
        .cloned()
        .or_else(|| allowed.iter().find(|item| !item.minimized).cloned())
        .or_else(|| allowed.into_iter().next())
        .ok_or(Refusal::ScopeViolation)
}

/// Mint the single active grant.
///
/// A `target_id` is re-resolved from a fresh enumeration here — never trusted
/// as a handle — so a stale or invented id cannot become authority over a
/// window that now belongs to something else. Without one, the grant covers the
/// desktop and starts bound to the frontmost usable window.
pub fn create_grant(
    desktop: &dyn Desktop,
    existing: Option<&Grant>,
    denylist: &Denylist,
    request: GrantRequest,
    now: Instant,
) -> ComputerResult<Grant> {
    if let Some(active) = existing {
        if active.state == GrantState::Active && !active.expired_at(now) {
            return Err(Refusal::GrantInUse);
        }
    }
    let self_pids = desktop.self_pids();
    let (scope, found) = match &request.target_id {
        Some(target_id) => {
            let raw = desktop.list_targets().map_err(Refusal::from)?;
            let found = raw
                .into_iter()
                .find(|item| &item.target.target_id == target_id)
                .ok_or(Refusal::ScopeViolation)?;
            if let Some(reason) = refusal_for_target(&found, &self_pids, denylist) {
                return Err(refusal_error(reason));
            }
            (GrantScope::Window, found)
        }
        None => (
            GrantScope::Desktop,
            frontmost_usable(desktop, &self_pids, denylist)?,
        ),
    };
    Ok(Grant {
        grant_id: format!("cug_{}", uuid::Uuid::new_v4().simple()),
        revision: 1,
        scope,
        target_label: target_label(&found),
        target: found.target,
        bounds: found.bounds,
        input_policy: request.input_policy,
        capture: request.capture,
        remaining_budget: request.action_budget.map(|budget| budget.max(1)),
        session_id: request.session_id,
        created_at: chrono::Utc::now().to_rfc3339(),
        last_activity: now,
        idle_expiry: request.idle_expiry.clamp(MIN_IDLE_EXPIRY, MAX_IDLE_EXPIRY),
        state: GrantState::Active,
    })
}

/// Whether the agent may mint a grant for itself right now.
///
/// The grant is automatic (ADR 0344), so a user Stop that only revoked the
/// current grant would last exactly one tool call. It therefore holds for
/// `AGENT_REGRANT_COOLDOWN`: the agent's own retry is refused, while the user
/// asking again — a click in the desktop UI — is never blocked.
pub fn agent_mint_allowed(stopped_at: Option<Instant>, now: Instant) -> ComputerResult<()> {
    match stopped_at {
        Some(stopped) if now.duration_since(stopped) < super::AGENT_REGRANT_COOLDOWN => {
            Err(Refusal::StoppedByUser)
        }
        _ => Ok(()),
    }
}

/// Point a desktop-scope grant at another window.
///
/// Every refusal runs again against a fresh enumeration, so a rebind is exactly
/// as restricted as the original mint. The revision always moves, because every
/// `uid` and `basis` the caller holds describes the window it is leaving.
pub fn bind_target(
    desktop: &dyn Desktop,
    grant: &mut Grant,
    denylist: &Denylist,
    target_id: &str,
) -> ComputerResult<()> {
    if grant.target.target_id == target_id {
        return Ok(());
    }
    if grant.scope != GrantScope::Desktop {
        // A window grant is the window it named. Moving it would turn the one
        // decision the caller made into a different one.
        return Err(Refusal::ScopeViolation);
    }
    let self_pids = desktop.self_pids();
    let raw = desktop.list_targets().map_err(Refusal::from)?;
    let found = raw
        .into_iter()
        .find(|item| item.target.target_id == target_id)
        .ok_or(Refusal::ScopeViolation)?;
    if let Some(reason) = refusal_for_target(&found, &self_pids, denylist) {
        return Err(refusal_error(reason));
    }
    // Restore (if minimized) and bring the newly selected window forward so
    // subsequent accessibility reads and screenshots see the live window.
    let _ = desktop.focus_target(&found.target);
    let live_bounds = if found.minimized {
        desktop
            .measure(&found.target)
            .map(|measured| measured.bounds)
            .unwrap_or(found.bounds)
    } else {
        found.bounds
    };
    grant.revision = grant.revision.saturating_add(1);
    grant.target_label = target_label(&found);
    grant.target = found.target;
    grant.bounds = live_bounds;
    Ok(())
}

/// The grant a request may use, or the reason it may not.
pub fn usable_grant<'a>(
    grant: Option<&'a mut Grant>,
    grant_id: &str,
    session_id: Option<&str>,
    now: Instant,
) -> ComputerResult<&'a mut Grant> {
    let grant = grant.ok_or(Refusal::NoGrant)?;
    if grant.grant_id != grant_id {
        return Err(Refusal::NoGrant);
    }
    if grant.state != GrantState::Active {
        return Err(Refusal::GrantExpired);
    }
    if grant.expired_at(now) {
        grant.state = GrantState::Expired;
        return Err(Refusal::GrantExpired);
    }
    if let Some(session) = session_id {
        if grant.session_id != session {
            return Err(Refusal::GrantInUse);
        }
    }
    Ok(grant)
}

/// Re-measure the bound window and fold the result into the grant.
///
/// A window that moved or changed identity bumps the revision, which
/// invalidates every `uid` and `basis` the caller is holding. A window that is
/// gone ends a window-scope grant — there is nothing left that it describes —
/// while a desktop-scope grant falls back to the frontmost usable window,
/// through the same refusals, with the revision moved.
fn refresh(
    desktop: &dyn Desktop,
    grant: &mut Grant,
    denylist: &Denylist,
) -> ComputerResult<Refreshed> {
    let measured = match desktop.measure(&grant.target) {
        Ok(measured) if measured.app_key == grant.target.app_key => measured,
        other => {
            // Either the window is gone, or its handle now belongs to a
            // different application: in both cases nothing the caller holds
            // still describes this window.
            if grant.scope != GrantScope::Desktop {
                grant.state = GrantState::Revoked;
                return Err(other
                    .err()
                    .map(Refusal::from)
                    .unwrap_or(Refusal::ScopeViolation));
            }
            let self_pids = desktop.self_pids();
            let found = frontmost_usable(desktop, &self_pids, denylist)?;
            grant.revision = grant.revision.saturating_add(1);
            grant.target_label = target_label(&found);
            grant.bounds = found.bounds;
            let measured = Measured {
                bounds: found.bounds,
                app_key: found.target.app_key.clone(),
                title: found.title.clone(),
            };
            grant.target = found.target;
            return Ok(Refreshed {
                measured,
                rebound: true,
            });
        }
    };
    if !grant.bounds.matches(&measured.bounds) {
        grant.revision = grant.revision.saturating_add(1);
        grant.bounds = measured.bounds;
    }
    Ok(Refreshed {
        measured,
        rebound: false,
    })
}

/// What a re-measurement did. `rebound` means the grant is now describing a
/// different window than the caller's request was built against.
struct Refreshed {
    measured: Measured,
    rebound: bool,
}

pub fn inspect(
    desktop: &dyn Desktop,
    grant: &mut Grant,
    denylist: &Denylist,
    expected_revision: Option<u32>,
    now: Instant,
) -> ComputerResult<Inspection> {
    if desktop.secure_input_active() {
        return Err(Refusal::SecureInputRefused);
    }
    refresh(desktop, grant, denylist)?;
    if let Some(expected) = expected_revision {
        if expected != grant.revision {
            return Err(Refusal::StaleRevision);
        }
    }
    let raw = desktop
        .inspect(&grant.target, MAX_NODES)
        .map_err(Refusal::from)?;
    grant.last_activity = now;
    Ok(Inspection {
        grant_id: grant.grant_id.clone(),
        revision: grant.revision,
        bounds: grant.bounds,
        fidelity: raw.fidelity,
        nodes: bound_nodes(raw.nodes),
        truncated: raw.truncated,
        secure_input: false,
    })
}

/// Bind a window if one was named, then inspect whatever is bound.
///
/// A failed inspection leaves the grant describing the window it already had:
/// the caller's request did not succeed, so the grant must not quietly end up
/// on a window nobody could read — the next `act` would then be aimed at a
/// window the caller never saw. The revision keeps the bump either way, so
/// nothing the caller is holding validates after a move it did not observe.
pub fn inspect_bound(
    desktop: &dyn Desktop,
    grant: &mut Grant,
    denylist: &Denylist,
    target_id: Option<&str>,
    expected_revision: Option<u32>,
    now: Instant,
) -> ComputerResult<Inspection> {
    let restore = target_id.map(|_| {
        (
            grant.target.clone(),
            grant.target_label.clone(),
            grant.bounds,
        )
    });
    if let Some(target_id) = target_id {
        // A refused bind mutates nothing, so there is nothing to put back.
        bind_target(desktop, grant, denylist, target_id)?;
    }
    match inspect(desktop, grant, denylist, expected_revision, now) {
        Ok(inspection) => Ok(inspection),
        Err(refusal) => {
            if let Some((target, label, bounds)) = restore {
                grant.target = target;
                grant.target_label = label;
                grant.bounds = bounds;
            }
            Err(refusal)
        }
    }
}

/// Labels come from windows the user does not control, so they are bounded
/// here rather than trusted from a backend.
fn bound_nodes(nodes: Vec<Node>) -> Vec<Node> {
    nodes
        .into_iter()
        .take(MAX_NODES)
        .map(|mut node| {
            node.label = node.label.map(|label| super::truncate_label(&label));
            node.value = node.value.map(|val| super::truncate_label(&val));
            node.role = super::truncate_label(&node.role);
            node
        })
        .collect()
}

/// Validate one action against the live grant, without dispatching it.
///
/// Split out from `act` so the refusals can be tested without a platform and
/// so a caller that wants to pre-flight a step gets exactly the same verdict.
pub fn validate_action(
    grant: &Grant,
    action: &Action,
    measured_bounds: &Rect,
) -> ComputerResult<ActionKind> {
    let kind = action
        .kind
        .ok_or_else(|| Refusal::ActionRejected("missing action kind".into()))?;
    if kind.is_input() && grant.remaining_budget == Some(0) {
        return Err(Refusal::BudgetExhausted);
    }
    if kind != ActionKind::PressKeys && action.uid.is_none() && action.point.is_none() {
        return Err(Refusal::ActionRejected(
            "action names neither an element nor a point".into(),
        ));
    }
    if let Some(uid) = &action.uid {
        if uid.trim().is_empty() || uid.len() > 256 {
            return Err(Refusal::ActionRejected("malformed element id".into()));
        }
    }
    if let Some(point) = action.point {
        let basis = action
            .basis
            .ok_or_else(|| Refusal::ActionRejected("coordinate action without a basis".into()))?;
        validate_basis(grant, &basis, measured_bounds)?;
        if !measured_bounds.contains(point.x, point.y) {
            return Err(Refusal::ScopeViolation);
        }
    }
    if let Some(to_point) = action.to_point {
        let basis = action
            .basis
            .ok_or_else(|| Refusal::ActionRejected("coordinate action without a basis".into()))?;
        validate_basis(grant, &basis, measured_bounds)?;
        if !measured_bounds.contains(to_point.x, to_point.y) {
            return Err(Refusal::ScopeViolation);
        }
    }
    match kind {
        ActionKind::SetValue => {
            let text = action
                .text
                .as_deref()
                .ok_or_else(|| Refusal::ActionRejected("set_value without text".into()))?;
            if text.chars().count() > MAX_TEXT_CHARS {
                return Err(Refusal::ActionRejected(
                    "text exceeds the step limit".into(),
                ));
            }
        }
        ActionKind::PressKeys => {
            let keys = action
                .keys
                .as_ref()
                .ok_or_else(|| Refusal::ActionRejected("press_keys without keys".into()))?;
            if keys.is_empty() || keys.len() > 16 {
                return Err(Refusal::ActionRejected(
                    "press_keys expects 1 to 16 chords".into(),
                ));
            }
            if keys
                .iter()
                .any(|chord| chord.trim().is_empty() || chord.len() > 64)
            {
                return Err(Refusal::ActionRejected("malformed key chord".into()));
            }
        }
        ActionKind::Select => {
            let option = action
                .option
                .as_deref()
                .ok_or_else(|| Refusal::ActionRejected("select without an option".into()))?;
            if option.trim().is_empty() || option.chars().count() > super::MAX_LABEL_CHARS {
                return Err(Refusal::ActionRejected("malformed select option".into()));
            }
        }
        ActionKind::Scroll => {
            let scroll = action
                .scroll
                .ok_or_else(|| Refusal::ActionRejected("scroll without a delta".into()))?;
            if !scroll.dx.is_finite() || !scroll.dy.is_finite() {
                return Err(Refusal::ActionRejected("non-finite scroll delta".into()));
            }
        }
        ActionKind::Drag => {
            if action.point.is_none() || action.to_point.is_none() {
                return Err(Refusal::ActionRejected(
                    "drag requires both start point and toPoint".into(),
                ));
            }
        }
        ActionKind::Click
        | ActionKind::DoubleClick
        | ActionKind::TripleClick
        | ActionKind::RightClick
        | ActionKind::Hover => {}
    }
    Ok(kind)
}

/// A basis is only as good as the geometry it was taken against: if the window
/// has moved since the capture, the coordinates in it now point somewhere else.
fn validate_basis(grant: &Grant, basis: &Basis, measured_bounds: &Rect) -> ComputerResult<()> {
    if basis.revision != grant.revision {
        return Err(Refusal::StaleRevision);
    }
    if !basis.bounds.matches(measured_bounds) {
        return Err(Refusal::StaleBasis);
    }
    Ok(())
}

/// Dispatch one action against the window the grant is bound to.
///
/// `act` never chooses a window: binding is `bind_target`'s job and happens on
/// an inspection. If the bound window vanished, the fallback inside `refresh`
/// moves the revision, so an action aimed at the old window fails closed
/// instead of landing on whatever is in front now.
pub fn act(
    desktop: &dyn Desktop,
    grant: &mut Grant,
    denylist: &Denylist,
    expected_revision: Option<u32>,
    action: &Action,
    now: Instant,
) -> ComputerResult<ActResult> {
    if desktop.secure_input_active() {
        return Err(Refusal::SecureInputRefused);
    }
    let refreshed = refresh(desktop, grant, denylist)?;
    if refreshed.rebound {
        // A desktop grant whose window closed now describes another one. The
        // action was aimed at the window that is gone, so it is refused even if
        // the caller pinned no revision at all.
        return Err(Refusal::StaleRevision);
    }
    let measured = refreshed.measured;
    if let Some(expected) = expected_revision {
        if expected != grant.revision {
            return Err(Refusal::StaleRevision);
        }
    }
    let kind = validate_action(grant, action, &measured.bounds)?;
    let dispatched = desktop
        .perform(&grant.target, action.uid.as_deref(), action)
        .map_err(Refusal::from)?;
    // The budget is spent on a dispatch that happened, not on an attempt that
    // was refused: a window that rejects every action must not silently burn
    // the grant, but a dispatched action always costs one.
    if kind.is_input() {
        if let Some(remaining) = grant.remaining_budget.as_mut() {
            *remaining = remaining.saturating_sub(1);
        }
    }
    grant.last_activity = now;
    if grant.remaining_budget == Some(0) {
        grant.state = GrantState::Expired;
    }
    Ok(ActResult {
        grant_id: grant.grant_id.clone(),
        revision: grant.revision,
        remaining_budget: grant.remaining_budget,
        dispatched,
    })
}

pub fn revoke(grant: &mut Grant, expired: bool) {
    grant.state = if expired {
        GrantState::Expired
    } else {
        GrantState::Revoked
    };
    grant.remaining_budget = Some(0);
}
