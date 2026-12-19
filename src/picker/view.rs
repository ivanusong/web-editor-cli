use super::Item;
use crossterm::{
    cursor::{Hide, MoveToColumn, MoveUp, Show},
    queue,
    style::{Print, Stylize},
    terminal::{self, Clear, ClearType},
};
use std::io::{self, Write};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

fn fit(text: &str, width: usize) -> String {
    if text.width() <= width {
        return text.into();
    }
    if width == 0 {
        return String::new();
    }
    let mut left = (width - 1) / 2;
    let mut start = 0;
    for part in text.graphemes(true) {
        if part.width() > left {
            break;
        }
        start += part.len();
        left -= part.width();
    }
    let mut right = width - 1 - text[..start].width();
    let mut end = text.len();
    for part in text.graphemes(true).rev() {
        if part.width() > right {
            break;
        }
        end -= part.len();
        right -= part.width();
    }
    format!("{}…{}", &text[..start], &text[end..])
}

// Reuse the column widths while navigating the same filtered directory.
#[derive(Default)]
pub(super) struct Grid {
    width: usize,
    rows: usize,
    cells: Vec<usize>,
    top: usize,
}

impl Grid {
    fn layout(&mut self, width: usize, labels: impl Iterator<Item = usize>) {
        self.width = width;
        let cap = (width / 2).clamp(16, 36).min(width);
        // Each cell includes two spaces between columns.
        let sizes: Vec<_> = labels.map(|n| (n + 2).min(cap)).collect();
        let max_cols = (width / 3).min(sizes.len()).clamp(1, 10);
        for cols in (1..=max_cols).rev() {
            let rows = sizes.len().div_ceil(cols).max(1);
            self.cells.clear();
            self.cells.resize(cols, 0);
            for (i, &size) in sizes.iter().enumerate() {
                let cell = &mut self.cells[i % cols];
                *cell = (*cell).max(size);
            }
            if self.cells.iter().sum::<usize>() <= width {
                self.rows = rows;
                break;
            }
        }
    }
}

pub(super) struct Screen {
    out: io::BufWriter<io::Stderr>,
}

impl Screen {
    pub fn new() -> io::Result<Self> {
        terminal::enable_raw_mode()?;
        Ok(Self {
            out: io::BufWriter::new(io::stderr()),
        })
    }

    // Park at the top between frames so terminal reflow doesn't leave stale rows.
    fn rewind(&mut self) -> io::Result<()> {
        queue!(self.out, MoveToColumn(0), Clear(ClearType::FromCursorDown))
    }

    pub fn draw(
        &mut self,
        path: &str,
        items: &[&Item],
        index: usize,
        grid: &mut Grid,
        query: &str,
        editing: bool,
    ) -> io::Result<usize> {
        let (w, h) = terminal::size()?;
        let width = usize::from(w.saturating_sub(1)).max(1);
        if grid.width != width {
            grid.layout(width, items.iter().map(|item| item.label.width()));
        }
        let filtering = editing || !query.is_empty();
        let extra = 2 + u16::from(filtering);
        let rows = usize::from((h / 2).saturating_sub(extra))
            .max(1)
            .min(grid.rows);
        let cols = grid.cells.len();
        let row = index / cols;
        grid.top = grid
            .top
            .min(grid.rows - rows)
            .clamp((row + 1).saturating_sub(rows), row);
        let count = format!(" {}/{}", (index + 1).min(items.len()), items.len());
        let selected = items.get(index).map_or("", |item| item.label.as_str());
        let available = width.saturating_sub(count.len());
        let name = fit(selected, available);
        let prefix = if selected.is_empty() || path.ends_with(std::path::MAIN_SEPARATOR) {
            path.to_owned()
        } else {
            format!("{path}{}", std::path::MAIN_SEPARATOR)
        };
        self.rewind()?;
        let out = &mut self.out;
        queue!(
            out,
            Hide,
            Print(fit(&prefix, available - name.width()).cyan()),
            Print(name.bold()),
            Print(fit(&count, width))
        )?;
        for row in grid.top..grid.top + rows {
            queue!(out, Print("\r\n"))?;
            if items.is_empty() {
                queue!(out, Print(fit("No matches", width)))?;
            }
            for (col, &cell) in grid.cells.iter().enumerate() {
                let i = row * cols + col;
                let Some(item) = items.get(i) else { break };
                let name = fit(&item.label, cell.saturating_sub(2));
                let padding = cell.saturating_sub(name.width());
                if i == index {
                    queue!(out, Print(name.bold().reverse()))?;
                } else if item.is_dir {
                    queue!(out, Print(name.blue().bold()))?;
                } else {
                    queue!(out, Print(name))?;
                }
                if col + 1 < cols && i + 1 < items.len() {
                    queue!(out, Print(" ".repeat(padding)))?;
                }
            }
        }
        if filtering {
            let status = format!("/ {query}{}", if editing { "▏" } else { "" });
            queue!(out, Print("\r\n"), Print(fit(&status, width)))?;
        }
        let help = if editing {
            "↑↓←→ Move   Enter Open   Esc Navigate"
        } else if width >= 66 {
            "hjkl/←↓↑→ Move   o/Enter Open   -/Backspace Up   / Filter   q Quit"
        } else {
            "hjkl/←↓↑→  o Open  - Up  / Filter  q Quit"
        };
        queue!(
            out,
            Print("\r\n"),
            Print(fit(help, width).dark_grey()),
            MoveUp(rows as u16 + extra - 1),
            MoveToColumn(0)
        )?;
        out.flush()?;
        Ok(cols)
    }
}

impl Drop for Screen {
    fn drop(&mut self) {
        let _ = self.rewind();
        let _ = queue!(self.out, Show);
        let _ = self.out.flush();
        let _ = terminal::disable_raw_mode();
    }
}

#[test]
fn fits_wide_names_without_splitting_graphemes() {
    assert_eq!(fit("项目配置文件.toml", 10), "项目….toml");
    assert_eq!(fit("abc", 1), "…");
}

#[test]
fn columns_fit_their_longest_label() {
    let mut grid = Grid::default();
    let labels = [3, 4, 8, 2, 1];
    grid.layout(21, labels.into_iter());
    assert_eq!(grid.rows, 2);
    assert_eq!(grid.cells, [5, 6, 10]);
    grid.layout(20, labels.into_iter());
    assert_eq!(grid.rows, 3);
    assert_eq!(grid.cells, [10, 6]);
}

#[test]
fn layout_handles_empty_results_narrow_terminals_and_long_names() {
    let mut grid = Grid::default();
    grid.layout(1, std::iter::empty());
    assert_eq!(grid.rows, 1);
    assert_eq!(grid.cells, [0]);
    grid.layout(1, [5, 10].into_iter());
    assert_eq!(grid.cells, [1]);
    grid.layout(80, [200, 4, 5].into_iter());
    assert_eq!(grid.cells, [36, 6, 7]);
}

#[test]
fn wide_terminals_stop_at_ten_columns() {
    let mut grid = Grid::default();
    grid.layout(240, [1; 21].into_iter());
    assert_eq!(grid.cells, [3; 10]);
    assert_eq!(grid.rows, 3);
}
