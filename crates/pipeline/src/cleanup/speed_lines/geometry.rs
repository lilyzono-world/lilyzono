//! Points and directions in the plane.

pub(super) type Point = (f64, f64);

pub(super) fn sub(a: Point, b: Point) -> Point {
    (a.0 - b.0, a.1 - b.1)
}
pub(super) fn along(p: Point, d: Point, t: f64) -> Point {
    (p.0 + d.0 * t, p.1 + d.1 * t)
}
pub(super) fn dot(a: Point, b: Point) -> f64 {
    a.0 * b.0 + a.1 * b.1
}
pub(super) fn cross(a: Point, b: Point) -> f64 {
    a.0 * b.1 - a.1 * b.0
}
pub(super) fn length(a: Point) -> f64 {
    dot(a, a).sqrt()
}
