//! Lilyzono's page processing in one place. Studio's WebAssembly core
//! (crates/wasm-editor) wraps it for the browser, and the Windows app's
//! engine (crates/engine) calls it natively, so a page comes out the same
//! either way. Nothing here touches the browser, the file system or a model
//! runtime: callers pass pixels and model outputs in, and get results back.

pub mod archive;
#[cfg(not(target_family = "wasm"))]
pub mod chapter_scan;
pub mod cleanup;
mod components;
pub mod detections;
pub mod evidence;
pub mod find;
pub mod font_names;
pub mod highres;
pub mod lettering;
pub mod ocr;
pub mod pdf;
pub mod project;
pub mod quality;
pub mod reading_order;
pub mod request;
pub mod room_drag;
pub mod scene;
pub mod strip;
pub mod studio;
pub mod window_frames;

/// The image types this crate takes and returns.
pub use image;
