//! Dragging a lettering box over the page: where the box goes, what it snaps
//! to, and how the text inside travels with it until the page has been laid
//! out again. Coordinates are fractions of the page.

use crate::cleanup::windows::Rect;
use crate::studio::snap_moved_box;

/// How close an edge or centre must come to another one to snap to it.
const SNAP_DISTANCE: f64 = 0.008;
/// Smallest side of a box, in page pixels.
const MIN_SIDE: f64 = 8.0;
/// Page pixels the pointer must travel before a press counts as a drag.
const MIN_TRAVEL: f64 = 2.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Grip {
    /// Drawing a new box from where the pointer went down.
    New,
    Move,
    /// Dragging a corner: the east or west, and the south or north edges.
    Corner {
        east: bool,
        south: bool,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Drop {
    /// Not far enough, or too small to be a box.
    Nothing,
    Changed,
    Added,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Dragged {
    pub box_: Rect,
    pub snap_x: Option<f64>,
    pub snap_y: Option<f64>,
}

/// Text taken off the page and shown at an offset from where it was drawn.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Lifted {
    /// A new number asks for the text of this line to be drawn on its own.
    pub id: u32,
    pub dx: f64,
    pub dy: f64,
}

#[derive(Clone, Copy, Debug)]
struct Press {
    grip: Grip,
    index: usize,
    room: Rect,
    start: (f64, f64),
    page: (f64, f64),
}

#[derive(Clone, Copy, Debug)]
struct Lift {
    id: u32,
    index: usize,
    /// Where the text was when it was taken off the page.
    from: Rect,
    /// Where the picture underneath has it.
    shown: Rect,
    now: Rect,
}

/// The drag on one page, and the text it has lifted.
#[derive(Debug, Default)]
pub struct RoomDrag {
    press: Option<Press>,
    lift: Option<Lift>,
    last_lift: u32,
}

fn moved(room: Rect, dx: f64, dy: f64) -> Rect {
    let dx = dx.clamp(-room.left, 1.0 - room.right);
    let dy = dy.clamp(-room.top, 1.0 - room.bottom);
    Rect::new(
        (room.left + dx).max(0.0),
        (room.top + dy).max(0.0),
        (room.right + dx).min(1.0),
        (room.bottom + dy).min(1.0),
    )
}

/// The two ends of a side after one of them is dragged to `target`.
fn resized(start: f64, end: f64, target: f64, extent: f64, upper: bool) -> (f64, f64) {
    let minimum = (end - start).min(MIN_SIDE / extent);
    if upper {
        (start, target.clamp(start + minimum, 1.0))
    } else {
        (target.clamp(0.0, end - minimum), end)
    }
}

fn drawn(a: (f64, f64), b: (f64, f64)) -> Rect {
    Rect::new(
        a.0.min(b.0).clamp(0.0, 1.0),
        a.1.min(b.1).clamp(0.0, 1.0),
        a.0.max(b.0).clamp(0.0, 1.0),
        a.1.max(b.1).clamp(0.0, 1.0),
    )
}

impl RoomDrag {
    /// `room` is the box under the pointer; `page` is the page size in pixels.
    pub fn press(
        &mut self,
        grip: Grip,
        index: usize,
        room: Rect,
        start: (f64, f64),
        page: (f64, f64),
    ) {
        self.press = Some(Press {
            grip,
            index,
            room,
            start,
            page,
        });
    }

    /// Nothing is being dragged and no text is off the page.
    pub fn is_idle(&self) -> bool {
        self.press.is_none() && self.lift.is_none()
    }

    pub fn lifted(&self) -> Option<Lifted> {
        self.lift.map(|lift| Lifted {
            id: lift.id,
            dx: lift.now.left - lift.from.left,
            dy: lift.now.top - lift.from.top,
        })
    }

    /// `peers` are the other boxes to snap to; none while snapping is off.
    pub fn drag(&mut self, to: (f64, f64), peers: &[Rect], snap: bool) -> Option<Dragged> {
        let press = self.press?;
        let dragged = press.dragged(to, peers, snap);
        if press.grip == Grip::Move && press.travelled(to) {
            self.carry_text(press, dragged.box_);
        }
        Some(dragged)
    }

    pub fn release(
        &mut self,
        to: (f64, f64),
        peers: &[Rect],
        snap: bool,
    ) -> (Drop, Option<Dragged>) {
        let dragged = self.drag(to, peers, snap);
        let (Some(press), Some(drag)) = (self.press.take(), dragged) else {
            return (Drop::Nothing, None);
        };
        let Rect {
            left,
            top,
            right,
            bottom,
        } = drag.box_;
        let outcome = if !press.travelled(to) {
            Drop::Nothing
        } else if press.grip != Grip::New {
            Drop::Changed
        } else if (right - left) * press.page.0 >= MIN_SIDE
            && (bottom - top) * press.page.1 >= MIN_SIDE
        {
            Drop::Added
        } else {
            Drop::Nothing
        };
        (outcome, dragged)
    }

    /// The pointer was taken away without a release.
    pub fn cancel(&mut self) {
        self.press = None;
    }

    /// The line whose text is off the page.
    pub fn lifted_index(&self) -> Option<usize> {
        self.lift.map(|lift| lift.index)
    }

    /// Between drags the text rests on its line's box. It goes back on the page
    /// once the picture has it in the same place, or when the line is gone.
    pub fn rest(&mut self, room: Option<Rect>) {
        if self.press.is_some() {
            return;
        }
        let Some(lift) = &mut self.lift else { return };
        match room {
            Some(room) if (room.left, room.top) != (lift.shown.left, lift.shown.top) => {
                lift.now = room;
            }
            _ => self.lift = None,
        }
    }

    /// The picture on screen now has every change, with the lifted line at `room`.
    pub fn page_redrawn(&mut self, room: Option<Rect>) {
        match (self.press, &mut self.lift, room) {
            (Some(_), Some(lift), Some(room)) => lift.shown = room,
            (Some(_), _, None) | (None, _, _) => self.lift = None,
            (Some(_), None, _) => {}
        }
    }

    fn carry_text(&mut self, press: Press, now: Rect) {
        match &mut self.lift {
            Some(lift) if lift.index == press.index => lift.now = now,
            _ => {
                self.last_lift += 1;
                self.lift = Some(Lift {
                    id: self.last_lift,
                    index: press.index,
                    from: press.room,
                    shown: press.room,
                    now,
                });
            }
        }
    }
}

impl Press {
    fn travelled(&self, to: (f64, f64)) -> bool {
        let dx = (to.0 - self.start.0) * self.page.0;
        let dy = (to.1 - self.start.1) * self.page.1;
        dx * dx + dy * dy >= MIN_TRAVEL * MIN_TRAVEL
    }

    fn dragged(&self, to: (f64, f64), peers: &[Rect], snap: bool) -> Dragged {
        let room = self.room;
        let box_ = match self.grip {
            Grip::New => drawn(self.start, to),
            Grip::Move => moved(room, to.0 - self.start.0, to.1 - self.start.1),
            Grip::Corner { east, south } => {
                let (left, right) = resized(room.left, room.right, to.0, self.page.0, east);
                let (top, bottom) = resized(room.top, room.bottom, to.1, self.page.1, south);
                Rect::new(left, top, right, bottom)
            }
        };
        if self.grip != Grip::Move || !snap {
            return Dragged {
                box_,
                snap_x: None,
                snap_y: None,
            };
        }
        let snapped = snap_moved_box(box_, peers, SNAP_DISTANCE);
        Dragged {
            box_: snapped.box_,
            snap_x: snapped.snap_x,
            snap_y: snapped.snap_y,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: (f64, f64) = (800.0, 800.0);
    const ROOM: Rect = Rect {
        left: 0.25,
        top: 0.25,
        right: 0.75,
        bottom: 0.75,
    };

    fn pressed(grip: Grip, room: Rect, start: (f64, f64)) -> RoomDrag {
        let mut drag = RoomDrag::default();
        drag.press(grip, 0, room, start, PAGE);
        drag
    }

    #[test]
    fn moving_and_resizing_stop_at_the_page_edges() {
        let mut drag = pressed(Grip::Move, ROOM, (0.5, 0.5));
        let mut at = |x, y| drag.drag((x, y), &[], false).unwrap().box_;
        assert_eq!(at(-0.5, 0.5), Rect::new(0.0, 0.25, 0.5, 0.75));
        assert_eq!(at(1.5, 1.5), Rect::new(0.5, 0.5, 1.0, 1.0));

        let corner = |east, south, to| {
            pressed(Grip::Corner { east, south }, ROOM, (0.0, 0.0))
                .drag(to, &[], true)
                .unwrap()
                .box_
        };
        assert_eq!(
            corner(true, true, (0.0, 1.1)),
            Rect::new(0.25, 0.25, 0.26, 1.0)
        );
        assert_eq!(
            corner(false, false, (1.0, -0.1)),
            Rect::new(0.74, 0.0, 0.75, 0.75)
        );
    }

    #[test]
    fn a_press_is_not_a_drag_and_a_speck_is_not_a_box() {
        let release = |grip, to| pressed(grip, ROOM, (0.5, 0.5)).release(to, &[], true).0;
        assert_eq!(release(Grip::Move, (0.501, 0.501)), Drop::Nothing);
        assert_eq!(release(Grip::Move, (0.503, 0.5)), Drop::Changed);
        assert_eq!(release(Grip::New, (0.505, 0.9)), Drop::Nothing);
        assert_eq!(release(Grip::New, (0.4, 0.4)), Drop::Added);
    }

    #[test]
    fn the_text_travels_with_its_box_until_the_page_is_redrawn() {
        let mut drag = pressed(Grip::Move, ROOM, (0.5, 0.5));
        drag.drag((0.501, 0.5), &[], false);
        assert_eq!(drag.lifted(), None, "a click lifts nothing");
        drag.drag((0.6, 0.4), &[], false);
        let first = drag.lifted().unwrap();
        assert!((first.dx - 0.1).abs() < 1e-12 && (first.dy + 0.1).abs() < 1e-12);
        let (outcome, dropped) = drag.release((0.7, 0.5), &[], false);
        let dropped = dropped.unwrap().box_;
        assert_eq!(outcome, Drop::Changed);
        drag.rest(Some(dropped));
        assert_eq!(
            drag.lifted().unwrap().id,
            first.id,
            "still up after the drop"
        );

        // Picked up again before the page was redrawn: the same text goes on from there.
        drag.press(Grip::Move, 0, dropped, (0.7, 0.5), PAGE);
        drag.drag((0.7, 0.6), &[], false);
        let again = drag.lifted().unwrap();
        assert_eq!(again.id, first.id);
        assert!((again.dx - 0.2).abs() < 1e-12 && (again.dy - 0.1).abs() < 1e-12);

        // The first drop reaches the screen mid-drag; going back there puts the text back.
        drag.page_redrawn(Some(dropped));
        assert!(drag.lifted().is_some());
        drag.cancel();
        drag.rest(Some(dropped));
        assert!(drag.is_idle());
    }

    #[test]
    fn lifted_text_goes_back_when_nothing_changed_or_the_line_is_gone() {
        for room in [Some(ROOM), None] {
            let mut drag = pressed(Grip::Move, ROOM, (0.5, 0.5));
            drag.drag((0.7, 0.5), &[], false);
            drag.cancel();
            drag.rest(room);
            assert!(drag.is_idle());
        }
        let mut drag = pressed(Grip::Move, ROOM, (0.5, 0.5));
        drag.release((0.7, 0.5), &[], false);
        drag.page_redrawn(Some(ROOM));
        assert!(drag.is_idle());
    }

    #[test]
    fn another_line_gets_its_own_lift_and_corners_lift_nothing() {
        let mut drag = pressed(Grip::Move, ROOM, (0.5, 0.5));
        drag.release((0.7, 0.5), &[], false);
        let first = drag.lifted().unwrap().id;
        drag.press(Grip::Move, 1, ROOM, (0.5, 0.5), PAGE);
        drag.drag((0.4, 0.5), &[], false);
        assert_ne!(drag.lifted().unwrap().id, first);
        assert_eq!(drag.lifted_index(), Some(1));

        let mut corner = pressed(
            Grip::Corner {
                east: true,
                south: true,
            },
            ROOM,
            (0.75, 0.75),
        );
        corner.drag((0.9, 0.9), &[], true);
        assert_eq!(corner.lifted(), None);
    }
}
