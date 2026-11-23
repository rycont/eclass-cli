package saint

import (
	"encoding/json"
	"fmt"
	"strconv"

	"golang.org/x/net/html"
)

// Row selection is an ordinary SAP semantic event, not a field edit. The
// server index comes from rr, never the visible row position (scrolling can
// make them differ). Only rows advertised as selectable receive a ref.
func rowSelection(grid, row *html.Node, position int) (Action, bool) {
	table := grid
	for table != nil && semanticName(attr(table, "ct")) != "SapTable" {
		table = table.Parent
	}
	if table == nil || attr(table, "id") == "" || attr(row, "sst") == "4" {
		return Action{}, false
	}
	index := attr(row, "rr")
	if n, err := strconv.Atoi(index); err != nil || n < 0 {
		return Action{}, false
	}
	var events map[string][]json.RawMessage
	if json.Unmarshal([]byte(attr(table, "lsevents")), &events) != nil {
		return Action{}, false
	}
	cfg, ok := events["RowSelect"]
	if !ok {
		return Action{}, false
	}
	var cell *html.Node
	var find func(*html.Node)
	find = func(n *html.Node) {
		if cell != nil {
			return
		}
		if n != row && attr(n, "role") == "row" {
			return
		}
		if attr(n, "role") == "gridcell" && attr(n, "id") != "" {
			cell = n
			return
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			find(c)
		}
	}
	find(row)
	if cell == nil {
		return Action{}, false
	}
	a := Action{ID: attr(table, "id"), Event: "SapTable_RowSelect",
		Label: fmt.Sprintf("%s 행 %d 선택", attr(table, "id"), position),
		params: [][2]string{{"Id", attr(table, "id")}, {"RowIndex", index},
			{"RowUserData", attr(row, "udat")}, {"CellUserData", attr(cell, "udat")},
			{"AccessType", "STANDARD"}, {"TriggerCellId", attr(cell, "id")}},
	}
	a.ref = a.Event + ":" + a.ID + ":row:" + index
	if len(cfg) > 0 {
		a.ucf = orderedPairs(cfg[0])
	}
	return a, true
}

func collectRowSelections(root *html.Node) []Action {
	var out []Action
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if attr(n, "role") == "grid" {
			position := 0
			var rows func(*html.Node)
			rows = func(r *html.Node) {
				if r != n && attr(r, "role") == "grid" {
					return
				}
				if attr(r, "role") == "row" && attr(r, "rr") != "" {
					position++
					if a, ok := rowSelection(n, r, position); ok {
						out = append(out, a)
					}
				}
				for c := r.FirstChild; c != nil; c = c.NextSibling {
					rows(c)
				}
			}
			rows(n)
			return
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(root)
	return out
}
