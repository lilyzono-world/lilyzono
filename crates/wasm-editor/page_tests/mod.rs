//! Tests of the functions Studio calls, on small drawn pages: pixels go in
//! through the same buffers as from the browser and the result is read back.

mod balloons;
mod containment;
mod effects;
mod lettering;
mod masks;
mod probes;
mod repair;
mod selected_ink;
mod tools;

use crate::imaging::{prepare_image_mask, prepare_rgba};
use crate::translation::{json_pointer, page_json, prepare_json};
use serde_json::Value;

/// The values behind a pointer the page core returned.
fn read<T: Copy>(ptr: *const T, len: usize) -> Vec<T> {
    assert!(!ptr.is_null());
    // The core returned `ptr` for a buffer of at least `len` values.
    unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec()
}

/// Copies values into a buffer the page core prepared for them.
fn write<T: Copy>(ptr: *mut T, values: &[T]) {
    assert!(!ptr.is_null());
    unsafe { std::slice::from_raw_parts_mut(ptr, values.len()) }.copy_from_slice(values);
}

#[derive(Clone)]
struct Page {
    width: usize,
    height: usize,
    rgba: Vec<u8>,
}

impl Page {
    fn new(width: usize, height: usize, shade: u8) -> Self {
        Self::drawn(width, height, |_, _| shade)
    }

    fn drawn(width: usize, height: usize, shade: impl Fn(usize, usize) -> u8) -> Self {
        let rgba = (0..width * height)
            .flat_map(|i| {
                let v = shade(i % width, i / width);
                [v, v, v, 255]
            })
            .collect();
        Self {
            width,
            height,
            rgba,
        }
    }

    /// A mask that selects the pixels `on` accepts.
    fn mask(width: usize, height: usize, on: impl Fn(usize, usize) -> bool) -> Self {
        let rgba = (0..width * height)
            .flat_map(|i| [0, 0, 0, if on(i % width, i / width) { 255 } else { 0 }])
            .collect();
        Self {
            width,
            height,
            rgba,
        }
    }

    /// An RGBA result of the core with this page's size.
    fn result(&self, ptr: *const u8) -> Self {
        Self {
            width: self.width,
            height: self.height,
            rgba: read(ptr, self.rgba.len()),
        }
    }

    fn dot(&mut self, x: usize, y: usize, shade: u8) {
        self.rgba[4 * (y * self.width + x)..][..3].fill(shade);
    }

    /// Fills `[left, top, right, bottom)`.
    fn rect(&mut self, [left, top, right, bottom]: [usize; 4], shade: u8) {
        for y in top..bottom {
            for x in left..right {
                self.dot(x, y, shade);
            }
        }
    }

    fn pixel(&self, x: usize, y: usize) -> [u8; 4] {
        self.rgba[4 * (y * self.width + x)..][..4]
            .try_into()
            .unwrap()
    }

    fn shade(&self, x: usize, y: usize) -> u8 {
        self.pixel(x, y)[0]
    }

    fn alpha(&self, x: usize, y: usize) -> u8 {
        self.pixel(x, y)[3]
    }

    /// Makes this the page the core works on.
    fn load(&self) -> *const u8 {
        let ptr = prepare_rgba(self.width * self.height);
        write(ptr, &self.rgba);
        ptr
    }

    /// Makes this the mask the core works on.
    fn load_mask(&self) -> *const u8 {
        let ptr = prepare_image_mask(self.width * self.height);
        write(ptr, &self.rgba);
        ptr
    }
}

/// A JSON operation of the page core, with every number as f64 so that
/// 24 and 24.0 compare equal.
fn json(operation: u32, input: &Value) -> Value {
    let data = serde_json::to_vec(input).unwrap();
    write(prepare_json(data.len()), &data);
    let len = page_json(operation);
    assert_ne!(len, 0, "operation {operation} failed");
    floats(serde_json::from_slice(&read(json_pointer(), len)).unwrap())
}

fn floats(value: Value) -> Value {
    match value {
        Value::Number(n) => n.as_f64().unwrap().into(),
        Value::Array(items) => items.into_iter().map(floats).collect(),
        Value::Object(map) => map.into_iter().map(|(k, v)| (k, floats(v))).collect(),
        other => other,
    }
}
