from types import SimpleNamespace
import unittest

from calc_viewport import visible_calc_cells


class Cell:
    def __init__(self, index, x, y, width, height):
        self.index = index
        self.bounds = SimpleNamespace(x=x, y=y, width=width, height=height)

    def getExtents(self, _coordinate_type):
        return self.bounds

    def queryComponent(self):
        return self

    def getRoleName(self):
        return "table cell"

    def getIndexInParent(self):
        return self.index

    def getState(self):
        return SimpleNamespace(contains=lambda _: True)


class Grid:
    def __init__(self, cells):
        self.cells = cells

    def getExtents(self, _coordinate_type):
        return SimpleNamespace(x=10, y=10, width=20, height=20)

    def getAccessibleAtPoint(self, x, y, _coordinate_type):
        for cell in self.cells:
            box = cell.bounds
            if box.x <= x < box.x + box.width and box.y <= y < box.y + box.height:
                return cell
        return None


class VisibleCalcCellsTest(unittest.TestCase):
    def test_disjoint_frozen_ranges_and_merged_cells_follow_visible_geometry(self):
        frozen = Cell(0, 10, 10, 10, 10)
        merge = Cell(17_600_100, 20, 10, 10, 20)
        visible_below = Cell(17_616_384, 10, 20, 10, 10)
        offscreen = Cell(1, 30, 10, 10, 10)
        grid = Grid([frozen, merge, visible_below, offscreen])

        self.assertEqual(list(visible_calc_cells(grid, "screen", "showing")), [frozen, merge, visible_below])

    def test_vertical_gap_can_be_followed_by_visible_cells(self):
        visible = Cell(17_616_384, 10, 20, 20, 10)
        self.assertEqual(list(visible_calc_cells(Grid([visible]), "screen", "showing")), [visible])
