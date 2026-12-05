//! Pure message-coordinate validation, exercised on every CI platform.
#![allow(dead_code)]
use super::backend::DesktopError;

pub(super) fn screen_point(x: f64, y: f64) -> Result<(i32, i32), DesktopError> {
    if !x.is_finite()
        || !y.is_finite()
        || x.round() < i32::MIN as f64
        || x.round() > i32::MAX as f64
        || y.round() < i32::MIN as f64
        || y.round() > i32::MAX as f64
    {
        return Err(DesktopError::NotActionable);
    }
    Ok((x.round() as i32, y.round() as i32))
}

pub(super) fn pack_point(x: i32, y: i32) -> Result<isize, DesktopError> {
    let x = i16::try_from(x).map_err(|_| DesktopError::NotActionable)?;
    let y = i16::try_from(y).map_err(|_| DesktopError::NotActionable)?;
    Ok(((x as u16 as u32) | ((y as u16 as u32) << 16)) as isize)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn negative_monitor_and_client_coordinates_roundtrip() {
        for (x, y) in [(-1920, -1080), (0, 0), (32767, -32768), (1920, 1080)] {
            let encoded = pack_point(x, y).unwrap() as u32;
            assert_eq!(
                (
                    encoded as u16 as i16 as i32,
                    (encoded >> 16) as u16 as i16 as i32
                ),
                (x, y)
            );
        }
    }
    #[test]
    fn invalid_coordinates_are_refused_instead_of_wrapping_to_another_control() {
        assert!(pack_point(32768, 0).is_err());
        assert!(pack_point(0, -32769).is_err());
        for n in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX] {
            assert!(screen_point(n, 0.0).is_err());
        }
        assert_eq!(screen_point(-12.6, 14.4).unwrap(), (-13, 14));
    }
}
