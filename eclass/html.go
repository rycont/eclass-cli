package eclass

import (
	"regexp"
	"strings"

	"golang.org/x/net/html"
)

// reBreaks는 줄바꿈 앞뒤의 가로 공백과 연속된 줄바꿈을 하나의 줄바꿈으로 만든다.
var reBreaks = regexp.MustCompile(`[ \t]*\n+[ \t]*`)

// editorContentText는 eclass 본문을 HTML 파서로 읽고 editor_content 요소의
// 사람이 읽을 수 있는 텍스트만 반환한다. 정규식으로 닫는 div를 찾지 않기
// 때문에 본문 안에 중첩된 div가 있어도 끝까지 보존된다. br과 블록 요소
// 경계는 줄바꿈으로 남고, 텍스트 노드 안의 공백은 HTML 렌더링처럼 하나로
// 합친다.
func editorContentText(page string) string {
	root, err := html.Parse(strings.NewReader(page))
	if err != nil {
		return ""
	}

	var content *html.Node
	var find func(*html.Node)
	find = func(n *html.Node) {
		if content != nil {
			return
		}
		if n.Type == html.ElementNode && n.Data == "div" && hasClass(n, "editor_content") {
			content = n
			return
		}
		for child := n.FirstChild; child != nil; child = child.NextSibling {
			find(child)
		}
	}
	find(root)
	if content == nil {
		return ""
	}

	var b strings.Builder
	var collect func(*html.Node)
	collect = func(n *html.Node) {
		switch n.Type {
		case html.TextNode:
			b.WriteString(reMultiSpace.ReplaceAllString(strings.ReplaceAll(n.Data, "\u00A0", " "), " "))
		case html.ElementNode:
			if n.Data == "br" {
				b.WriteByte('\n')
				return
			}
			if n.Data == "script" || n.Data == "style" {
				return
			}
			if isBlockElement(n.Data) && b.Len() > 0 {
				b.WriteByte('\n')
			}
			for child := n.FirstChild; child != nil; child = child.NextSibling {
				collect(child)
			}
			if isBlockElement(n.Data) {
				b.WriteByte('\n')
			}
		}
	}
	for child := content.FirstChild; child != nil; child = child.NextSibling {
		collect(child)
	}

	return strings.TrimSpace(reBreaks.ReplaceAllString(b.String(), "\n"))
}

func hasClass(n *html.Node, want string) bool {
	for _, attr := range n.Attr {
		if attr.Key != "class" {
			continue
		}
		for _, className := range strings.Fields(attr.Val) {
			if className == want {
				return true
			}
		}
	}
	return false
}

func isBlockElement(name string) bool {
	switch name {
	case "address", "article", "aside", "blockquote", "div", "dl", "dt", "dd", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul":
		return true
	default:
		return false
	}
}
