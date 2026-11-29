//! Pumps the macOS main `CFRunLoop` while the Tokio server runs on a worker
//! thread.
//!
//! `ApplicationServices` (`AXIsProcessTrusted`) caches TCC trust state in
//! process memory and invalidates that cache upon receiving `distnoted`'s
//! `com.apple.accessibility.api` distributed notification, which CoreFoundation
//! delivers on `CFRunLoopGetMain()`. Blocking the OS main thread in
//! `#[tokio::main]` prevents that notification from ever being processed, so
//! granting Accessibility in System Settings would not take effect until
//! `host-core` restarted.

#![allow(non_upper_case_globals)]

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

type CFIndex = isize;
type CFHashCode = usize;
type Boolean = u8;
type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type CFRunLoopRef = *const c_void;
type CFRunLoopSourceRef = *const c_void;

#[repr(C)]
struct CFRunLoopSourceContext {
    version: CFIndex,
    info: *mut c_void,
    retain: Option<unsafe extern "C" fn(info: *const c_void) -> *const c_void>,
    release: Option<unsafe extern "C" fn(info: *const c_void)>,
    copy_description: Option<unsafe extern "C" fn(info: *const c_void) -> CFStringRef>,
    equal: Option<unsafe extern "C" fn(info1: *const c_void, info2: *const c_void) -> Boolean>,
    hash: Option<unsafe extern "C" fn(info: *const c_void) -> CFHashCode>,
    schedule: Option<unsafe extern "C" fn(info: *mut c_void, rl: CFRunLoopRef, mode: CFStringRef)>,
    cancel: Option<unsafe extern "C" fn(info: *mut c_void, rl: CFRunLoopRef, mode: CFStringRef)>,
    perform: Option<unsafe extern "C" fn(info: *mut c_void)>,
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    fn CFRelease(cf: CFTypeRef);
    fn CFRunLoopGetCurrent() -> CFRunLoopRef;
    fn CFRunLoopRun();
    fn CFRunLoopStop(rl: CFRunLoopRef);
    fn CFRunLoopWakeUp(rl: CFRunLoopRef);
    fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFRunLoopRemoveSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFRunLoopSourceCreate(
        allocator: CFTypeRef,
        order: CFIndex,
        context: *const CFRunLoopSourceContext,
    ) -> CFRunLoopSourceRef;
    fn CFRunLoopSourceSignal(source: CFRunLoopSourceRef);
    static kCFRunLoopCommonModes: CFStringRef;
}

unsafe extern "C" fn stop_current_run_loop(_info: *mut c_void) {
    CFRunLoopStop(CFRunLoopGetCurrent());
}

struct StopRunLoopGuard {
    done: Arc<AtomicBool>,
    run_loop: usize,
    source: usize,
}

impl Drop for StopRunLoopGuard {
    fn drop(&mut self) {
        // Store `done` before signaling the version-0 source so the run-loop
        // thread either skips entering `CFRunLoopRun()` or wakes immediately
        // and runs `stop_current_run_loop`.
        self.done.store(true, Ordering::Release);
        let run_loop = self.run_loop as CFRunLoopRef;
        let source = self.source as CFRunLoopSourceRef;
        unsafe {
            CFRunLoopSourceSignal(source);
            CFRunLoopWakeUp(run_loop);
            CFRelease(source);
            CFRelease(run_loop);
        }
    }
}

/// Runs `work` on a dedicated thread while pumping the calling thread's
/// `CFRunLoop` until `work` finishes (or panics).
///
/// When called from `fn main()`, the calling thread is the OS main thread, so
/// `CFRunLoopGetCurrent()` is `CFRunLoopGetMain()`.
pub(crate) fn run_with_current_run_loop<F, T>(work: F) -> T
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    let run_loop = unsafe { CFRunLoopGetCurrent() };
    let context = CFRunLoopSourceContext {
        version: 0,
        info: std::ptr::null_mut(),
        retain: None,
        release: None,
        copy_description: None,
        equal: None,
        hash: None,
        schedule: None,
        cancel: None,
        perform: Some(stop_current_run_loop),
    };
    let source = unsafe { CFRunLoopSourceCreate(std::ptr::null(), 0, &context) };
    if source.is_null() {
        // Fallback: if CoreFoundation failed to allocate a wake source, run
        // directly instead of aborting startup.
        return work();
    }

    unsafe {
        CFRunLoopAddSource(run_loop, source, kCFRunLoopCommonModes);
        CFRetain(run_loop);
        CFRetain(source);
    }

    let done = Arc::new(AtomicBool::new(false));
    let guard = StopRunLoopGuard {
        done: Arc::clone(&done),
        run_loop: run_loop as usize,
        source: source as usize,
    };

    let spawn_result = std::thread::Builder::new()
        .name("host-core-tokio".into())
        .spawn(move || {
            let _stop_guard = guard;
            work()
        });

    let handle = match spawn_result {
        Ok(handle) => handle,
        Err(_) => {
            // Spawning failed; `guard` was already dropped on spawn error and
            // released the extra retains, so clean up our source and run inline.
            unsafe {
                CFRunLoopRemoveSource(run_loop, source, kCFRunLoopCommonModes);
                CFRelease(source);
            }
            panic!("failed to spawn host-core worker thread");
        }
    };

    while !done.load(Ordering::Acquire) {
        unsafe {
            CFRunLoopRun();
        }
    }

    unsafe {
        CFRunLoopRemoveSource(run_loop, source, kCFRunLoopCommonModes);
        CFRelease(source);
    }

    match handle.join() {
        Ok(value) => value,
        Err(payload) => std::panic::resume_unwind(payload),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;

    #[test]
    fn returns_immediately_when_worker_finishes_before_run_loop_sleeps() {
        let value = run_with_current_run_loop(|| 42usize);
        assert_eq!(value, 42);
    }

    #[test]
    fn stops_cleanly_after_delayed_worker_completion() {
        let value = run_with_current_run_loop(|| {
            std::thread::sleep(Duration::from_millis(25));
            "done"
        });
        assert_eq!(value, "done");
    }

    #[test]
    fn propagates_worker_panic_without_deadlocking_run_loop() {
        let result = std::panic::catch_unwind(|| {
            run_with_current_run_loop(|| -> () {
                std::thread::sleep(Duration::from_millis(10));
                panic!("simulated worker failure");
            });
        });
        assert!(result.is_err());
    }

    #[test]
    fn pumps_active_run_loop_sources_while_worker_runs() {
        static DELIVERED: AtomicUsize = AtomicUsize::new(0);
        unsafe extern "C" fn bump(_info: *mut c_void) {
            DELIVERED.fetch_add(1, Ordering::SeqCst);
        }

        // Verify a second version-0 source attached to the same run loop fires
        // while the worker is executing, proving the loop actively dispatches
        // events instead of staying blocked.
        DELIVERED.store(0, Ordering::SeqCst);

        let rl = unsafe { CFRunLoopGetCurrent() };
        let ctx = CFRunLoopSourceContext {
            version: 0,
            info: std::ptr::null_mut(),
            retain: None,
            release: None,
            copy_description: None,
            equal: None,
            hash: None,
            schedule: None,
            cancel: None,
            perform: Some(bump),
        };
        let extra = unsafe { CFRunLoopSourceCreate(std::ptr::null(), 0, &ctx) };
        assert!(!extra.is_null());
        unsafe {
            CFRunLoopAddSource(rl, extra, kCFRunLoopCommonModes);
        }
        let rl_addr = rl as usize;
        let extra_addr = extra as usize;

        let delivered = run_with_current_run_loop(move || {
            std::thread::sleep(Duration::from_millis(10));
            unsafe {
                CFRunLoopSourceSignal(extra_addr as CFRunLoopSourceRef);
                CFRunLoopWakeUp(rl_addr as CFRunLoopRef);
            }
            for _ in 0..50 {
                if DELIVERED.load(Ordering::SeqCst) > 0 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            DELIVERED.load(Ordering::SeqCst)
        });

        unsafe {
            CFRunLoopRemoveSource(rl, extra, kCFRunLoopCommonModes);
            CFRelease(extra);
        }
        assert_eq!(delivered, 1);
    }
}
