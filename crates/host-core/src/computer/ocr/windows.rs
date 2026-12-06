//! Windows native OCR backed by WinRT `Windows.Media.Ocr.OcrEngine`.
//!
//! Decodes raw PNG bytes in memory through `BitmapDecoder` and invokes the user
//! profile OCR engine with zero external binaries or model weights.

use windows::Graphics::Imaging::BitmapDecoder;
use windows::Media::Ocr::OcrEngine;
use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

use super::OcrBox;
use crate::computer::Rect;

struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    fn enter() -> Self {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self {
            should_uninit: hr.is_ok() && hr != RPC_E_CHANGED_MODE,
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe { CoUninitialize() };
        }
    }
}

pub(super) fn recognize_png(png_bytes: &[u8]) -> Result<Vec<OcrBox>, String> {
    let _com = ComGuard::enter();

    let stream = InMemoryRandomAccessStream::new().map_err(|e| format!("OCR stream init: {e}"))?;
    let writer =
        DataWriter::CreateDataWriter(&stream).map_err(|e| format!("OCR data writer: {e}"))?;
    writer
        .WriteBytes(png_bytes)
        .map_err(|e| format!("OCR write bytes: {e}"))?;
    writer
        .StoreAsync()
        .map_err(|e| format!("OCR store async: {e}"))?
        .join()
        .map_err(|e| format!("OCR store await: {e}"))?;
    writer
        .FlushAsync()
        .map_err(|e| format!("OCR flush async: {e}"))?
        .join()
        .map_err(|e| format!("OCR flush await: {e}"))?;
    let _ = writer.DetachStream();
    stream
        .Seek(0)
        .map_err(|e| format!("OCR stream seek: {e}"))?;

    let decoder = BitmapDecoder::CreateAsync(&stream)
        .map_err(|e| format!("OCR decoder create: {e}"))?
        .join()
        .map_err(|e| format!("OCR decoder await: {e}"))?;
    let img_w = f64::from(
        decoder
            .PixelWidth()
            .map_err(|e| format!("OCR width: {e}"))?,
    );
    let img_h = f64::from(
        decoder
            .PixelHeight()
            .map_err(|e| format!("OCR height: {e}"))?,
    );
    if img_w < 1.0 || img_h < 1.0 {
        return Ok(Vec::new());
    }

    let bitmap = decoder
        .GetSoftwareBitmapAsync()
        .map_err(|e| format!("OCR bitmap create: {e}"))?
        .join()
        .map_err(|e| format!("OCR bitmap await: {e}"))?;

    let engine = OcrEngine::TryCreateFromUserProfileLanguages()
        .map_err(|e| format!("Windows OCR engine unavailable: {e}"))?;
    let result = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| format!("OCR recognize start: {e}"))?
        .join()
        .map_err(|e| format!("OCR recognize await: {e}"))?;

    let lines = result.Lines().map_err(|e| format!("OCR lines: {e}"))?;
    let mut out = Vec::new();
    for line in lines {
        let text = line
            .Text()
            .map(|value| value.to_string())
            .unwrap_or_default();
        if text.trim().is_empty() {
            continue;
        }
        let Ok(words) = line.Words() else {
            continue;
        };
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for word in words {
            let Ok(rect) = word.BoundingRect() else {
                continue;
            };
            let x0 = f64::from(rect.X);
            let y0 = f64::from(rect.Y);
            let x1 = x0 + f64::from(rect.Width);
            let y1 = y0 + f64::from(rect.Height);
            if x0 < min_x {
                min_x = x0;
            }
            if y0 < min_y {
                min_y = y0;
            }
            if x1 > max_x {
                max_x = x1;
            }
            if y1 > max_y {
                max_y = y1;
            }
        }
        if !min_x.is_finite() || max_x <= min_x || max_y <= min_y {
            continue;
        }
        out.push(OcrBox {
            text,
            bounds: Rect {
                x: (min_x / img_w).clamp(0.0, 1.0),
                y: (min_y / img_h).clamp(0.0, 1.0),
                width: ((max_x - min_x) / img_w).clamp(0.0, 1.0),
                height: ((max_y - min_y) / img_h).clamp(0.0, 1.0),
            },
            confidence: None,
        });
    }
    Ok(out)
}
