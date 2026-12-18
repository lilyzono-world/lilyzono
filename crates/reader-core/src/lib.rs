//! Lilyzono's pure Reader and Layer Editor processing: pixel adjustments,
//! video cropping, QR encoding, chapter seam/scan matching, search intel,
//! queue state/cost planning, and library collection logic.

pub mod bubble_geometry;
pub mod enhance;
pub mod fit;
pub mod layer_pixels;
pub mod qr;
pub mod scan_matcher;
pub mod scan_seams;
pub mod video_crop;

pub const ABI_VERSION: u32 = 1;
