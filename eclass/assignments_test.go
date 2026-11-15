package eclass

import "testing"

// 2026-09-27에 eclass.sogang.ac.kr 에서 받은 실제 마크업(한국어 로케일)이다.
func TestParseSubmissionInfoSubmitted(t *testing.T) {
	html := `<div class="inner_title_box">
                <div class="inner_title exam_info font_headline3">제출정보</div>
                <div class="submit_info_box">

                  <div class="font_subtitle3 txt">정상제출</div>

                  <div class="font_caption1 date">2026.09.18 (금) 19:17</div>
                </div>
              </div>`
	status, at, submitted := parseSubmissionInfo(html)
	if status != "정상제출" || at != "2026.09.18 (금) 19:17" || !submitted {
		t.Fatalf("status=%q at=%q submitted=%v", status, at, submitted)
	}
}

// 미제출 마크업은 아직 실물을 못 봤다. 박스가 없거나 시각 칸이 없으면
// 미제출로 내려가야 한다는 게 계약이라 둘 다 검증한다.
func TestParseSubmissionInfoNotSubmitted(t *testing.T) {
	if status, at, submitted := parseSubmissionInfo(`<div class="inner_title_box"></div>`); status != "" || at != "" || submitted {
		t.Fatalf("박스 없음: status=%q at=%q submitted=%v", status, at, submitted)
	}
	html := `<div class="submit_info_box">
                  <div class="font_subtitle3 txt">미제출</div>
                </div>`
	status, at, submitted := parseSubmissionInfo(html)
	if status != "미제출" || at != "" || submitted {
		t.Fatalf("시각 칸 없음: status=%q at=%q submitted=%v", status, at, submitted)
	}
}

func TestAssignmentEditorContentNested(t *testing.T) {
	page := `<td><div class="editor_content">1. 실험 목적<div class="row">4-input 회로<div>세부 내용</div></div>2. 결과</div><div id="tbody_file"></div></td>`
	got := editorContentText(page)
	want := "1. 실험 목적\n4-input 회로\n세부 내용\n2. 결과"
	if got != want {
		t.Fatalf("got  %q\nwant %q", got, want)
	}
}

func TestAssignmentEditorContentKeepsAllNumberedItems(t *testing.T) {
	page := `<td><div class="editor_content"><div>1. De Morgan의 정리에 대해 조사하시오.</div><div>2. 논리회로의 간소화에 대해 조사하시오(예시 포함).</div><div>3. 카르노 맵에 대해 조사하시오(예시 포함).</div><div>4. Quine-McCluskey 최소화 알고리즘에 대해 조사하시오.</div><div>5. 기타이론.</div></div><div id="tbody_file"></div></td>`
	got := editorContentText(page)
	want := "1. De Morgan의 정리에 대해 조사하시오.\n2. 논리회로의 간소화에 대해 조사하시오(예시 포함).\n3. 카르노 맵에 대해 조사하시오(예시 포함).\n4. Quine-McCluskey 최소화 알고리즘에 대해 조사하시오.\n5. 기타이론."
	if got != want {
		t.Fatalf("got  %q\nwant %q", got, want)
	}
}

func TestAssignmentEditorContentWithOtherClasses(t *testing.T) {
	page := `<div class="foo editor_content bar">본문<br>계속</div>`
	got := editorContentText(page)
	if got != "본문\n계속" {
		t.Fatalf("got %q", got)
	}
}

func TestAssignmentEditorContentMissing(t *testing.T) {
	if got := editorContentText(`<p>본문 없음</p>`); got != "" {
		t.Fatalf("없는 본문 = %q", got)
	}
}

func TestAssignmentEditorContentNBSPAndBreaks(t *testing.T) {
	page := `<div class="editor_content">1. RS 플립-플롭에 대해서 조사하시오.&nbsp;&nbsp;<br>2. JK 플립-플롭에 대해서 조사하시오.</div>`
	got := editorContentText(page)
	want := "1. RS 플립-플롭에 대해서 조사하시오.\n2. JK 플립-플롭에 대해서 조사하시오."
	if got != want {
		t.Fatalf("got  %q\nwant %q", got, want)
	}
}
