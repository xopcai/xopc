"""Replace the pinned OSWorld guest's absolute-index Calc scan."""

from pathlib import Path


server_path = Path("/home/user/server/main.py")
source = server_path.read_text()
anchor = '    if flag == "calc" and node_role_name == "table":\n'
assert source.count(anchor) == 1
start = source.index(anchor) + len(anchor)
finish = source.index("    else:\n        try:\n            for i, ch in enumerate(node):", start)
assert 'for r in range(MAX_ROW):' in source[start:finish]
assert 'child_node: Accessible = node[index_base + clm]' in source[start:finish]
replacement = '''        from calc_viewport import visible_calc_cells

        if attribute_dict.get(f"{{{_accessibility_ns_map_ubuntu['st']}}}showing") == "true":
            for cell in visible_calc_cells(node.queryComponent(), pyatspi.XY_SCREEN, STATE_SHOWING):
                xml_node.append(_create_atspi_node(cell, depth + 1, flag))
        return xml_node
'''
server_path.write_text(source[:start] + replacement + source[finish:])
