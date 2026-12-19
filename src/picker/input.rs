use crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Action {
    Open,
    Parent,
    Quit,
    FilterChanged,
    Redraw,
}

pub(super) fn handle(
    key: KeyEvent,
    index: &mut usize,
    len: usize,
    cols: usize,
    query: &mut String,
    editing: &mut bool,
) -> Action {
    if key.kind == KeyEventKind::Release {
        return Action::Redraw;
    }

    let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
    let alt = key.modifiers.contains(KeyModifiers::ALT);

    if ctrl && matches!(key.code, KeyCode::Char('c') | KeyCode::Char('C')) {
        return Action::Quit;
    }

    if ctrl || alt {
        return Action::Redraw;
    }
    use KeyCode::*;
    let last = len.saturating_sub(1);
    match key.code {
        Char(c) if *editing => {
            query.push(c);
            return Action::FilterChanged;
        }
        Backspace if *editing => {
            query.pop();
            return Action::FilterChanged;
        }
        Esc if *editing => *editing = false,
        Esc if !query.is_empty() => {
            query.clear();
            return Action::FilterChanged;
        }
        Esc | Char('q') => return Action::Quit,
        Enter | Char('o') => return Action::Open,
        Backspace | Char('-') => return Action::Parent,
        Char('/') => *editing = true,
        Home | Char('g') => *index = 0,
        End | Char('G') => *index = last,
        Left | Char('h') => *index = index.checked_sub(1).unwrap_or(last),
        Right | Char('l') => *index = if *index == last { 0 } else { *index + 1 },
        Up | Char('k') if *index >= cols => *index -= cols,
        Up | Char('k') => {
            // The preceding column may end one row earlier than the first column.
            let prev = (*index + cols - 1) % cols;
            *index = prev + (last - prev) / cols * cols;
        }
        Down | Char('j') if *index + cols < len => *index += cols,
        Down | Char('j') => *index = (*index + 1) % cols,
        _ => (),
    }
    Action::Redraw
}

#[cfg(test)]
mod tests {
    use super::*;
    use KeyCode::*;

    #[derive(Default)]
    struct Grid {
        index: usize,
        query: String,
        editing: bool,
    }

    impl Grid {
        fn press(&mut self, code: KeyCode) -> Action {
            handle(
                KeyEvent::new(code, KeyModifiers::NONE),
                &mut self.index,
                5,
                3,
                &mut self.query,
                &mut self.editing,
            )
        }
    }

    #[test]
    fn wraps_across_rows_and_columns() {
        for (forward, back, order) in [
            (Right, Char('h'), [1, 2, 3, 4, 0]),
            (Char('j'), Up, [3, 1, 4, 2, 0]),
        ] {
            let mut grid = Grid::default();
            for expected in order {
                let before = grid.index;
                grid.press(forward);
                assert_eq!(grid.index, expected);
                grid.press(back);
                assert_eq!(grid.index, before);
                grid.press(forward);
            }
        }
    }

    #[test]
    fn navigation_visits_each_item_once() {
        for len in 0..=24 {
            for cols in 1..=len.max(1) {
                for key in [Left, Char('l'), Char('k'), Down] {
                    let mut seen = vec![false; len];
                    let mut index = 0;
                    for _ in 0..len.max(1) {
                        if len > 0 {
                            assert!(!seen[index]);
                            seen[index] = true;
                        }
                        handle(
                            KeyEvent::from(key),
                            &mut index,
                            len,
                            cols,
                            &mut String::new(),
                            &mut false,
                        );
                    }
                    assert_eq!(index, 0);
                }
            }
        }
    }

    #[test]
    fn open_parent_quit() {
        let mut grid = Grid::default();
        for (key, action) in [
            (Char('o'), Action::Open),
            (Enter, Action::Open),
            (Char('-'), Action::Parent),
            (Backspace, Action::Parent),
            (Char('q'), Action::Quit),
        ] {
            assert_eq!(grid.press(key), action);
        }
    }

    #[test]
    fn filter_editing_and_esc_chain() {
        let mut grid = Grid::default();
        grid.press(Char('/'));
        for c in "ohjklq".chars() {
            assert_eq!(grid.press(Char(c)), Action::FilterChanged);
        }
        grid.press(Backspace);
        grid.press(Down);
        assert_eq!(grid.index, 3);
        assert_eq!(grid.press(Enter), Action::Open);
        grid.press(Esc);
        assert!(!grid.editing);
        assert_eq!(grid.query, "ohjkl");
        assert_eq!(grid.press(Esc), Action::FilterChanged);
        assert!(grid.query.is_empty());
        assert_eq!(grid.press(Esc), Action::Quit);
    }

    #[test]
    fn release_is_ignored() {
        let mut key = KeyEvent::new(Char('q'), KeyModifiers::NONE);
        key.kind = KeyEventKind::Release;
        assert_eq!(
            handle(key, &mut 0, 0, 1, &mut String::new(), &mut false),
            Action::Redraw
        );
    }
}
