//! macOS native OCR backed by Apple's `Vision.framework` (`VNRecognizeTextRequest`).
//!
//! Uses direct Objective-C runtime FFI (matching `macos/ffi.rs`) so zero extra
//! Rust crates or bundled ML weights are required. Runs synchronously inside an
//! explicit autorelease pool and releases all `init`-owned Objective-C objects.

use std::ffi::{c_char, c_void, CStr};

use super::{vision_box_to_top_left, OcrBox};

type Id = *mut c_void;
type Sel = *mut c_void;
type Class = *mut c_void;
type Bool = i8;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct NsPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct NsSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct NsRect {
    origin: NsPoint,
    size: NsSize,
}

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> Class;
    fn sel_registerName(name: *const c_char) -> Sel;
    fn objc_autoreleasePoolPush() -> *mut c_void;
    fn objc_autoreleasePoolPop(pool: *mut c_void);
    fn objc_msgSend();
    #[cfg(target_arch = "x86_64")]
    fn objc_msgSend_stret();
}

#[link(name = "Foundation", kind = "framework")]
extern "C" {}

#[link(name = "Vision", kind = "framework")]
extern "C" {}

struct AutoreleasePool(*mut c_void);

impl AutoreleasePool {
    fn new() -> Self {
        // SAFETY: paired with `objc_autoreleasePoolPop` on drop.
        Self(unsafe { objc_autoreleasePoolPush() })
    }
}

impl Drop for AutoreleasePool {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: popped in LIFO order on the same thread that pushed it.
            unsafe { objc_autoreleasePoolPop(self.0) };
        }
    }
}

struct OwnedObj(Id);

impl OwnedObj {
    fn new(ptr: Id) -> Option<Self> {
        if ptr.is_null() {
            None
        } else {
            Some(Self(ptr))
        }
    }

    fn as_ptr(&self) -> Id {
        self.0
    }
}

impl Drop for OwnedObj {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `OwnedObj` only wraps `+1` owning Objective-C instances.
            unsafe {
                let release: unsafe extern "C" fn(Id, Sel) =
                    std::mem::transmute(objc_msgSend as *const ());
                release(self.0, sel(c"release"));
            }
        }
    }
}

#[inline]
unsafe fn cls(name: &CStr) -> Class {
    objc_getClass(name.as_ptr())
}

#[inline]
unsafe fn sel(name: &CStr) -> Sel {
    sel_registerName(name.as_ptr())
}

#[inline]
unsafe fn msg_id(obj: Id, selector: Sel) -> Id {
    let f: unsafe extern "C" fn(Id, Sel) -> Id = std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector)
}

#[inline]
unsafe fn msg_id_1(obj: Id, selector: Sel, arg1: Id) -> Id {
    let f: unsafe extern "C" fn(Id, Sel, Id) -> Id = std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector, arg1)
}

#[inline]
unsafe fn msg_id_2(obj: Id, selector: Sel, arg1: Id, arg2: Id) -> Id {
    let f: unsafe extern "C" fn(Id, Sel, Id, Id) -> Id =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector, arg1, arg2)
}

#[inline]
unsafe fn msg_usize(obj: Id, selector: Sel) -> usize {
    let f: unsafe extern "C" fn(Id, Sel) -> usize = std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector)
}

#[inline]
unsafe fn msg_id_usize(obj: Id, selector: Sel, arg1: usize) -> Id {
    let f: unsafe extern "C" fn(Id, Sel, usize) -> Id =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector, arg1)
}

#[inline]
unsafe fn msg_f32(obj: Id, selector: Sel) -> f32 {
    let f: unsafe extern "C" fn(Id, Sel) -> f32 = std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector)
}

#[inline]
unsafe fn msg_bool_sel(obj: Id, selector: Sel, target: Sel) -> Bool {
    let f: unsafe extern "C" fn(Id, Sel, Sel) -> Bool =
        std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector, target)
}

#[inline]
unsafe fn msg_void_bool(obj: Id, selector: Sel, value: Bool) {
    let f: unsafe extern "C" fn(Id, Sel, Bool) = std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector, value);
}

#[inline]
unsafe fn msg_void_isize(obj: Id, selector: Sel, value: isize) {
    let f: unsafe extern "C" fn(Id, Sel, isize) = std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector, value);
}

#[inline]
unsafe fn msg_void_id(obj: Id, selector: Sel, value: Id) {
    let f: unsafe extern "C" fn(Id, Sel, Id) = std::mem::transmute(objc_msgSend as *const ());
    f(obj, selector, value);
}

#[inline]
unsafe fn msg_rect(obj: Id, selector: Sel) -> NsRect {
    #[cfg(target_arch = "x86_64")]
    {
        let mut rect = NsRect::default();
        let f: unsafe extern "C" fn(*mut NsRect, Id, Sel) =
            std::mem::transmute(objc_msgSend_stret as *const ());
        f(&mut rect as *mut NsRect, obj, selector);
        rect
    }
    #[cfg(not(target_arch = "x86_64"))]
    {
        let f: unsafe extern "C" fn(Id, Sel) -> NsRect =
            std::mem::transmute(objc_msgSend as *const ());
        f(obj, selector)
    }
}

unsafe fn nsstring(value: &CStr) -> Id {
    let ns_string = cls(c"NSString");
    let f: unsafe extern "C" fn(Id, Sel, *const c_char) -> Id =
        std::mem::transmute(objc_msgSend as *const ());
    f(ns_string, sel(c"stringWithUTF8String:"), value.as_ptr())
}

unsafe fn nsstring_to_rust(obj: Id) -> Option<String> {
    if obj.is_null() {
        return None;
    }
    let f: unsafe extern "C" fn(Id, Sel) -> *const c_char =
        std::mem::transmute(objc_msgSend as *const ());
    let c_ptr = f(obj, sel(c"UTF8String"));
    if c_ptr.is_null() {
        return None;
    }
    CStr::from_ptr(c_ptr).to_str().ok().map(str::to_string)
}

pub(super) fn recognize_png(png_bytes: &[u8]) -> Result<Vec<OcrBox>, String> {
    let _pool = AutoreleasePool::new();
    // SAFETY: all Objective-C selectors, classes, and argument signatures match
    // Apple's public Foundation and Vision frameworks. Owning `init*` results
    // are wrapped in `OwnedObj` and autoreleased temporaries drain with `_pool`.
    unsafe {
        let ns_data_cls = cls(c"NSData");
        let ns_dict_cls = cls(c"NSDictionary");
        let ns_array_cls = cls(c"NSArray");
        let handler_cls = cls(c"VNImageRequestHandler");
        let request_cls = cls(c"VNRecognizeTextRequest");
        if ns_data_cls.is_null()
            || ns_dict_cls.is_null()
            || ns_array_cls.is_null()
            || handler_cls.is_null()
            || request_cls.is_null()
        {
            return Err("Apple Vision framework unavailable".into());
        }

        let data_with_bytes: unsafe extern "C" fn(Id, Sel, *const c_void, usize) -> Id =
            std::mem::transmute(objc_msgSend as *const ());
        let ns_data = data_with_bytes(
            ns_data_cls,
            sel(c"dataWithBytes:length:"),
            png_bytes.as_ptr() as *const c_void,
            png_bytes.len(),
        );
        if ns_data.is_null() {
            return Err("failed to allocate NSData for OCR".into());
        }

        let empty_opts = msg_id(ns_dict_cls, sel(c"dictionary"));
        let handler_alloc = msg_id(handler_cls, sel(c"alloc"));
        let handler = OwnedObj::new(msg_id_2(
            handler_alloc,
            sel(c"initWithData:options:"),
            ns_data,
            empty_opts,
        ))
        .ok_or_else(|| "failed to create VNImageRequestHandler".to_string())?;

        let req_alloc = msg_id(request_cls, sel(c"alloc"));
        let request = OwnedObj::new(msg_id(req_alloc, sel(c"init")))
            .ok_or_else(|| "failed to create VNRecognizeTextRequest".to_string())?;

        // VNRequestTextRecognitionLevelAccurate = 0
        msg_void_isize(request.as_ptr(), sel(c"setRecognitionLevel:"), 0);
        msg_void_bool(request.as_ptr(), sel(c"setUsesLanguageCorrection:"), 1);

        // Configure CJK + English explicitly and enable automatic detection on macOS 13+.
        let lang_objs = [
            nsstring(c"zh-Hans"),
            nsstring(c"en-US"),
            nsstring(c"zh-Hant"),
        ];
        if lang_objs.iter().all(|ptr| !ptr.is_null()) {
            let array_with_objs: unsafe extern "C" fn(Id, Sel, *const Id, usize) -> Id =
                std::mem::transmute(objc_msgSend as *const ());
            let langs = array_with_objs(
                ns_array_cls,
                sel(c"arrayWithObjects:count:"),
                lang_objs.as_ptr(),
                lang_objs.len(),
            );
            if !langs.is_null() {
                msg_void_id(request.as_ptr(), sel(c"setRecognitionLanguages:"), langs);
            }
        }
        let auto_detect_sel = sel(c"setAutomaticallyDetectsLanguage:");
        if msg_bool_sel(
            request.as_ptr(),
            sel(c"respondsToSelector:"),
            auto_detect_sel,
        ) != 0
        {
            msg_void_bool(request.as_ptr(), auto_detect_sel, 1);
        }

        let requests = msg_id_1(ns_array_cls, sel(c"arrayWithObject:"), request.as_ptr());
        if requests.is_null() {
            return Err("failed to build Vision request list".into());
        }

        let mut error_obj: Id = std::ptr::null_mut();
        let perform: unsafe extern "C" fn(Id, Sel, Id, *mut Id) -> Bool =
            std::mem::transmute(objc_msgSend as *const ());
        let ok = perform(
            handler.as_ptr(),
            sel(c"performRequests:error:"),
            requests,
            &mut error_obj as *mut Id,
        );
        if ok == 0 {
            let reason = if !error_obj.is_null() {
                let desc = msg_id(error_obj, sel(c"localizedDescription"));
                nsstring_to_rust(desc).unwrap_or_else(|| "Vision OCR failed".into())
            } else {
                "Vision OCR failed".into()
            };
            return Err(reason);
        }

        let results = msg_id(request.as_ptr(), sel(c"results"));
        if results.is_null() {
            return Ok(Vec::new());
        }
        let count = msg_usize(results, sel(c"count"));
        let mut boxes = Vec::with_capacity(count);
        for index in 0..count {
            let obs = msg_id_usize(results, sel(c"objectAtIndex:"), index);
            if obs.is_null() {
                continue;
            }
            let candidates = msg_id_usize(obs, sel(c"topCandidates:"), 1);
            if candidates.is_null() || msg_usize(candidates, sel(c"count")) == 0 {
                continue;
            }
            let top = msg_id_usize(candidates, sel(c"objectAtIndex:"), 0);
            if top.is_null() {
                continue;
            }
            let text_obj = msg_id(top, sel(c"string"));
            let Some(text) = nsstring_to_rust(text_obj) else {
                continue;
            };
            let confidence = msg_f32(top, sel(c"confidence"));
            let rect = msg_rect(obs, sel(c"boundingBox"));
            let Some(bounds) = vision_box_to_top_left(
                rect.origin.x,
                rect.origin.y,
                rect.size.width,
                rect.size.height,
            ) else {
                continue;
            };
            boxes.push(OcrBox {
                text,
                bounds,
                confidence: Some(confidence),
            });
        }
        Ok(boxes)
    }
}

#[cfg(test)]
mod tests {
    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = 0xffff_ffffu32;
        for &b in bytes {
            crc ^= u32::from(b);
            for _ in 0..8 {
                crc = if (crc & 1) != 0 {
                    (crc >> 1) ^ 0xedb8_8320
                } else {
                    crc >> 1
                };
            }
        }
        !crc
    }

    fn adler32(bytes: &[u8]) -> u32 {
        let mut a = 1u32;
        let mut b = 0u32;
        for &byte in bytes {
            a = (a + u32::from(byte)) % 65_521;
            b = (b + a) % 65_521;
        }
        (b << 16) | a
    }

    fn png_chunk(kind: &[u8; 4], data: &[u8], out: &mut Vec<u8>) {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let start = out.len();
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let crc = crc32(&out[start..]);
        out.extend_from_slice(&crc.to_be_bytes());
    }

    fn encode_rgb_png(width: u32, height: u32, rgb: &[u8]) -> Vec<u8> {
        let mut raw = Vec::with_capacity((width as usize * 3 + 1) * height as usize);
        for y in 0..height as usize {
            raw.push(0); // filter: none
            let row = y * width as usize * 3;
            raw.extend_from_slice(&rgb[row..row + width as usize * 3]);
        }
        // Valid zlib stream using uncompressed DEFLATE blocks.
        let mut zlib = vec![0x78, 0x01];
        let mut offset = 0usize;
        while offset < raw.len() {
            let chunk_len = (raw.len() - offset).min(65_535);
            let is_final = u8::from(offset + chunk_len >= raw.len());
            zlib.push(is_final);
            let len_u16 = chunk_len as u16;
            zlib.extend_from_slice(&len_u16.to_le_bytes());
            zlib.extend_from_slice(&(!len_u16).to_le_bytes());
            zlib.extend_from_slice(&raw[offset..offset + chunk_len]);
            offset += chunk_len;
        }
        zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

        let mut png = Vec::from(*b"\x89PNG\r\n\x1a\n");
        let mut ihdr = Vec::with_capacity(13);
        ihdr.extend_from_slice(&width.to_be_bytes());
        ihdr.extend_from_slice(&height.to_be_bytes());
        ihdr.extend_from_slice(&[8, 2, 0, 0, 0]); // 8-bit RGB
        png_chunk(b"IHDR", &ihdr, &mut png);
        png_chunk(b"IDAT", &zlib, &mut png);
        png_chunk(b"IEND", &[], &mut png);
        png
    }

    #[test]
    fn apple_vision_recognizes_rendered_text_with_top_left_bounds() {
        // Render bold crisp "OPEN" near the top-left of a 400x200 white canvas.
        let width = 400usize;
        let height = 200usize;
        let mut rgb = vec![255u8; width * height * 3];
        let glyphs: [&[u8; 7]; 4] = [
            // O
            &[
                0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110,
            ],
            // P
            &[
                0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000,
            ],
            // E
            &[
                0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111,
            ],
            // N
            &[
                0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001,
            ],
        ];
        let scale = 8usize;
        let start_x = 40usize;
        let start_y = 24usize;
        for (ci, glyph) in glyphs.iter().enumerate() {
            let ox = start_x + ci * (6 * scale);
            for (row, bits) in glyph.iter().enumerate() {
                for col in 0..5usize {
                    if (bits & (1 << (4 - col))) != 0 {
                        for dy in 0..scale {
                            for dx in 0..scale {
                                let x = ox + col * scale + dx;
                                let y = start_y + row * scale + dy;
                                let idx = (y * width + x) * 3;
                                rgb[idx] = 0;
                                rgb[idx + 1] = 0;
                                rgb[idx + 2] = 0;
                            }
                        }
                    }
                }
            }
        }
        let png = encode_rgb_png(width as u32, height as u32, &rgb);
        let boxes = super::super::recognize_png(&png).expect("Vision OCR succeeded");
        let found = boxes
            .iter()
            .find(|b| b.text.to_ascii_uppercase().contains("OPEN"))
            .unwrap_or_else(|| panic!("expected OPEN in Vision OCR results, got: {boxes:?}"));
        // Rendered near the top (y ≈ 0.12..0.40), so flipped top-left y must be in upper half.
        assert!(
            found.bounds.y < 0.35 && found.bounds.x < 0.3,
            "unexpected bounds: {:?}",
            found.bounds
        );
    }
}
