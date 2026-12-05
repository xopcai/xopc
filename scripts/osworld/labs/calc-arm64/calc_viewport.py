"""Read a Calc grid through its visible AT-SPI component bounds."""


def visible_calc_cells(component, coordinate_type, showing_state):
    frame = component.getExtents(coordinate_type)
    if not (0 < frame.width <= 16384 and 0 < frame.height <= 16384):
        return
    right, bottom = frame.x + frame.width, frame.y + frame.height
    seen = set()
    probes_left = 4096
    y = frame.y + 1
    while y < bottom and probes_left:
        x = frame.x + 1
        next_row = None
        while x < right and probes_left:
            probes_left -= 1
            cell = component.getAccessibleAtPoint(x, y, coordinate_type)
            if cell is None or cell.getRoleName() != "table cell":
                x += 4
                continue
            bounds = cell.queryComponent().getExtents(coordinate_type)
            cell_right, cell_bottom = bounds.x + bounds.width, bounds.y + bounds.height
            if not (bounds.x <= x < cell_right and bounds.y <= y < cell_bottom):
                x += 4
                continue
            x = cell_right
            next_row = cell_bottom if next_row is None else min(next_row, cell_bottom)
            index = cell.getIndexInParent()
            if index >= 0 and index not in seen and cell.getState().contains(showing_state):
                seen.add(index)
                yield cell
        y = next_row if next_row is not None else y + 4
