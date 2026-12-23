use super::imaging::with_rgba;
use lilyzono_pipeline::studio;

/// Find the span around the source anchor between continuous panel rules.
#[unsafe(no_mangle)]
pub extern "C" fn sfx_panel_span(width: usize, height: usize, anchor: usize) -> u32 {
    with_rgba(|rgba| studio::sfx_panel_span(rgba, width, height, anchor))
}
