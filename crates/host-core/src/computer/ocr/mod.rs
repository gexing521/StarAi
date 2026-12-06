//! OS-native zero-model OCR fallback for computer use.
//!
//! When a target application exposes a sparse accessibility tree (e.g. WeChat,
//! Feishu, Qt/DirectUI, or canvas-rendered surfaces), host-core runs the OS
//! built-in OCR engine — Apple Vision on macOS, `Windows.Media.Ocr` on Windows —
//! against the granted window's PNG capture and returns normalized `0..1`
//! top-left bounding boxes so the capture pipeline can merge clickable text
//! badges into the Set-of-Mark overlay without shipping any ML weights.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

use serde::{Deserialize, Serialize};

use super::{truncate_label, Rect};

/// Maximum PNG payload size accepted by `computer.ocr` (16 MiB).
pub const MAX_OCR_IMAGE_BYTES: usize = 16 * 1024 * 1024;
/// Maximum OCR text boxes returned per frame so dense pages stay bounded.
pub const MAX_OCR_BOXES: usize = 200;

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrBox {
    pub text: String,
    /// Normalized `[0, 1]` coordinates with top-left origin.
    pub bounds: Rect,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f32>,
}

/// Convert a bottom-left normalized rectangle (Apple Vision convention) into a
/// top-left normalized `[0, 1]` rectangle.
pub(crate) fn vision_box_to_top_left(x: f64, y: f64, width: f64, height: f64) -> Option<Rect> {
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return None;
    }
    let clamped_x = x.clamp(0.0, 1.0);
    let clamped_bottom = y.clamp(0.0, 1.0);
    let clamped_w = width.clamp(0.0, 1.0 - clamped_x);
    let clamped_h = height.clamp(0.0, 1.0 - clamped_bottom);
    let top_y = (1.0 - clamped_bottom - clamped_h).clamp(0.0, 1.0);
    if clamped_w <= 0.0 || clamped_h <= 0.0 {
        return None;
    }
    Some(Rect {
        x: clamped_x,
        y: top_y,
        width: clamped_w,
        height: clamped_h,
    })
}

/// Normalize, clamp, and bound raw platform OCR boxes.
pub(crate) fn sanitize_boxes(raw: Vec<OcrBox>) -> Vec<OcrBox> {
    let mut out = Vec::new();
    for item in raw {
        if out.len() >= MAX_OCR_BOXES {
            break;
        }
        let cleaned = item.text.split_whitespace().collect::<Vec<_>>().join(" ");
        let text = truncate_label(&cleaned);
        if text.is_empty() {
            continue;
        }
        let b = item.bounds;
        if !b.x.is_finite() || !b.y.is_finite() || !b.width.is_finite() || !b.height.is_finite() {
            continue;
        }
        let x = b.x.clamp(0.0, 1.0);
        let y = b.y.clamp(0.0, 1.0);
        let width = b.width.clamp(0.0, 1.0 - x);
        let height = b.height.clamp(0.0, 1.0 - y);
        if width <= 0.0 || height <= 0.0 {
            continue;
        }
        let confidence = item
            .confidence
            .filter(|c| c.is_finite())
            .map(|c| c.clamp(0.0, 1.0));
        out.push(OcrBox {
            text,
            bounds: Rect {
                x,
                y,
                width,
                height,
            },
            confidence,
        });
    }
    out
}

/// Run OS-native OCR on raw PNG bytes. Returns an empty vector on platforms
/// without a native OCR backend.
pub fn recognize_png(png_bytes: &[u8]) -> Result<Vec<OcrBox>, String> {
    if png_bytes.len() < PNG_MAGIC.len() || &png_bytes[..PNG_MAGIC.len()] != PNG_MAGIC {
        return Err("invalid PNG image payload".into());
    }
    if png_bytes.len() > MAX_OCR_IMAGE_BYTES {
        return Err("OCR image exceeds size limit".into());
    }
    #[cfg(target_os = "macos")]
    {
        macos::recognize_png(png_bytes).map(sanitize_boxes)
    }
    #[cfg(target_os = "windows")]
    {
        windows::recognize_png(png_bytes).map(sanitize_boxes)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Ok(Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vision_coordinates_flip_vertical_axis_cleanly() {
        let converted = vision_box_to_top_left(0.1, 0.75, 0.3, 0.1).expect("rect");
        assert!((converted.x - 0.1).abs() < 1e-6);
        assert!((converted.y - 0.15).abs() < 1e-6);
        assert!((converted.width - 0.3).abs() < 1e-6);
        assert!((converted.height - 0.1).abs() < 1e-6);
        assert!(vision_box_to_top_left(f64::NAN, 0.0, 0.1, 0.1).is_none());
        assert!(vision_box_to_top_left(0.1, 0.1, 0.0, 0.1).is_none());
    }

    #[test]
    fn sanitize_boxes_strips_whitespace_clamps_bounds_and_caps_count() {
        let raw = vec![
            OcrBox {
                text: "   ".into(),
                bounds: Rect {
                    x: 0.1,
                    y: 0.1,
                    width: 0.2,
                    height: 0.1,
                },
                confidence: Some(0.9),
            },
            OcrBox {
                text: "  Save\n  File  ".into(),
                bounds: Rect {
                    x: -0.2,
                    y: 0.5,
                    width: 1.5,
                    height: 0.2,
                },
                confidence: Some(1.4),
            },
        ];
        let clean = sanitize_boxes(raw);
        assert_eq!(clean.len(), 1);
        assert_eq!(clean[0].text, "Save File");
        assert_eq!(clean[0].bounds.x, 0.0);
        assert_eq!(clean[0].bounds.width, 1.0);
        assert_eq!(clean[0].confidence, Some(1.0));
    }

    #[test]
    fn recognize_png_rejects_non_png_and_oversized_payloads() {
        assert!(recognize_png(b"not a png").is_err());
        assert!(recognize_png(&[]).is_err());
    }
}
