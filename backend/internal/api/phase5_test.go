package api

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func makeReceiptPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewGray(image.Rect(0, 0, 80, 120))
	for y := 0; y < 120; y++ {
		for x := 0; x < 80; x++ {
			img.SetGray(x, y, color.Gray{Y: 220})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeFakeOCRS(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "fake-ocrs")
	script := `#!/bin/sh
cat <<'JSON'
{"image_width":500,"image_height":700,"paragraphs":[{"lines":[
  {"text":"BAR TAPAS","vertices":[[40,20],[260,20],[260,48],[40,48]],"words":[
    {"text":"BAR","vertices":[[40,20],[110,20],[110,48],[40,48]]},
    {"text":"TAPAS","vertices":[[120,20],[260,20],[260,48],[120,48]]}
  ]},
  {"text":"2x Beer €10.00","vertices":[[20,90],[460,90],[460,115],[20,115]],"words":[
    {"text":"2x","vertices":[[20,90],[55,90],[55,115],[20,115]]},
    {"text":"Beer","vertices":[[65,90],[140,90],[140,115],[65,115]]},
    {"text":"€10.00","vertices":[[380,90],[460,90],[460,115],[380,115]]}
  ]},
  {"text":"Patatas €6.50","vertices":[[20,130],[460,130],[460,155],[20,155]],"words":[
    {"text":"Patatas","vertices":[[20,130],[150,130],[150,155],[20,155]]},
    {"text":"€6.50","vertices":[[390,130],[460,130],[460,155],[390,155]]}
  ]},
  {"text":"Tip €2.50","vertices":[[20,175],[460,175],[460,200],[20,200]],"words":[
    {"text":"Tip","vertices":[[20,175],[75,175],[75,200],[20,200]]},
    {"text":"€2.50","vertices":[[390,175],[460,175],[460,200],[390,200]]}
  ]},
  {"text":"TOTAL €19.00","vertices":[[20,220],[460,220],[460,250],[20,250]],"words":[
    {"text":"TOTAL","vertices":[[20,220],[120,220],[120,250],[20,250]]},
    {"text":"€19.00","vertices":[[380,220],[460,220],[460,250],[380,250]]}
  ]}
]}]}
JSON
`
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func (c *client) postImage(path, contentType string, data []byte) resp {
	c.e.t.Helper()
	req, err := http.NewRequest(http.MethodPost, c.e.srv.URL+path, bytes.NewReader(data))
	if err != nil {
		c.e.t.Fatal(err)
	}
	req.Header.Set("Origin", c.e.cfg.Origin())
	req.Header.Set("Content-Type", contentType)
	r, err := c.http.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer r.Body.Close()
	raw, _ := io.ReadAll(r.Body)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	return resp{status: r.StatusCode, body: body, raw: raw, header: r.Header}
}

func TestOCRDisabledByDefault(t *testing.T) {
	e := newEnv(t, opts{})
	alice := e.client()
	if r := alice.do("GET", "/api/ocr/config", nil); r.status != 401 {
		t.Fatalf("unauthenticated /api/ocr/config = %d, want 401", r.status)
	}
	alice.signup("alice")
	r := alice.do("GET", "/api/ocr/config", nil)
	if r.status != 200 || r.body["enabled"] != false {
		t.Fatalf("disabled /api/ocr/config = %d %s", r.status, r.raw)
	}
	g := alice.createGroup("Trip")
	scan := alice.postImage("/api/groups/"+g.id+"/ocr/scan", "image/png", makeReceiptPNG(t))
	if scan.status != 503 {
		t.Fatalf("scan when disabled = %d %s, want 503", scan.status, scan.raw)
	}
}

func TestOCRScanDirectAndAttachmentAuthorization(t *testing.T) {
	e := newEnv(t, opts{ocrBin: makeFakeOCRS(t)})
	alice, bob, outsider := e.client(), e.client(), e.client()
	alice.signup("alice")
	bob.signup("bob")
	outsider.signup("mallory")

	cfg := alice.do("GET", "/api/ocr/config", nil)
	if cfg.status != 200 || cfg.body["enabled"] != true {
		t.Fatalf("/api/ocr/config = %d %s", cfg.status, cfg.raw)
	}

	g := alice.createGroup("Madrid")
	bob.join(g.id, alice, "")
	img := makeReceiptPNG(t)

	// Outsider gets 404 (same as nonexistent group).
	if r := outsider.postImage("/api/groups/"+g.id+"/ocr/scan", "image/png", img); r.status != 404 {
		t.Fatalf("outsider scan = %d %s, want 404", r.status, r.raw)
	}
	// Spoofed content-type or invalid image bytes rejected.
	if r := alice.postImage("/api/groups/"+g.id+"/ocr/scan", "text/plain", []byte("hello")); r.status != 415 {
		t.Fatalf("text/plain scan = %d, want 415", r.status)
	}
	if r := alice.postImage("/api/groups/"+g.id+"/ocr/scan", "image/png", []byte("not really png")); r.status != 415 {
		t.Fatalf("corrupt png scan = %d, want 415", r.status)
	}

	// Direct scan succeeds for active member.
	r := alice.postImage("/api/groups/"+g.id+"/ocr/scan?currency=EUR", "image/png", img)
	if r.status != 200 {
		t.Fatalf("direct scan = %d %s", r.status, r.raw)
	}
	if r.body["title"] != "BAR TAPAS" || r.body["currency"] != "EUR" || r.body["total_minor"].(float64) != 1900 {
		t.Fatalf("unexpected scan body: %s", r.raw)
	}
	items := r.body["items"].([]any)
	if len(items) != 3 {
		t.Fatalf("expected 3 items, got %s", r.raw)
	}

	// Upload an attachment to an expense, then scan that stored attachment.
	aliceMem := myMember(alice, g.id)
	m, expID := expenseMut(g.id, map[string]any{
		"payers": entries(aliceMem, 0),
		"shares": entries(aliceMem, 0),
	})
	alice.pushOK(m)
	attID := id7()
	putReq, _ := http.NewRequest(http.MethodPut, e.srv.URL+"/api/groups/"+g.id+"/expenses/"+expID+"/attachments/"+attID, bytes.NewReader(img))
	putReq.Header.Set("Origin", e.cfg.Origin())
	putReq.Header.Set("Content-Type", "image/png")
	putRes, err := alice.http.Do(putReq)
	if err != nil || putRes.StatusCode != 200 {
		t.Fatalf("upload attachment failed: %v %v", err, putRes)
	}
	putRes.Body.Close()

	// Outsider cannot scan the stored attachment.
	if r := outsider.do("POST", "/api/groups/"+g.id+"/attachments/"+attID+"/scan", nil); r.status != 404 {
		t.Fatalf("outsider attachment scan = %d, want 404", r.status)
	}
	// Group member Bob CAN scan Alice's uploaded receipt attachment.
	r2 := bob.do("POST", "/api/groups/"+g.id+"/attachments/"+attID+"/scan", nil)
	if r2.status != 200 || r2.body["total_minor"].(float64) != 1900 {
		t.Fatalf("attachment scan = %d %s", r2.status, r2.raw)
	}
}
