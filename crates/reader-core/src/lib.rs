//! Lilyzono's pure Reader and Layer Editor processing: pixel adjustments,
//! video cropping, QR encoding, chapter seam/scan matching, search intel,
//! queue state/cost planning, library collection logic, and window translation framing.

pub mod archive;
pub mod backup;
pub mod bubble_geometry;
pub mod enhance;
pub mod fit;
pub mod library_collection;
pub mod live_tab;
pub mod personal_collection;
pub mod qr;
pub mod queue_cost;
pub mod queue_state;
pub mod scan;
pub mod scan_matcher;
pub mod scan_review;
pub mod scan_seams;
pub mod search_intel;
pub mod text_norm;
pub mod video_crop;
pub mod window_reader;

pub const ABI_VERSION: u32 = 1;
