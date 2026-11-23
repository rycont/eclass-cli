package saint

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestRowSelection(t *testing.T) {
	doc := `<div id="WDFF" ct="ST" lsevents='{"RowSelect":[{"ResponseData":"delta","ClientAction":"submit"},{}]}'>
 <table role="grid"><tr role="row"><th role="columnheader">학기</th></tr>
 <tr role="row" rr="7" uDat="record&amp;7" sst="0"><td><div role="gridcell">선택</div></td><td role="gridcell" id="cell7" uDat="c&amp;7">2026-1</td></tr>
 <tr role="row" rr="8" sst="4"><td role="gridcell" id="cell8">disabled</td></tr>
 </table></div>`
	p, err := Render(doc)
	if err != nil {
		t.Fatal(err)
	}
	ref := "SapTable_RowSelect:WDFF:row:7"
	if got := p.Grids[0].RowActions[0]; len(got) != 1 || got[0] != ref {
		t.Fatalf("refs = %v", got)
	}
	a, err := p.Action(ref)
	if err != nil {
		t.Fatal(err)
	}
	want := [][2]string{{"Id", "WDFF"}, {"RowIndex", "7"}, {"RowUserData", "record&7"}, {"CellUserData", "c&7"}, {"AccessType", "STANDARD"}, {"TriggerCellId", "cell7"}}
	if !reflect.DeepEqual(a.eventParams(), want) {
		t.Fatalf("params=%v", a.eventParams())
	}
	if !reflect.DeepEqual(a.ucf, [][2]string{{"ResponseData", "delta"}, {"ClientAction", "submit"}}) {
		t.Fatalf("ucf=%v", a.ucf)
	}
	raw, err := json.Marshal(a)
	if err != nil || !strings.Contains(string(raw), ref) {
		t.Fatalf("json=%s err=%v", raw, err)
	}
	for _, bad := range []string{"SapTable_RowSelect:WDFF:row:8", "SapTable_RowSelect:WDFF:row:0", "SapTable_RowSelect:WDFF:row:7:extra"} {
		if _, err := p.Action(bad); err == nil {
			t.Fatalf("accepted %s", bad)
		}
	}
	if len(p.Grids[0].RowActions[1]) != 0 {
		t.Fatal("disabled row selectable")
	}
}

func TestNoInventedRowIndex(t *testing.T) {
	for _, rr := range []string{"", "-1", "oops"} {
		doc := `<table role="grid" id="T" ct="ST" lsevents='{"RowSelect":[{}]}'><tr role="row" rr="` + rr + `"><td role="gridcell" id="c">value</td></tr></table>`
		p, err := Render(doc)
		if err != nil {
			t.Fatal(err)
		}
		for _, a := range p.Actions {
			if a.ref != "" {
				t.Fatalf("invented index %q", rr)
			}
		}
	}
}

func TestRowSelectionPreservesCellButtons(t *testing.T) {
	doc := `<table role="grid" id="T" ct="ST" lsevents='{"RowSelect":[{}]}'><tr role="row" rr="0"><td role="gridcell" id="c"><button id="B" ct="B" lsevents='{"Press":[{}]}'>조회</button></td></tr></table>`
	p, err := Render(doc)
	if err != nil {
		t.Fatal(err)
	}
	refs := strings.Join(p.Grids[0].RowActions[0], " ")
	if !strings.Contains(refs, "Button_Press:B") || !strings.Contains(refs, "SapTable_RowSelect:T:row:0") {
		t.Fatal(refs)
	}
}
